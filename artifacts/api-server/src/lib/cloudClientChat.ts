/**
 * Adapter between llmFailover and the multi-provider CloudClient
 * (ported from PrivateLM's CloudService).
 *
 * The CloudClient joins the companion chat chain only when
 * `ANIMA_CLOUD_CLIENT_MODE=after_workers` and `ANIMA_CLOUD_API_KEY` is set,
 * and only behind Workers AI. It is never appended after a usable
 * self-hosted Anima LLM (customOnly stays fail-closed), never used for
 * adult turns, and never used for background (`localOnly`) jobs.
 */
import type OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ChatMessage, CloudClient } from "../llm/cloudclient";
import { createOptionalCloudClient, getCloudClientMode } from "../llm/cloudClientBridge";

type Env = Record<string, string | undefined>;

export class CloudClientRequestError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "CloudClientRequestError";
    if (status) this.status = status;
  }
}

/** CloudClient from env, or null when unset or misconfigured (never throws). */
function cloudClientFromEnv(env: Env): CloudClient | null {
  try {
    return createOptionalCloudClient(env);
  } catch {
    // e.g. ANIMA_CLOUD_PROVIDER=custom without ANIMA_CLOUD_BASE_URL
    return null;
  }
}

/** True when the CloudClient should follow Workers AI in the chat chain. */
export function cloudClientInChatChain(env: Env = process.env): boolean {
  if (getCloudClientMode(env) !== "after_workers") return false;
  return Boolean(cloudClientFromEnv(env)?.isConfigured);
}

function cloudClientOrThrow(env: Env): CloudClient {
  const client = cloudClientFromEnv(env);
  if (!client?.isConfigured) {
    throw new CloudClientRequestError(
      "Cloud client is not configured. Set ANIMA_CLOUD_API_KEY (and ANIMA_CLOUD_PROVIDER / ANIMA_CLOUD_MODEL).",
    );
  }
  return client;
}

function partText(part: unknown): string {
  if (part && typeof part === "object" && (part as { type?: unknown }).type === "text") {
    const text = (part as { text?: unknown }).text;
    return typeof text === "string" ? text : "";
  }
  return "";
}

function partJpegBase64(part: unknown): string | undefined {
  if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "image_url") {
    return undefined;
  }
  const url = (part as { image_url?: { url?: unknown } }).image_url?.url;
  if (typeof url !== "string") return undefined;
  const match = /^data:image\/jpe?g;base64,(.+)$/i.exec(url);
  return match?.[1];
}

/**
 * OpenAI-SDK messages → CloudClient messages. Text parts are joined; tool
 * and function turns are dropped; `developer` counts as system. A JPEG data
 * URL on the final user turn becomes `imageBase64` (CloudClient's vision input).
 */
export function toCloudChatInput(messages: ChatCompletionMessageParam[]): {
  messages: ChatMessage[];
  imageBase64?: string;
} {
  const out: ChatMessage[] = [];
  let imageBase64: string | undefined;

  messages.forEach((msg, index) => {
    const role = msg.role === "developer" ? "system" : msg.role;
    if (role !== "system" && role !== "user" && role !== "assistant") return;

    const content = (msg as { content?: unknown }).content;
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      text = content.map(partText).filter(Boolean).join("\n");
      if (role === "user" && index === messages.length - 1) {
        imageBase64 = content.map(partJpegBase64).find(Boolean);
      }
    }
    if (!text.trim() && !(imageBase64 && index === messages.length - 1)) return;
    out.push({ role, content: text });
  });

  return imageBase64 ? { messages: out, imageBase64 } : { messages: out };
}

/** CloudClient reports failures as `ERROR: …` strings; turn them into errors. */
function errorFromResult(text: string): CloudClientRequestError {
  const status = /returned (\d{3})\b/.exec(text)?.[1];
  return new CloudClientRequestError(text.replace(/^ERROR:\s*/, ""), status ? Number(status) : undefined);
}

function chunk(
  model: string,
  content: string,
  finish: "stop" | null,
): OpenAI.Chat.Completions.ChatCompletionChunk {
  return {
    id: "cloud-client",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta: content ? { role: "assistant", content } : {},
        finish_reason: finish,
        logprobs: null,
      },
    ],
  };
}

export interface CloudClientCallOpts {
  messages: ChatCompletionMessageParam[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  env?: Env;
}

/** One-shot completion through the CloudClient. Throws on any provider error. */
export async function completeWithCloudClient(
  opts: CloudClientCallOpts,
): Promise<{ content: string; provider: string; model: string }> {
  const client = cloudClientOrThrow(opts.env ?? process.env);
  const input = toCloudChatInput(opts.messages);
  const text = await client.send({
    ...input,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
    signal: opts.signal,
  });
  if (text.startsWith("ERROR:")) throw errorFromResult(text);
  if (!text.trim()) throw new CloudClientRequestError(`${client.provider} returned an empty response.`);
  return { content: text, provider: client.provider, model: client.model };
}

/**
 * Streaming completion through the CloudClient, shaped as OpenAI chunks so
 * the chat route can consume it like any other provider.
 *
 * Fails at stream-open (before returning) when the provider errors before
 * the first token, so llmFailover can still hop or surface the error. A
 * provider error after tokens have arrived is thrown from the iterator.
 * Providers without SSE support in CloudClient (Anthropic, Gemini) answer
 * in one chunk.
 */
export async function streamWithCloudClient(
  opts: CloudClientCallOpts,
): Promise<{
  stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;
  provider: string;
  model: string;
}> {
  const client = cloudClientOrThrow(opts.env ?? process.env);
  const input = toCloudChatInput(opts.messages);
  const model = client.model;

  const queue: string[] = [];
  let streamed = "";
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  let settled = false;
  let result = "";
  let failure: unknown = null;
  const done = client
    .send({
      ...input,
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      signal: opts.signal,
      onToken: (token) => {
        streamed += token;
        queue.push(token);
        notify();
      },
    })
    .then(
      (text) => {
        result = text;
      },
      (err) => {
        failure = err;
      },
    )
    .finally(() => {
      settled = true;
      notify();
    });

  const finalError = (): unknown => {
    if (failure) return failure;
    if (result.startsWith("ERROR:")) return errorFromResult(result);
    if (!streamed && !result.trim()) {
      return new CloudClientRequestError(`${client.provider} returned an empty response.`);
    }
    // CloudClient appends a warning when the SSE stream ended on an error
    // event. A stream that simply ended without [DONE] is treated as complete.
    if (streamed && result !== streamed && !result.startsWith(`${streamed}\n\n⚠️ The response was cut off`)) {
      return new CloudClientRequestError(result.slice(streamed.length).replace(/^\s*⚠️\s*/, ""));
    }
    return null;
  };

  // Wait for the first token (or the end) so open-time errors throw here.
  while (!queue.length && !settled) {
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  if (!queue.length) {
    const err = finalError();
    if (err) throw err;
  }

  async function* iterate(): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
    try {
      while (true) {
        while (queue.length) yield chunk(model, queue.shift() as string, null);
        if (settled) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (queue.length || settled) notify();
        });
      }
      await done;
      const err = finalError();
      if (err) throw err;
      // Non-streaming providers (Anthropic / Gemini) deliver the whole reply here.
      if (!streamed && result) yield chunk(model, result, null);
      yield chunk(model, "", "stop");
    } finally {
      if (!settled) client.cancel();
    }
  }

  return { stream: iterate(), provider: client.provider, model };
}

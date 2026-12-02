import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CloudClientRequestError,
  cloudClientInChatChain,
  completeWithCloudClient,
  streamWithCloudClient,
  toCloudChatInput,
} from "../src/lib/cloudClientChat";

const ENV = {
  ANIMA_CLOUD_CLIENT_MODE: "after_workers",
  ANIMA_CLOUD_API_KEY: "sk-cloud-test",
  ANIMA_CLOUD_PROVIDER: "openrouter",
  ANIMA_CLOUD_MODEL: "test/model",
};

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function delta(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}

async function collect(stream: AsyncIterable<{ choices: Array<{ delta: { content?: string | null } }> }>) {
  let text = "";
  for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? "";
  return text;
}

describe("cloudClientInChatChain", () => {
  it("needs after_workers mode and a key", () => {
    expect(cloudClientInChatChain(ENV)).toBe(true);
    expect(cloudClientInChatChain({ ...ENV, ANIMA_CLOUD_CLIENT_MODE: "byok" })).toBe(false);
    expect(cloudClientInChatChain({ ...ENV, ANIMA_CLOUD_CLIENT_MODE: undefined })).toBe(false);
    expect(cloudClientInChatChain({ ...ENV, ANIMA_CLOUD_API_KEY: "  " })).toBe(false);
  });

  it("is false for a custom provider without a base URL instead of throwing", () => {
    expect(cloudClientInChatChain({ ...ENV, ANIMA_CLOUD_PROVIDER: "custom" })).toBe(false);
  });
});

describe("toCloudChatInput", () => {
  it("joins text parts, maps developer to system and drops tool turns", () => {
    const out = toCloudChatInput([
      { role: "developer", content: "be kind" },
      { role: "system", content: "persona" },
      { role: "user", content: [{ type: "text", text: "hi" }, { type: "text", text: "there" }] },
      { role: "tool", content: "x", tool_call_id: "1" },
      { role: "assistant", content: "hello" },
    ]);
    expect(out.messages).toEqual([
      { role: "system", content: "be kind" },
      { role: "system", content: "persona" },
      { role: "user", content: "hi\nthere" },
      { role: "assistant", content: "hello" },
    ]);
    expect(out.imageBase64).toBeUndefined();
  });

  it("lifts a JPEG data URL on the last user turn into imageBase64", () => {
    const out = toCloudChatInput([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
        ],
      },
    ]);
    expect(out.imageBase64).toBe("QUJD");
    expect(out.messages).toEqual([{ role: "user", content: "what is this?" }]);
  });
});

describe("CloudClient chat calls", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("completes and sends OpenRouter attribution headers", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "hey" } }] }), { status: 200 }),
    );
    const out = await completeWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 50,
      env: ENV,
    });
    expect(out).toEqual({ content: "hey", provider: "openrouter", model: "test/model" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(init.headers["X-Title"]).toBe("Anima Protocol");
    expect(JSON.parse(init.body)).toMatchObject({ model: "test/model", max_tokens: 50 });
  });

  it("throws a status-bearing error on an HTTP failure", async () => {
    fetchMock.mockResolvedValue(new Response("bad key", { status: 401 }));
    const err = await completeWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: ENV,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudClientRequestError);
    expect((err as CloudClientRequestError).status).toBe(401);
  });

  it("streams SSE deltas as OpenAI chunks", async () => {
    fetchMock.mockResolvedValue(sseResponse([delta("Hel"), delta("lo"), "data: [DONE]\n\n"]));
    const opened = await streamWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: ENV,
    });
    expect(opened.provider).toBe("openrouter");
    expect(await collect(opened.stream)).toBe("Hello");
  });

  it("fails at stream-open when the provider errors before any token", async () => {
    fetchMock.mockResolvedValue(new Response("quota", { status: 429 }));
    const err = await streamWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: ENV,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudClientRequestError);
    expect((err as CloudClientRequestError).status).toBe(429);
  });

  it("throws from the iterator when the stream errors after tokens", async () => {
    fetchMock.mockResolvedValue(
      sseResponse([delta("Hi"), `data: ${JSON.stringify({ error: { message: "upstream died" } })}\n\n`]),
    );
    const opened = await streamWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: ENV,
    });
    await expect(collect(opened.stream)).rejects.toThrow(/upstream died/);
  });

  it("accepts a stream that ends without [DONE]", async () => {
    fetchMock.mockResolvedValue(sseResponse([delta("Partial reply")]));
    const opened = await streamWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: ENV,
    });
    expect(await collect(opened.stream)).toBe("Partial reply");
  });

  it("answers Anthropic in one chunk and keeps every system block", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ content: [{ type: "text", text: "Hi from Claude" }] }), { status: 200 }),
    );
    const opened = await streamWithCloudClient({
      messages: [
        { role: "system", content: "persona" },
        { role: "system", content: "memory" },
        { role: "user", content: "hi" },
      ],
      env: { ...ENV, ANIMA_CLOUD_PROVIDER: "anthropic" },
    });
    expect(await collect(opened.stream)).toBe("Hi from Claude");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(init.body).system).toBe("persona\n\nmemory");
  });

  it("routes Gemini to generateContent", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hi" }] } }] }), { status: 200 }),
    );
    const out = await completeWithCloudClient({
      messages: [{ role: "user", content: "hi" }],
      env: { ...ENV, ANIMA_CLOUD_PROVIDER: "google", ANIMA_CLOUD_MODEL: "gemini-x" },
    });
    expect(out.content).toBe("Hi");
    expect(fetchMock.mock.calls[0][0]).toContain("/models/gemini-x:generateContent");
  });
});

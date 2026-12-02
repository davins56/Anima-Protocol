// Chat completion: the self-hosted Anima LLM (vLLM / Ollama / llama.cpp)
// whenever ANIMA_LOCAL_LLM_BASE_URL is a usable custom host. Ollama uses
// native POST /api/chat via ollamaChat.ts; vLLM stays on OpenAI-compatible
// /v1/chat/completions. That is anima-chat — not DeepSeek, not OpenAI. Workers AI (DeepSeek
// via AI Gateway) is only used when no custom host is configured.
// MiniMax / Deepshi stay out of the chat chain. A usable custom/local host is
// fail-closed: OpenRouter is not appended even when ANIMA_OPENROUTER_FALLBACK
// and a key are set. That flag only hops after Workers AI when no custom host
// is configured (DeepSeek 4006 / neuron quota).
//
// Local endpoint: ANIMA_LOCAL_LLM_BASE_URL (or VLLM_BASE_URL / OLLAMA_BASE_URL).
// Image generate/edit may still use Gemini / OpenAI on separate routes.
// See docs/custom-llm.md and docs/upgrade-audit.md.
//
// Intra-provider "model unavailable" fallback (routed tier → standard → light)
// is preserved so a retired/unknown local model tag doesn't hard-fail a turn
// when a smaller sibling model is still loaded.

import type OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import {
  errorCodeLower,
  errorFieldLower,
  isModelUnavailableError,
  type ModelTier,
  type ResolvedModel,
} from "./modelRouter";
import {
  getLocalLlmClient,
  getLocalLlmClientForBase,
  localLlmBaseUrl,
  getDeepshiApiKeySource,
  getDeepshiClient,
  getMinimaxApiKeySource,
  getMinimaxClient,
  getOpenRouterApiKeySource,
  getOpenRouterClient,
  hasDeepshiKey,
  hasMinimaxKey,
  hasLocalLlm,
  hasOpenRouterKey,
  DEEPSHI_DEFAULT_MODEL,
  isCloudRunRuntime,
  isLoopbackUnreachableRuntime,
  localLlmMaxRetries,
  logLocalLlmClientInitOnce,
  OPENROUTER_FREE_MODEL,
  OPENROUTER_FREE_MODEL_CANDIDATES,
  OPENROUTER_VENICE_UNCENSORED,
  MINIMAX_DEFAULT_MODEL,
  openRouterCascadeMaxRetries,
  summarizeLocalLlmBaseUrl,
} from "./openaiClient";
import { OPENROUTER_VENICE_UNCENSORED_FREE } from "./adultModelIds";
import {
  chooseLocalModel,
  describeModelMismatch,
  forgetModelSubstitution,
  getRememberedModel,
  listLocalModels,
  rememberModelSubstitution,
} from "./localModelCatalog";
import { getOpenWeightChatModel, resolveModelSpec } from "@workspace/llm";
import { LlmStreamTimeoutError } from "./consumeLlmStream";
import {
  combineAbortSignals,
  hostedReplyMaxTokens,
  LLM_LOCAL_FAILOVER_ATTEMPT_MS,
  LLM_LOCAL_FIRST_TOKEN_MS,
  openStreamAbort,
} from "./chatTimeouts";
import { usableLocalLlmBackupBaseUrl } from "./localLlmBackup";
import { isCloudflareChatBrain } from "./chatBrain";
import {
  cloudClientInChatChain,
  completeWithCloudClient,
  streamWithCloudClient,
} from "./cloudClientChat";
import { localChatKeepAliveFields } from "./localLlmWarm";
import { companionLlmTurnOpen, localCallSignal } from "./sidecarLlm";
import {
  capOllamaNumPredict,
  createOllamaChatCompletion,
  createOllamaChatStream,
  isOllamaNativeChatEnabled,
  OllamaChatError,
  probeOllamaModelListed,
} from "./ollamaChat";
import {
  completeWorkersAi,
  formatWorkersAiError,
  hasWorkersAiBinding,
  isWorkersAiFreeQuotaError,
  isWorkersAiNeuronQuotaError,
  isWorkersAiQuotaExhaustedThisIsolate,
  markWorkersAiQuotaExhausted,
  streamWorkersAi,
  workersAiSamplingOptions,
  type WorkersAiSampling,
  workersAiHttpFailure,
  workersAiBackgroundModel,
  workersAiChatModel,
  WORKERS_AI_FREE_PLAN_NEURONS_PER_DAY,
  WORKERS_AI_FREE_QUOTA_CODE,
  WORKERS_AI_FREE_QUOTA_HINT,
  WORKERS_AI_GATEWAY_ID,
  WorkersAiRequestError,
} from "./workersAi";

export { isWorkersAiNeuronQuotaError } from "./workersAi";

/**
 * Map a chat-completion failure to the JSON body for POST /api/ai/chat.
 * Workers AI quota stays 429; missing/misconfigured local Ollama is 503
 * with the setup hint; other provider errors keep their enriched message.
 */
export function chatCompletionHttpFailure(err: unknown): {
  status: number;
  error: string;
  code: string;
} {
  if (isWorkersAiFreeQuotaError(err)) {
    return workersAiHttpFailure(err);
  }
  const message =
    err instanceof Error ? err.message.trim() : String(err ?? "").trim();
  if (
    err instanceof LlmStreamTimeoutError ||
    isLlmAbortOrTimeoutError(err) ||
    /took too long to reply/i.test(message)
  ) {
    return {
      status: 502,
      error: /took too long to reply/i.test(message)
        ? message
        : localOnlyTimeoutMessage(),
      code: "ai_timeout",
    };
  }
  if (
    isWorkerSubrequestLimitError(err) ||
    /chat service is busy/i.test(message)
  ) {
    return {
      status: 503,
      error: LOCAL_LLM_SUBREQUEST_HINT,
      code: "ai_request_failed",
    };
  }
  if (
    /ANIMA_LOCAL_LLM|ANIMA_LLM_PROVIDER|ANIMA_OLLAMA_MODEL|does not serve a model named|Anima LLM authentication failed|cloud chat API/i.test(
      message,
    )
  ) {
    return {
      status: 503,
      error: message,
      code: "llm_not_configured",
    };
  }
  if (message) {
    return {
      status: 502,
      error: message,
      code: "ai_request_failed",
    };
  }
  return workersAiHttpFailure(err);
}

const CLOUD_FLAGSHIP_SETUP_HINT =
  "ANIMA_LOCAL_LLM_BASE_URL points at a cloud chat API (e.g. api.openai.com), not a self-hosted Anima LLM. " +
  "Deploy Ollama/vLLM with the anima-chat model, set " +
  "ANIMA_LOCAL_LLM_BASE_URL=https://<your-ollama-or-vllm-host>/v1 and ANIMA_OLLAMA_MODEL_STANDARD=anima-chat, then redeploy. " +
  "Chat does not fall through to MiniMax, Deepshi, or OpenRouter.";

const LOCAL_LLM_SETUP_HINT =
  "ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM. " +
  "On local Node: install Ollama (https://ollama.com), run `ollama pull qwen2.5:0.5b` or `pnpm llm:up`, then set " +
  "ANIMA_LOCAL_LLM_BASE_URL=http://localhost:11434/v1 and ANIMA_OLLAMA_MODEL_STANDARD=anima-chat. " +
  "On the Cloudflare Worker / Vercel, localhost is unreachable — set a public HTTPS …/v1 URL instead. " +
  "See docs/custom-llm.md.";

/** Self-hosted Anima LLM, or OpenRouter open-weight models (not flagship BYOK). */
/** `own` is the steward's own model (ownModel.ts), never part of the failover chain. */
/** `cloud` is the optional multi-provider CloudClient (ANIMA_CLOUD_CLIENT_MODE=after_workers). */
export type LlmProviderId = "local" | "minimax" | "deepshi" | "openrouter" | "workersai" | "own" | "cloud";

/** Brand for chat replies. */
export type LlmBrand = "anima" | "minimax" | "deepshi" | "openrouter" | "workersai" | "own" | "cloud";

/** Public, secret-free snapshot of chat routing (for /api/healthz/llm). */
export interface LlmRoutingStatus {
  status: "ok" | "error";
  preferred: LlmProviderId | null;
  brand: LlmBrand;
  /**
   * Secret-free custom/local endpoint diagnostics. Host only — never the full
   * URL with credentials. Use this to confirm ANIMA_LOCAL_LLM_BASE_URL +
   * model on Vercel without opening the env UI.
   */
  localEndpoint: {
    configured: boolean;
    host: string | null;
    hasV1Path: boolean;
    isHttps: boolean;
    isLocalhost: boolean;
    /** True when base URL is OpenAI/Groq/Gemini/etc. (invalid for Anima chat). */
    isCloudFlagship: boolean;
    /**
     * True when the operator set a localhost/loopback URL on a runtime that
     * cannot reach loopback (Workers / Vercel). `configured` is false.
     */
    isLoopbackMisconfigured: boolean;
    backend: string;
    model: string;
    /** True when Ollama chat uses native POST /api/chat instead of /v1. */
    nativeChat: boolean;
  };
  /** Secret-free OpenRouter diagnostics. */
  openrouter: {
    configured: boolean;
    model: string;
    isFreeTier: boolean;
    /** Env var name that supplied the key (never the secret). */
    env: string | null;
    /** True when a paid model 402'd and later turns use the free-tier model. */
    creditFallback: boolean;
  };
  minimax: {
    configured: boolean;
    model: string;
    env: string | null;
  };
  deepshi: {
    configured: boolean;
    model: string;
    env: string | null;
  };
  /** Secret-free Workers AI diagnostics. */
  workersai: {
    configured: boolean;
    model: string;
    gateway: string;
    /** Cloudflare Workers AI error when the free-plan neuron cap is hit. */
    quotaCode: number;
    freePlanNeuronsPerDay: number;
    quotaHint: string;
  };
  /** Ordered provider chain for this process. */
  chain: LlmProviderId[];
  /**
   * ANIMA_CHAT_BRAIN: "cloudflare" runs chat + background jobs on Workers AI
   * with no self-hosted host; "self-hosted" prefers ANIMA_LOCAL_LLM_BASE_URL.
   */
  brain: "cloudflare" | "self-hosted";
  /** Chain background brain jobs use (empty = they are skipped). */
  backgroundChain: LlmProviderId[];
  /**
   * True when chat is fail-closed to the self-hosted Anima LLM. OpenRouter
   * must not take over even if a key and ANIMA_OPENROUTER_FALLBACK are set
   * while a usable local host is preferred.
   */
  customOnly: boolean;
  /**
   * True when ANIMA_OPENROUTER_FALLBACK is 1|true|yes. That hops after Workers
   * AI (4006) only when no usable custom host is configured. It does not
   * append OpenRouter after a preferred self-hosted LLM (customOnly).
   */
  openRouterFallback: boolean;
  note: string;
}

/** Secret-free live probe result for a chat provider (for /api/healthz/llm?probe=1). */
export interface LlmProviderProbeResult {
  provider: LlmProviderId;
  configured: boolean;
  ok: boolean;
  status?: number;
  errorKind?: "auth" | "quota" | "connection" | "busy" | "other";
  message?: string;
  /** Operator-facing fix when errorKind is auth or connection (secret-free). */
  hint?: string;
  /** The model the turn actually ran on (may differ from `configuredModel`). */
  model?: string;
  /** The tag from ANIMA_*_MODEL_* / the registry, before any discovery. */
  configuredModel?: string;
  /** Model ids the endpoint reports via `/v1/models` — empty if unsupported. */
  availableModels?: string[];
  latencyMs?: number;
}

export interface ChatStreamRequest {
  tier: ModelTier;
  model: string;
  maxTokens: number;
  messages: ChatCompletionMessageParam[];
  temperature?: number;
  /**
   * Chat-mind sampling (top_p, penalties). Sent to Workers AI and
   * OpenRouter only when set; the legacy path leaves it unset.
   */
  sampling?: WorkersAiSampling | null;
  /** Skip these providers (mid-stream fallback after one already died). */
  excludeProviders?: LlmProviderId[];
  /** Cancel the in-flight stream open (e.g. a caller-side timeout). */
  signal?: AbortSignal;
  /**
   * True background streams stay on the self-hosted model. User-waited
   * routes leave this unset so they keep `getProviderChain()`.
   */
  localOnly?: boolean;
  /**
   * Server adult-mode decision. Routes this turn to OpenRouter Venice
   * Uncensored only — never Workers AI, local, OpenAI, or Gemini.
   */
  adultActive?: boolean;
  /**
   * A user-facing companion reply. Hosted providers then get at least the
   * companion reply room (`hostedReplyMaxTokens`), so a cap sized for the
   * local 0.5B model cannot cut a hosted reply mid-sentence. Local keeps
   * `maxTokens` as given.
   */
  companionReply?: boolean;
}

function hostedTokens(req: ChatStreamRequest, model: string): number {
  return req.companionReply ? hostedReplyMaxTokens(req.maxTokens, model) : req.maxTokens;
}

/**
 * True only when OpenRouter is actually in the chat chain AND already on a
 * :free model. Production is local-only (`chain: ["local"]`); the unused
 * OpenRouter :free key must not stretch the stream-open budget to 80s.
 */
export function usesFreeTierOpenBudget(): boolean {
  return getProviderChain().includes("openrouter") && isOpenRouterAlreadyFreeTier();
}

/**
 * Honor a caller cap on local Ollama/vLLM. OpenRouter already uses
 * `Math.min(req.maxTokens, m.maxTokens)`; the local branch used to send
 * `m.maxTokens` (4–8k) and ignore `/chat/messages`.
 */
export function honorCallerMaxTokens(
  requested: number | undefined,
  modelMax: number,
): number {
  const cap =
    Number.isFinite(modelMax) && modelMax > 0 ? Math.floor(modelMax) : 1024;
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return cap;
  }
  return Math.min(Math.max(Math.floor(requested), 1), cap);
}

/**
 * Every local generate, native or `/v1`, stops at `OLLAMA_NUM_PREDICT_CAP`
 * (200). A longer decode on the single-CPU droplet holds the only slot.
 */
export function localOllamaMaxTokens(
  requested: number | undefined,
  modelMax: number,
  ceiling?: number,
): number {
  return capOllamaNumPredict(
    honorCallerMaxTokens(requested, modelMax),
    ceiling,
  );
}

export interface ChatStreamResult {
  stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;
  provider: LlmProviderId;
  brand: LlmBrand;
  model: string;
  tier: ModelTier;
  /** True when local failed and OpenRouter answered instead. */
  failedOver: boolean;
}

export interface ChatCompletionRequest {
  tier: ModelTier;
  model?: string;
  maxTokens: number;
  messages: ChatCompletionMessageParam[];
  temperature?: number;
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  toolChoice?: OpenAI.Chat.Completions.ChatCompletionToolChoiceOption;
  /** Cancel the in-flight request (e.g. a caller-side timeout) instead of leaving it running server-side. */
  signal?: AbortSignal;
  /**
   * True background work stays on the self-hosted model. Token budget and
   * wall time belong to the caller (the slot grant). User-waited routes
   * leave this unset so they keep `getProviderChain()`.
   */
  localOnly?: boolean;
  /** Server adult-mode decision. Venice Uncensored on OpenRouter only. */
  adultActive?: boolean;
  /**
   * Native Ollama otherwise clamps `num_predict` to `OLLAMA_NUM_PREDICT_CAP`
   * (200). Deferred JSON jobs raise it to their own budget. Chat replies
   * leave this unset.
   */
  ollamaPredictCeiling?: number;
}

export interface ChatCompletionResult {
  content: string;
  provider: LlmProviderId;
  brand: LlmBrand;
  model: string;
  tier: ModelTier;
  /** True when local failed and OpenRouter answered instead. */
  failedOver: boolean;
  toolCalls?: OpenAI.Chat.Completions.ChatCompletionMessageToolCall[] | null;
}

/** Every user chat turn starts fresh — kept as a no-op for API compatibility. */
export function beginChatProviderTurn(): void {
  // No sticky failover state exists anymore; nothing to reset.
}

/**
 * Chat is fail-closed to the self-hosted Anima LLM. Production sets
 * ANIMA_LLM_PROVIDER=custom; this stays true even when the env is unset so
 * MiniMax / Deepshi / OpenRouter cannot re-enter the chat chain.
 */
export function preferCustomLlmOnly(): boolean {
  return true;
}

/** True when the operator explicitly selected MiniMax instead of local chat. */
export function preferMinimaxOnly(): boolean {
  const raw = (process.env.ANIMA_LLM_PROVIDER || "").trim().toLowerCase();
  return raw === "minimax" || raw === "minimax-only";
}

/** True when the operator explicitly selected Deepshi instead of local chat. */
export function preferDeepshiOnly(): boolean {
  const raw = (process.env.ANIMA_LLM_PROVIDER || "").trim().toLowerCase();
  return raw === "deepshi" || raw === "deepshi-only";
}

/**
 * Temporary OpenRouter hop after Workers AI when ANIMA_OPENROUTER_FALLBACK
 * is 1|true|yes and no usable custom host is configured. Does not hop after
 * a preferred self-hosted LLM (customOnly), even when the key is bound.
 */
export function allowOpenRouterFallback(): boolean {
  const raw = (process.env.ANIMA_OPENROUTER_FALLBACK || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** Allow a configured local Anima host to fail over to OpenRouter. */
export function allowLocalLlmFallback(): boolean {
  const raw = (process.env.ANIMA_LOCAL_LLM_FALLBACK || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** True when the first usable chat provider is the self-hosted Anima LLM. */
export function isAnimaCustomMode(): boolean {
  const chain = getProviderChain();
  return chain.length === 0 || chain[0] === "local";
}

/** Prefer free OpenRouter models when ANIMA_OPENROUTER_FREE is truthy. */
export function preferOpenRouterFreeTier(): boolean {
  const raw = (process.env.ANIMA_OPENROUTER_FREE || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "free";
}

export function isOpenRouterFreeModel(model: string): boolean {
  return model.trim().toLowerCase().endsWith(":free");
}

/**
 * Once OpenRouter confirms an account-level credit/payment failure on a paid
 * model, later turns in this isolate skip straight to the free-tier model so a
 * valid free key is not mistaken for "key not set".
 */
let openRouterCreditFallback = false;

export function isOpenRouterCreditFallback(): boolean {
  return openRouterCreditFallback;
}

/** Test helper — clear the in-process free-tier fallback. */
export function resetOpenRouterCreditFallbackForTests(): void {
  openRouterCreditFallback = false;
}

function resolveOpenRouterFamilyModel(): string | null {
  const family =
    process.env.ANIMA_OPENROUTER_MODEL_FAMILY?.trim() ||
    process.env.ANIMA_OPEN_WEIGHT_MODEL_FAMILY?.trim();
  return getOpenWeightChatModel(family)?.openRouterModel ?? null;
}

/** Resolve OpenRouter model for a tier (Venice Uncensored by default). */
export function resolveOpenRouterModel(tier: ModelTier): ResolvedModel {
  const tierKey = `ANIMA_OPENROUTER_MODEL_${tier.toUpperCase()}` as const;
  const fromTier = process.env[tierKey]?.trim();
  const fromStandard = process.env.ANIMA_OPENROUTER_MODEL_STANDARD?.trim();
  const fromFamily = resolveOpenRouterFamilyModel();
  let model =
    fromTier ||
    fromStandard ||
    fromFamily ||
    (preferOpenRouterFreeTier() ? OPENROUTER_FREE_MODEL : OPENROUTER_VENICE_UNCENSORED);
  if (openRouterCreditFallback && !isOpenRouterFreeModel(model)) {
    model = OPENROUTER_FREE_MODEL;
  }
  const maxTokens = tier === "light" ? 4096 : tier === "heavy" ? 16384 : 8192;
  return { tier, model, maxTokens };
}

/** Resolve MiniMax model for a tier. MiniMax uses one model unless overridden. */
export function resolveMinimaxModel(tier: ModelTier): ResolvedModel {
  const model =
    process.env[`ANIMA_MINIMAX_MODEL_${tier.toUpperCase()}`]?.trim() ||
    process.env.ANIMA_MINIMAX_MODEL?.trim() ||
    process.env.MINIMAX_MODEL?.trim() ||
    MINIMAX_DEFAULT_MODEL;
  const maxTokens = tier === "light" ? 4096 : tier === "heavy" ? 16384 : 8192;
  return { tier, model, maxTokens };
}

/** Resolve Deepshi model for a tier. Default is deepshi-3.0. */
export function resolveDeepshiModel(tier: ModelTier): ResolvedModel {
  const model =
    process.env[`ANIMA_DEEPSHI_MODEL_${tier.toUpperCase()}`]?.trim() ||
    process.env.ANIMA_DEEPSHI_MODEL?.trim() ||
    process.env.DEEPSHI_MODEL?.trim() ||
    DEEPSHI_DEFAULT_MODEL;
  const maxTokens = tier === "light" ? 4096 : tier === "heavy" ? 16384 : 8192;
  return { tier, model, maxTokens };
}

/** Resolve model for local vLLM / Ollama OpenAI-compatible serving. */
export function resolveLocalModel(
  tier: ModelTier,
  opts?: { adultActive?: boolean },
): ResolvedModel {
  if (opts?.adultActive) {
    const maxTokens = tier === "light" ? 4096 : tier === "heavy" ? 16384 : 8192;
    const model =
      process.env.ANIMA_ADULT_LOCAL_MODEL?.trim() ||
      process.env.ANIMA_OLLAMA_MODEL_ADULT?.trim() ||
      "anima-uncensored";
    return { tier, model, maxTokens };
  }
  // Default to ollama (bootstrap anima-chat). Set ANIMA_LOCAL_LLM_BACKEND=vllm
  // for GPU Ministral / OpenAI-compatible vLLM serve.
  const backend = (process.env.ANIMA_LOCAL_LLM_BACKEND || "").trim().toLowerCase();
  const registryProvider = backend === "vllm" ? "vllm" : "ollama";
  const spec = resolveModelSpec(tier, registryProvider);
  return {
    tier,
    model: spec.model,
    maxTokens: spec.maxTokens,
  };
}

function localUsable(): boolean {
  return hasLocalLlm() && !cloudFlagshipMisconfigured();
}

/**
 * Background generates stay on the self-hosted model. Fallback flags and
 * cloud keys do not apply. An unusable local host yields an empty chain
 * so the call fails closed instead of hopping to Workers AI or OpenRouter.
 */
export function localOnlyProviderChain(): LlmProviderId[] {
  if (localUsable()) return ["local"];
  // Cloudflare brain: background jobs (evolution, consolidation, dreams,
  // journal, resting mode, proactive) run on the Worker's own Workers AI
  // binding — still first-party infra, never OpenRouter or a cloud flagship.
  if (cloudflareBrainBackgroundEnabled() && hasWorkersAiBinding()) {
    return ["workersai"];
  }
  return [];
}

/**
 * Background jobs follow the Cloudflare brain unless the operator turns them
 * off (`ANIMA_WORKERS_AI_BACKGROUND=false`) to save free-plan neurons for chat.
 */
export function cloudflareBrainBackgroundEnabled(): boolean {
  if (!isCloudflareChatBrain()) return false;
  const raw = (process.env.ANIMA_WORKERS_AI_BACKGROUND || "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "no" || raw === "off");
}

/**
 * Background `localOnly` calls must not open an Ollama request while
 * `chat_turns` says someone is chatting. Ollama runs one generate at a
 * time, in arrival order, so a request that is already sent sits ahead of
 * the reply until its HTTP connection closes.
 */
export class LocalModelHeldForChatError extends Error {
  readonly code = "llm_busy";

  constructor() {
    super("The local model is reserved for an active chat.");
    this.name = "LocalModelHeldForChatError";
  }
}

async function refuseBackgroundSendWhileChatActive(localOnly?: boolean): Promise<void> {
  if (!localOnly) return;
  const { localChatActivityActive } = await import("./localLlmPriority");
  // Ledger only. A caller that already incremented the same-isolate
  // companion counter (the ai-chat probe) must still be allowed to send.
  // Another isolate's chat is visible in chat_turns.
  if (await localChatActivityActive({ ledgerOnly: true })) {
    throw new LocalModelHeldForChatError();
  }
}

/**
 * Ordered chat providers. A usable self-hosted Anima LLM
 * (`ANIMA_LOCAL_LLM_BASE_URL`, model anima-chat) is preferred over Workers
 * AI DeepSeek and over OpenAI. customOnly / local-preferred is fail-closed:
 * OpenRouter is not appended even when ANIMA_OPENROUTER_FALLBACK and a key
 * are set. That flag only hops after Workers AI when no custom host is
 * configured (DeepSeek 4006). MiniMax / Deepshi never fill the gap.
 */
export type ProviderChainOpts = { adultActive?: boolean };

/**
 * Adult chat may use OpenRouter (default: Venice Uncensored :free) and/or a
 * self-hosted uncensored model. An empty chain means the route is
 * unavailable — callers must fail closed. Workers AI, OpenAI, and Gemini
 * never appear in this chain.
 */
export function adultChatRouteAvailable(): boolean {
  return getProviderChain({ adultActive: true }).length > 0;
}

export const ADULT_ROUTE_UNAVAILABLE =
  "Adult mode needs a $0 uncensored route: OpenRouter Venice Uncensored " +
  `free (${OPENROUTER_VENICE_UNCENSORED_FREE}) or a self-hosted model ` +
  "(Ollama `anima-uncensored`). Set OPENROUTER_API_KEY and/or " +
  "ANIMA_LOCAL_LLM_BASE_URL on the API server. Override the OpenRouter " +
  "model with ANIMA_ADULT_MODEL and optional ANIMA_ADULT_MODEL_FALLBACKS " +
  "(comma-separated). Adult turns never use Workers AI, OpenAI, or Gemini.";

export function adultRouteUnavailableError(): Error {
  const err = new Error(ADULT_ROUTE_UNAVAILABLE);
  (err as { code?: string }).code = "adult_route_unavailable";
  return err;
}

function splitModelList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Adult OpenRouter models: ANIMA_ADULT_MODEL (default Venice :free), then
 * ANIMA_ADULT_MODEL_FALLBACKS. Family / ANIMA_OPENROUTER_FREE / general
 * :free candidates (Gemma, MiniMax, Nemotron) are not appended — those
 * models are not uncensored. Paid Venice is used only if the operator
 * puts that id in the env list.
 */
export function resolveAdultOpenRouterModels(tier: ModelTier = "standard"): ResolvedModel[] {
  const maxTokens = tier === "light" ? 4096 : tier === "heavy" ? 16384 : 8192;
  const primary =
    process.env.ANIMA_ADULT_MODEL?.trim() || OPENROUTER_VENICE_UNCENSORED_FREE;
  const models: string[] = [];
  for (const model of [primary, ...splitModelList(process.env.ANIMA_ADULT_MODEL_FALLBACKS)]) {
    if (model && !models.includes(model)) models.push(model);
  }
  return models.map((model) => ({ tier, model, maxTokens }));
}

export function resolveAdultOpenRouterModel(tier: ModelTier = "standard"): ResolvedModel {
  return resolveAdultOpenRouterModels(tier)[0];
}

export function getProviderChain(opts?: ProviderChainOpts): LlmProviderId[] {
  if (opts?.adultActive) {
    const chain: LlmProviderId[] = [];
    if (hasOpenRouterKey()) chain.push("openrouter");
    if (localUsable()) chain.push("local");
    return chain;
  }
  if (localUsable()) {
    const chain: LlmProviderId[] = ["local"];
    if (allowLocalLlmFallback() && hasOpenRouterKey()) {
      chain.push("openrouter");
    }
    return chain;
  }
  if (hasWorkersAiBinding()) {
    const chain: LlmProviderId[] = ["workersai"];
    // Optional CloudClient hop (ANIMA_CLOUD_CLIENT_MODE=after_workers). Only
    // behind Workers AI: never after a usable custom host (customOnly), never
    // for adult turns, never for background jobs.
    if (cloudClientInChatChain()) chain.push("cloud");
    if (allowOpenRouterFallback() && hasOpenRouterKey()) {
      chain.push("openrouter");
    }
    return chain;
  }
  return [];
}

/**
 * Auth / model / app errors from the custom host must surface. Connection
 * and timeout failures hop only when a next provider exists — with
 * customOnly that is never OpenRouter, so the turn returns ai_timeout /
 * connection instead of silently calling cloud.
 *
 * Workers AI → OpenRouter on hoppable Workers AI failures, especially error
 * 4006 / daily free neuron allocation, when fallback is on and no custom
 * host is configured.
 *
 * OpenRouter → MiniMax on hoppable provider blips (400/429/5xx) and on
 * OpenRouter ZDR / data-policy / guardrail exclusion (those bind only the
 * OpenRouter account; MiniMax Global is not affected). Daily/minute free
 * caps still stop the chain — another provider cannot raise that quota.
 */
export function shouldTryNextProvider(
  provider: LlmProviderId,
  err: unknown,
  hasNext: boolean,
  opts?: { adultActive?: boolean; nextProvider?: LlmProviderId },
): boolean {
  if (!hasNext) return false;
  // Adult OpenRouter failures (no live :free endpoint, daily 50-request cap,
  // 404, credits) may hop to a configured self-hosted uncensored model.
  if (opts?.adultActive && provider === "openrouter" && opts.nextProvider === "local") {
    return true;
  }
  if (provider === "local") {
    return isProviderConnectionError(err) || isLlmAbortOrTimeoutError(err);
  }
  if (provider === "workersai") {
    return isWorkersAiHoppableError(err);
  }
  if (provider === "openrouter") {
    if (isOpenRouterZdrOrDataPolicyError(err)) return true;
    if (isOpenRouterAccountPolicyError(err)) return false;
    const model = attemptedOpenRouterModel(err) || OPENROUTER_FREE_MODEL;
    return shouldTryNextOpenRouterFreeModel(err, model);
  }
  return true;
}

function errorHttpStatus(err: unknown): number | null {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const status = (current as { status?: unknown }).status;
    if (typeof status === "number" && status > 0) return status;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Primary Ollama is saturated or refusing new work. Distinct from an auth
 * failure, which must not be retried against the backup with the same key.
 */
export function isLocalLlmBusyError(err: unknown): boolean {
  const status = errorHttpStatus(err);
  if (status === 429 || status === 503) return true;
  const msg = errorFieldLower(
    err && typeof err === "object" ? (err as { message?: unknown }).message : err,
  );
  return /busy|overloaded|queue|too many requests|model is loading|server is busy/.test(msg);
}

/**
 * Switch to `ANIMA_LOCAL_LLM_BACKUP_BASE_URL` after the primary self-hosted
 * host times out, errors, or is busy. Auth failures stay on the primary so a
 * bad bearer is not retried as if the host were down. Subrequest-limit
 * failures are this isolate, not the host. Never used to select OpenRouter
 * or OpenAI — callers only pass the backup URL when it is configured.
 */
export function shouldFailoverToLocalBackup(err: unknown): boolean {
  if (!err) return false;
  if (isProviderAuthError(err)) return false;
  if (isWorkerSubrequestLimitError(err)) return false;
  const status = errorHttpStatus(err);
  if (status === 400 || status === 422) return false;
  if (isLlmAbortOrTimeoutError(err)) return true;
  if (isProviderConnectionError(err)) return true;
  if (isLocalLlmBusyError(err)) return true;
  if (status != null && status >= 500) return true;
  if (status === 404) return true;
  return false;
}

/**
 * Separate from the parent budget so a primary timeout can still open the
 * backup host. Does not abort the parent signal.
 */
function localBackupHostSignal(parent?: AbortSignal): {
  signal: AbortSignal;
  cancel: () => void;
} {
  const attempt = openStreamAbort(LLM_LOCAL_FIRST_TOKEN_MS);
  if (!parent || parent.aborted) return attempt;
  return {
    signal: combineAbortSignals(parent, attempt.signal),
    cancel: attempt.cancel,
  };
}

function openAiClientForLocalBase(baseUrl: string): OpenAI | null {
  const primary = localLlmBaseUrl();
  if (primary && primary === baseUrl.replace(/\/$/, "")) return getLocalLlmClient();
  return getLocalLlmClientForBase(baseUrl);
}

/** Caller abort / stream-open timeout — hoppable when a next provider exists. */
export function isLlmAbortOrTimeoutError(err: unknown): boolean {
  if (err instanceof LlmStreamTimeoutError) return true;
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === "string") {
      if (/aborted|abort|timed?\s*out|timeout/i.test(current)) return true;
    } else if (current && typeof current === "object") {
      if (current instanceof LlmStreamTimeoutError) return true;
      const name = errorFieldLower((current as { name?: unknown }).name);
      const code = errorCodeLower(current as { code?: unknown });
      const msg = errorFieldLower((current as { message?: unknown }).message);
      if (name.includes("abort") || name.includes("timeout")) return true;
      if (
        code === "etimeout" ||
        code === "etimedout" ||
        code === "abort_err" ||
        code === "und_err_connect_timeout"
      ) {
        return true;
      }
      if (
        msg.includes("aborted") ||
        msg.includes("abort") ||
        msg.includes("timed out") ||
        msg.includes("timeout")
      ) {
        return true;
      }
      current =
        "cause" in current ? (current as { cause?: unknown }).cause : undefined;
      continue;
    }
    break;
  }
  return false;
}

/**
 * Local generate can stall past the Worker wall if it shares the caller's
 * abort. When a next hop exists, abort the local attempt first so OpenRouter
 * still has the parent signal.
 */
function localAttemptSignal(
  parent: AbortSignal | undefined,
  hasNext: boolean,
): { signal?: AbortSignal; cancel: () => void } {
  if (!hasNext || !parent || parent.aborted) {
    return { signal: parent, cancel: () => {} };
  }
  const attempt = openStreamAbort(LLM_LOCAL_FAILOVER_ATTEMPT_MS);
  return {
    signal: combineAbortSignals(parent, attempt.signal),
    cancel: attempt.cancel,
  };
}

/** Workers AI failures that may hop to OpenRouter when it is next in chain. */
export function isWorkersAiHoppableError(err: unknown): boolean {
  if (isWorkersAiFreeQuotaError(err) || isWorkersAiNeuronQuotaError(err)) return true;
  if (isProviderConnectionError(err)) return true;
  if (isProviderQuotaError(err)) return true;
  if (isOpenRouterTransientGatewayError(err)) return true;
  // Other inference/gateway failures (3006, overloaded, empty reply) are
  // hoppable while ANIMA_OPENROUTER_FALLBACK is the temporary escape.
  return Boolean(err);
}

function brandFor(provider: LlmProviderId): LlmBrand {
  if (provider === "openrouter") return "openrouter";
  if (provider === "minimax") return "minimax";
  if (provider === "deepshi") return "deepshi";
  if (provider === "workersai") return "workersai";
  if (provider === "cloud") return "cloud";
  return "anima";
}

/** Collect message / code / cause fragments without secrets (max ~200 chars). */
function summarizeError(err: unknown): string {
  if (!err) return "unknown error";
  if (typeof err === "string") return err.slice(0, 200);

  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  // Walk Error.cause so "Connection error." + SSL_ERROR_SYSCALL both show up.
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === "string") {
      parts.push(current.slice(0, 120));
      break;
    }
    if (typeof current !== "object") {
      parts.push(String(current).slice(0, 120));
      break;
    }
    const e = current as {
      name?: string;
      status?: number;
      code?: string;
      type?: string;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof e.status === "number") parts.push(`HTTP ${e.status}`);
    if (e.code) parts.push(String(e.code));
    else if (e.type) parts.push(String(e.type));
    if (e.message) parts.push(String(e.message).slice(0, 120));
    else if (e.name && e.name !== "Error") parts.push(e.name);
    current = e.cause;
  }

  if (!parts.length) return String(err).slice(0, 200);
  // Deduplicate near-identical fragments ("Connection error." twice).
  const uniq: string[] = [];
  for (const p of parts) {
    const norm = p.trim().toLowerCase();
    if (!norm) continue;
    if (uniq.some((u) => u.toLowerCase() === norm)) continue;
    uniq.push(p.trim());
  }
  return uniq.join(" — ").slice(0, 200);
}

/**
 * Shared operator hint when the self-hosted LLM rejects the bearer token.
 * A Caddy / tunnel proxy in front of Ollama returns 401; some edges/proxies
 * surface the same failure as 403 with an empty body.
 */
export const LOCAL_LLM_AUTH_FIX_HINT =
  "ANIMA_LOCAL_LLM_API_KEY on the Cloudflare Worker (Secrets Store binding in wrangler.jsonc) " +
  "or Vercel must exactly match PROXY_AUTH_TOKEN on the LLM host, then redeploy. " +
  "To drop the self-hosted host entirely, set ANIMA_CHAT_BRAIN=cloudflare (docs/chat-brain.md).";

/**
 * Shared operator hint when the Worker / Vercel cannot open a TCP/TLS session
 * to a home-box / named-tunnel LLM host. Distinct from auth (401/403): the
 * machine is down, sleeping, or TLS is broken. A localhost URL on Workers is
 * CF error 1003, not this hint. Do not use this copy for Fly / public hosts
 * or for Worker subrequest-limit failures.
 */
export const LOCAL_LLM_CONNECTION_FIX_HINT =
  "The self-hosted Anima LLM host did not accept a connection. " +
  "Wake the home box / named Cloudflare Tunnel (scripts/llm/public-v1/README.md) " +
  "or check that ANIMA_LOCAL_LLM_BASE_URL is a public HTTPS …/v1 URL. " +
  "Chat does not fall through to OpenRouter or MiniMax.";

/**
 * Public / Fly host is unreachable. Same fail-closed rule, without the
 * tunnel / home-box recipe that is wrong when chat is pointed at Fly.
 */
export const LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT =
  "The Anima LLM host did not accept a connection. " +
  "Please try again shortly. Chat does not fall through to OpenRouter or MiniMax.";

/**
 * Cloudflare Worker burned its per-invocation subrequest budget. Never leak
 * the raw "Too many subrequests" string or tunnel/home-box copy — the host
 * may be up; this isolate just ran out of outbound hops.
 */
export const LOCAL_LLM_SUBREQUEST_HINT =
  "The companion could not finish this reply because the chat service is busy. " +
  "Please try again in a moment. Chat does not fall through to OpenRouter or MiniMax.";

/** Named Cloudflare Tunnel / loopback hosts that should keep the home-box recipe. */
export function isHomeTunnelLlmHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h === "0.0.0.0"
  ) {
    return true;
  }
  return (
    h === "llm.anima-protocol.com" ||
    h.endsWith(".trycloudflare.com") ||
    h.endsWith(".cfargotunnel.com")
  );
}

/** Connection-fix copy that matches the configured host, not a stale tunnel recipe. */
export function localLlmConnectionHint(host?: string | null): string {
  return isHomeTunnelLlmHost(host)
    ? LOCAL_LLM_CONNECTION_FIX_HINT
    : LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT;
}

/**
 * Cloudflare isolate exhausted its outbound hop budget. The OpenAI SDK wraps
 * this as APIConnectionError ("Connection error.") with the CF message in
 * cause — do not treat it as a down home box.
 */
export function isWorkerSubrequestLimitError(err: unknown): boolean {
  const hay = errorTextHaystack(err);
  return (
    hay.includes("too many subrequests") ||
    hay.includes("subrequest limit") ||
    hay.includes("too many subrequests by single worker invocation")
  );
}

function localRequestOptions(signal?: AbortSignal): {
  maxRetries: number;
  signal?: AbortSignal;
} {
  return {
    maxRetries: localLlmMaxRetries(),
    ...(signal ? { signal } : {}),
  };
}

/** True when this local turn should use native Ollama /api/chat (no tools). */
function useOllamaNativeChat(hasTools = false): boolean {
  return isOllamaNativeChatEnabled() && !hasTools;
}

/** Honest timeout when customOnly / local-only cannot hop to OpenRouter. */
export const LOCAL_LLM_TIMEOUT_HINT =
  "The self-hosted Anima LLM took too long to reply. " +
  "The model may still be waking — wait a moment and send again. " +
  "Chat does not fall through to OpenRouter.";

export const COMPANION_TIMEOUT_HINT =
  "The companion took too long to reply. Please try again.";

export function isLocalOnlyProviderChain(): boolean {
  const chain = getProviderChain();
  return chain.length === 1 && chain[0] === "local";
}

export function localOnlyTimeoutMessage(): string {
  return isLocalOnlyProviderChain() ? LOCAL_LLM_TIMEOUT_HINT : COMPANION_TIMEOUT_HINT;
}

const OPENROUTER_SETUP_HINT =
  "Set OPENROUTER_API_KEY (free at https://openrouter.ai/keys). " +
  `Default model is Venice Uncensored (${OPENROUTER_VENICE_UNCENSORED}). ` +
  `A free key with no credits automatically falls back to ${OPENROUTER_FREE_MODEL}. ` +
  `To skip Venice entirely set ANIMA_OPENROUTER_FREE=true. ` +
  "Gemini/Groq/Kimi/Grok/ChatGPT are intentionally not used.";

const OPENROUTER_CREDITS_HINT =
  `Your OPENROUTER_API_KEY is configured, but this OpenRouter account has no credits ` +
  `for Venice Uncensored (${OPENROUTER_VENICE_UNCENSORED}). ` +
  `Add credits at https://openrouter.ai/settings/credits, or set ANIMA_OPENROUTER_FREE=true ` +
  `to use ${OPENROUTER_FREE_MODEL}.`;

const OPENROUTER_FREE_DAILY_HINT =
  "Today's free OpenRouter messages are used up. " +
  "Add $10 at https://openrouter.ai/settings/credits to unlock 1000 requests/day and paid models. " +
  "The free daily limit resets at midnight UTC.";

const OPENROUTER_FREE_MINUTE_HINT =
  "OpenRouter's free model per-minute limit is temporarily throttling chat. " +
  "Wait a minute and retry, or add credits at https://openrouter.ai/settings/credits for higher limits.";

/**
 * Used when chat is already on a :free model (ANIMA_OPENROUTER_FREE or an
 * explicit :free override). Never mentions Venice credits or setting
 * ANIMA_OPENROUTER_FREE — that advice is wrong and was the production toast.
 * Exported so SSE / tests can remap the raw OpenRouter wrapper.
 */
export const OPENROUTER_FREE_PROVIDER_HINT =
  `The OpenRouter free-tier model is temporarily unavailable ` +
  `(provider rejection, rate limit, or gateway error on ${OPENROUTER_FREE_MODEL} or a :free fallback). ` +
  `Retry shortly, or add credits at https://openrouter.ai/settings/credits for paid models.`;

export const MINIMAX_DIRECT_FAIL_HINT =
  "MiniMax Global (api.minimax.io) also failed after OpenRouter free-tier hops. " +
  "Check MINIMAX_API_KEY / ANIMA_MINIMAX_API_KEY and ANIMA_MINIMAX_MODEL, then retry, " +
  "or add OpenRouter credits at https://openrouter.ai/settings/credits.";

/**
 * User-facing copy when OpenRouter excludes every endpoint for ZDR / data
 * policy / guardrails and no later provider (MiniMax, local) answered.
 * Never include the raw multi-line OpenRouter dump ("0 endpoints out of…").
 */
export const OPENROUTER_ZDR_PRIVACY_HINT =
  "OpenRouter blocked this model because of your account's Zero Data Retention (ZDR) settings. " +
  "Allow the model (or turn off ZDR) at https://openrouter.ai/settings/privacy. " +
  "OpenRouter ZDR does not apply to MiniMax Global — set MINIMAX_API_KEY to keep chatting without changing OpenRouter privacy.";

const CONNECTION_CODE_RE =
  /^(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT)$/i;

/** True when the OpenAI SDK / undici could not reach the LLM host at all. */
export function isProviderConnectionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  // Auth failures are HTTP responses — never classify them as connection.
  if (isProviderAuthError(err)) return false;

  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current !== "object") break;
    const e = current as {
      name?: unknown;
      status?: number;
      code?: unknown;
      type?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    // A real HTTP status means we reached something — not a connect failure.
    if (typeof e.status === "number" && e.status > 0) return false;

    const name = errorFieldLower(e.name);
    const code = errorCodeLower(e);
    const msg = errorFieldLower(e.message);
    if (
      name.includes("apiconnectionerror") ||
      name.includes("connectionerror") ||
      CONNECTION_CODE_RE.test(code) ||
      msg.includes("connection error") ||
      msg.includes("fetch failed") ||
      msg.includes("socket hang up") ||
      msg.includes("network is unreachable") ||
      msg.includes("ssl_error_syscall") ||
      msg.includes("client network socket disconnected")
    ) {
      return true;
    }
    current = e.cause;
  }
  return false;
}

/** True when the local server rejected auth (wrong/missing bearer token). */
export function isProviderAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: unknown; type?: unknown; message?: unknown };
  const code = errorCodeLower(e);
  const msg = errorFieldLower(e.message);
  if (code.includes("invalid_api_key") || code.includes("authentication_error") || code.includes("invalid_auth")) {
    return true;
  }
  if (
    msg.includes("incorrect api key") ||
    msg.includes("invalid api key") ||
    msg.includes("authentication") ||
    msg.includes("status code (no body)") ||
    msg.includes("401 status code") ||
    msg.includes("403 status code")
  ) {
    return true;
  }
  // 401 = standard unauthorized. 403 = some reverse proxies / edges reject a
  // bad bearer the same way (production probe against anima-chat-llm.fly.dev).
  return e.status === 401 || e.status === 403;
}

/** True when a provider reported quota / rate / billing exhaustion. */
export function isProviderQuotaError(err: unknown): boolean {
  if (isWorkersAiFreeQuotaError(err)) return true;
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: unknown; type?: unknown; message?: unknown };
  // 402 = OpenRouter "Insufficient credits" / payment required.
  if (e.status === 402 || e.status === 429) return true;
  const code = errorCodeLower(e);
  const msg = errorFieldLower(e.message);
  return (
    code.includes("rate_limit") ||
    code.includes("insufficient_quota") ||
    code.includes("payment_required") ||
    msg.includes("rate limit") ||
    msg.includes("quota") ||
    msg.includes("credits") ||
    msg.includes("payment required")
  );
}

/** True when OpenRouter specifically says the account needs credits/payment. */
function isOpenRouterCreditFallbackError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; code?: unknown; type?: unknown; message?: unknown };
  const code = errorCodeLower(e);
  const msg = errorFieldLower(e.message);
  return (
    e.status === 402 ||
    code.includes("payment_required") ||
    msg.includes("insufficient credits") ||
    msg.includes("never purchased credits") ||
    msg.includes("add credits") ||
    msg.includes("payment required")
  );
}

/**
 * OpenRouter's account-wide cap on `:free` models (50/day without a $10
 * lifetime purchase, 1000/day after). Retrying another free model cannot
 * bypass this — it is the same quota.
 */
export function isOpenRouterFreeDailyLimitError(err: unknown): boolean {
  const hay = summarizeError(err).toLowerCase();
  return (
    hay.includes("free-models-per-day") ||
    hay.includes("free model requests per day")
  );
}

/** True when OpenRouter's free tier is throttling requests per minute. */
export function isOpenRouterFreeMinuteLimitError(err: unknown): boolean {
  const hay = summarizeError(err).toLowerCase();
  return (
    hay.includes("free-models-per-min") ||
    hay.includes("free model requests per minute")
  );
}

function httpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

/**
 * Transient OpenRouter gateway / transport failures that are worth retrying
 * on the same model before hopping to another :free candidate.
 */
export function isOpenRouterTransientGatewayError(err: unknown): boolean {
  if (isProviderConnectionError(err)) return true;
  const status = httpStatus(err);
  return status === 502 || status === 503 || status === 504;
}

/** True when chat is already routed to a :free OpenRouter model. */
export function isOpenRouterAlreadyFreeTier(model?: string): boolean {
  if (preferOpenRouterFreeTier() || openRouterCreditFallback) return true;
  if (model && isOpenRouterFreeModel(model)) return true;
  return isOpenRouterFreeModel(resolveOpenRouterModel("standard").model);
}

/**
 * Full error text (no 120-char summarizeError slice) so late phrases like
 * "ZDR violation" still match the production OpenRouter toast.
 */
function errorTextHaystack(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current !== "object") {
      parts.push(String(current));
      break;
    }
    const e = current as { message?: unknown; code?: unknown; type?: unknown; cause?: unknown };
    if (e.message != null) parts.push(String(e.message));
    if (e.code != null) parts.push(String(e.code));
    if (e.type != null) parts.push(String(e.type));
    current = e.cause;
  }
  return parts.join(" ").toLowerCase();
}

/**
 * OpenRouter account privacy / guardrail exclusion. Hopping other :free
 * slugs cannot fix this; MiniMax Global is not bound by it.
 * Detects the production toast: "ZDR violation", "guardrail restrictions",
 * "0 endpoints out of", "data policy".
 */
export function isOpenRouterZdrOrDataPolicyError(err: unknown): boolean {
  const hay = errorTextHaystack(err);
  return (
    hay.includes("zdr") ||
    hay.includes("zero data retention") ||
    hay.includes("data policy") ||
    hay.includes("data-policy") ||
    hay.includes("guardrail restrictions") ||
    hay.includes("guardrail restriction") ||
    hay.includes("0 endpoints out of") ||
    hay.includes("free model publication")
  );
}

/**
 * Account / privacy constraints that apply to every :free slug — hopping
 * cannot fix them (ZDR, data-policy mismatches, daily/minute free caps).
 */
export function isOpenRouterAccountPolicyError(err: unknown): boolean {
  return (
    isOpenRouterZdrOrDataPolicyError(err) ||
    isOpenRouterFreeDailyLimitError(err) ||
    isOpenRouterFreeMinuteLimitError(err)
  );
}

/**
 * OpenRouter's opaque wrapper ("400 Provider returned error") — never show
 * this raw string in the chat UI after hops are exhausted.
 */
export function isOpenRouterGenericProviderError(err: unknown): boolean {
  return summarizeError(err).toLowerCase().includes("provider returned error");
}

/**
 * Model-specific client / provider rejection (HTTP 400/404/422 or the
 * generic "Provider returned error" wrapper). Another live :free slug
 * may still complete. Account/policy errors are excluded.
 */
export function isOpenRouterModelSpecificClientError(err: unknown): boolean {
  if (isOpenRouterAccountPolicyError(err)) return false;
  const status = httpStatus(err);
  if (status === 400 || status === 404 || status === 422) return true;
  const hay = summarizeError(err).toLowerCase();
  if (!hay.includes("provider returned error")) return false;
  return status === 400 || status === 401 || status === 403 || status === undefined;
}

/**
 * Provider 400/429/5xx on a :free slug that is NOT an account-wide policy
 * or daily/minute cap. Another free model may still succeed.
 */
export function shouldTryNextOpenRouterFreeModel(err: unknown, candidateModel: string): boolean {
  if (isOpenRouterAccountPolicyError(err)) {
    return false;
  }
  if (!isOpenRouterFreeModel(candidateModel)) {
    return isProviderQuotaError(err);
  }
  if (isProviderQuotaError(err)) return true;
  if (isOpenRouterModelSpecificClientError(err)) return true;
  return isOpenRouterTransientGatewayError(err) || isOpenRouterProviderServerError(err);
}

function isOpenRouterProviderServerError(err: unknown): boolean {
  const status = httpStatus(err);
  return status === 500 || status === 502 || status === 503 || status === 504;
}

/** True when the local server said the requested model isn't loaded / known. */
function isLocalModelUnavailable(err: unknown): boolean {
  return isModelUnavailableError(err);
}

/**
 * Model tags to try before asking the endpoint what it serves: a stand-in
 * learned on an earlier turn first (the endpoint already told us the
 * configured tag isn't there — re-asking just burns a round trip on every
 * message), then the configured tag, then the other tiers.
 */
function configuredCandidates(preferred: ResolvedModel): ResolvedModel[] {
  const seen = new Set<string>();
  const out: ResolvedModel[] = [];
  const push = (model: string | null | undefined) => {
    const id = (model || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ ...preferred, model: id });
  };
  push(getRememberedModel(preferred.model));
  push(preferred.model);
  push(resolveLocalModel("standard").model);
  push(resolveLocalModel("light").model);
  return out;
}

/**
 * Run a chat call against the first model tag the endpoint will accept.
 *
 * The single-model Ollama lineup collapses all three tiers onto one tag, so
 * the tier chain alone rescues nothing: if `anima-chat` isn't on the host,
 * every candidate is `anima-chat` and every turn 404s identically. When the
 * configured tags are exhausted this asks `/v1/models` and uses whatever the
 * host really serves, so a mis-tagged or freshly-provisioned box still holds
 * a conversation instead of failing every message.
 */
async function withModelFallback<T>(
  client: OpenAI,
  preferred: ResolvedModel,
  run: (resolved: ResolvedModel) => Promise<T>,
): Promise<{ value: T; resolved: ResolvedModel }> {
  const attempted = new Set<string>();
  let lastErr: unknown;

  const attempt = async (
    candidate: ResolvedModel,
  ): Promise<{ value: T; resolved: ResolvedModel } | null> => {
    if (attempted.has(candidate.model)) return null;
    attempted.add(candidate.model);
    try {
      const value = await run(candidate);
      if (candidate.model !== preferred.model) {
        rememberModelSubstitution(preferred.model, candidate.model);
      }
      return { value, resolved: candidate };
    } catch (err) {
      lastErr = err;
      // Anything other than "unknown model" (quota, auth, network, bad
      // request) is not fixed by trying a different tag — surface it as is.
      if (!isLocalModelUnavailable(err)) throw err;
      return null;
    }
  };

  for (const candidate of configuredCandidates(preferred)) {
    const hit = await attempt(candidate);
    if (hit) return hit;
  }

  // Every configured tag came back "unknown model" — including any stand-in
  // we had remembered, so drop that and re-read the host's real lineup.
  forgetModelSubstitution(preferred.model);
  const catalog = await listLocalModels(client, { force: true });
  const discovered = chooseLocalModel(preferred.model, catalog.models);
  if (discovered && !attempted.has(discovered)) {
    const hit = await attempt({ ...preferred, model: discovered });
    if (hit) {
      console.info(
        `[llm] "${preferred.model}" is not served by this endpoint — using "${discovered}" instead (found via /v1/models). Set ANIMA_OLLAMA_MODEL_STANDARD to silence this.`,
      );
      return hit;
    }
  }

  // Nothing on the host can hold a conversation. Fail with the fix, not just
  // the symptom: name the host, what it does serve, and the command to run.
  const explained = new Error(describeModelMismatch(preferred.model, catalog.models));
  (explained as Error & { cause?: unknown }).cause = lastErr;
  throw explained;
}

function cloudFlagshipMisconfigured(): boolean {
  return summarizeLocalLlmBaseUrl().isCloudFlagship;
}

function noProviderConfiguredError(): Error {
  return new Error(LOCAL_LLM_SETUP_HINT);
}

function requireLocalClient(): OpenAI {
  if (cloudFlagshipMisconfigured()) {
    throw new Error(CLOUD_FLAGSHIP_SETUP_HINT);
  }
  const client = getLocalLlmClient();
  if (client) return client;
  throw new Error(LOCAL_LLM_SETUP_HINT);
}

function configuredLocalModelLabel(): string {
  const backend = (process.env.ANIMA_LOCAL_LLM_BACKEND || "").trim().toLowerCase();
  if (backend === "vllm") {
    return (
      process.env.ANIMA_VLLM_MODEL_STANDARD?.trim() ||
      process.env.ANIMA_VLLM_MODEL?.trim() ||
      resolveLocalModel("standard").model
    );
  }
  return (
    process.env.ANIMA_OLLAMA_MODEL_STANDARD?.trim() ||
    process.env.ANIMA_VLLM_MODEL?.trim() ||
    resolveLocalModel("standard").model
  );
}

function localHostDownSuffix(include: boolean): string {
  if (!include) return "";
  const host = summarizeLocalLlmBaseUrl().host ?? "the self-hosted Anima LLM";
  return ` The primary LLM host (${host}) is also unreachable — check that the host is running and reachable from the Cloudflare Worker.`;
}

/** Operator hint when OpenRouter ran because the custom LLM was never wired. */
function customLlmSkippedSuffix(): string {
  if (localUsable()) return "";
  return (
    " The self-hosted custom Anima LLM is not configured on this deployment " +
    "(ANIMA_LOCAL_LLM_BASE_URL is unset), so chat used OpenRouter instead of your custom LLM. " +
    "Set ANIMA_LOCAL_LLM_BASE_URL=https://<your-ollama-or-vllm-host>/v1 and redeploy."
  );
}

function attemptedOpenRouterModel(err: unknown, opts: { attemptedModel?: string } = {}): string | undefined {
  if (opts.attemptedModel) return opts.attemptedModel;
  if (err && typeof err === "object" && "openRouterModel" in err) {
    const model = (err as { openRouterModel?: unknown }).openRouterModel;
    if (typeof model === "string" && model.trim()) return model;
  }
  return undefined;
}

function openRouterErrorDetail(err: unknown): string {
  if (isOpenRouterGenericProviderError(err)) return "";
  const summary = summarizeError(err).trim();
  return summary ? `${summary}. ` : "";
}

function openRouterFailureMessage(
  prefix: string,
  err: unknown,
  hint: string,
  opts: { localConnectionFailed?: boolean } = {},
): Error {
  const detail = openRouterErrorDetail(err);
  const head = detail ? `${prefix}: ${detail}${hint}` : `${prefix}. ${hint}`;
  return new Error(
    head +
      localHostDownSuffix(Boolean(opts.localConnectionFailed)) +
      customLlmSkippedSuffix(),
  );
}

function enrichError(
  err: unknown,
  provider: LlmProviderId = "local",
  opts: {
    localConnectionFailed?: boolean;
    attemptedModel?: string;
    openRouterHopsExhausted?: boolean;
    openRouterZdrBlocked?: boolean;
  } = {},
): Error {
  if (provider === "local" && cloudFlagshipMisconfigured()) {
    return new Error(CLOUD_FLAGSHIP_SETUP_HINT);
  }
  if (isWorkerSubrequestLimitError(err)) {
    return new Error(LOCAL_LLM_SUBREQUEST_HINT);
  }
  // ZDR / data-policy / guardrail exclusion: never surface OpenRouter's
  // multi-line "0 endpoints out of…" dump. MiniMax is not bound by this.
  if (
    opts.openRouterZdrBlocked ||
    (provider === "openrouter" && isOpenRouterZdrOrDataPolicyError(err))
  ) {
    return new Error(
      OPENROUTER_ZDR_PRIVACY_HINT +
        localHostDownSuffix(Boolean(opts.localConnectionFailed)) +
        customLlmSkippedSuffix(),
    );
  }
  // Remap the opaque wrapper before auth/quota so "401 Provider returned
  // error" is never mistaken for a bad OpenRouter key in the chat toast.
  if (
    provider === "openrouter" &&
    isOpenRouterGenericProviderError(err) &&
    !isOpenRouterAccountPolicyError(err)
  ) {
    return openRouterFailureMessage(
      "OpenRouter free-tier provider error",
      err,
      OPENROUTER_FREE_PROVIDER_HINT,
      opts,
    );
  }
  if (isProviderAuthError(err)) {
    if (provider === "openrouter") {
      return new Error(
        `OpenRouter authentication failed: ${summarizeError(err)}. Check OPENROUTER_API_KEY on the Cloudflare Worker Secrets Store (https://openrouter.ai/keys), then redeploy.`,
      );
    }
    if (provider === "minimax") {
      return new Error(
        `MiniMax authentication failed. Check MINIMAX_API_KEY / ANIMA_MINIMAX_API_KEY, then redeploy.`,
      );
    }
    if (provider === "deepshi") {
      return new Error(
        `Deepshi authentication failed. Check DEEPSHI_API_KEY / ANIMA_DEEPSHI_API_KEY, then redeploy.`,
      );
    }
    return new Error(
      `Anima LLM authentication failed: ${summarizeError(err)}. ${LOCAL_LLM_AUTH_FIX_HINT}`,
    );
  }
  if (isProviderQuotaError(err)) {
    if (provider === "openrouter") {
      const alreadyFree = isOpenRouterAlreadyFreeTier(attemptedOpenRouterModel(err, opts));
      const hint = isOpenRouterFreeDailyLimitError(err)
        ? OPENROUTER_FREE_DAILY_HINT
        : isOpenRouterFreeMinuteLimitError(err)
          ? OPENROUTER_FREE_MINUTE_HINT
          : alreadyFree
            ? OPENROUTER_FREE_PROVIDER_HINT
            : hasOpenRouterKey()
              ? OPENROUTER_CREDITS_HINT
              : OPENROUTER_SETUP_HINT;
      const prefix = alreadyFree && !isOpenRouterFreeDailyLimitError(err)
        ? "OpenRouter free-tier provider error"
        : "OpenRouter credits/rate limit exhausted";
      return openRouterFailureMessage(prefix, err, hint, opts);
    }
  }
  if (provider === "openrouter" && isOpenRouterProviderServerError(err)) {
    const hint = isOpenRouterAlreadyFreeTier(attemptedOpenRouterModel(err, opts))
      ? OPENROUTER_FREE_PROVIDER_HINT
      : "Retry shortly. If this persists, try another OpenRouter model or add credits at https://openrouter.ai/settings/credits.";
    return openRouterFailureMessage("OpenRouter provider failed", err, hint, opts);
  }
  if (isProviderConnectionError(err)) {
    if (provider === "openrouter") {
      const hint = isOpenRouterAlreadyFreeTier(attemptedOpenRouterModel(err, opts))
        ? OPENROUTER_FREE_PROVIDER_HINT
        : "Check network egress to openrouter.ai, then retry.";
      return openRouterFailureMessage("OpenRouter connection failed", err, hint, opts);
    }
    const model = configuredLocalModelLabel();
    const host = summarizeLocalLlmBaseUrl().host ?? "?";
    const detail = summarizeError(err);
    return new Error(
      `Anima LLM connection failed for host=${host} model=${model}: ${detail}. ` +
        localLlmConnectionHint(host === "?" ? null : host),
    );
  }
  if (provider === "local" && isLocalModelUnavailable(err)) {
    const model = configuredLocalModelLabel();
    const host = summarizeLocalLlmBaseUrl().host ?? "?";
    return new Error(
      `Anima LLM model "${model}" is not available on host=${host}: ${summarizeError(err)}. ` +
        `Create the model on that host (e.g. \`ollama create anima-chat\`) or set ANIMA_OLLAMA_MODEL_STANDARD to a model id the server actually serves. See docs/llm-deploy.md.`,
    );
  }
  if (
    provider === "openrouter" &&
    isOpenRouterModelSpecificClientError(err) &&
    !isOpenRouterAccountPolicyError(err)
  ) {
    return openRouterFailureMessage(
      "OpenRouter free-tier provider error",
      err,
      OPENROUTER_FREE_PROVIDER_HINT,
      opts,
    );
  }
  if (provider === "minimax") {
    if (opts.openRouterHopsExhausted) {
      return new Error(MINIMAX_DIRECT_FAIL_HINT);
    }
    return new Error(
      `MiniMax chat failed. Check MINIMAX_API_KEY / ANIMA_MINIMAX_API_KEY and ANIMA_MINIMAX_MODEL, then retry.`,
    );
  }
  if (provider === "deepshi") {
    return new Error(
      `Deepshi chat failed. Check DEEPSHI_API_KEY / ANIMA_DEEPSHI_API_KEY and ANIMA_DEEPSHI_MODEL, then retry.`,
    );
  }
  if (provider === "workersai") {
    if (err instanceof WorkersAiRequestError) return err;
    return new Error(formatWorkersAiError(err));
  }
  if (provider === "local" && isLlmAbortOrTimeoutError(err)) {
    return new Error(LOCAL_LLM_TIMEOUT_HINT);
  }
  if (provider === "openrouter" && isLlmAbortOrTimeoutError(err)) {
    return new Error(OPENROUTER_FREE_PROVIDER_HINT);
  }
  const base = err instanceof Error ? err : new Error(String(err));
  return remapGenericProviderError(base);
}

/** Last-line remap so the raw OpenRouter wrapper cannot leave this module. */
export function remapGenericProviderError(err: Error): Error {
  if (isOpenRouterZdrOrDataPolicyError(err)) {
    return new Error(OPENROUTER_ZDR_PRIVACY_HINT);
  }
  if (!isOpenRouterGenericProviderError(err)) return err;
  return new Error(OPENROUTER_FREE_PROVIDER_HINT);
}

/** Secret-free routing diagnostic for operators and the chat UI. */
export function getLlmRoutingStatus(tier: ModelTier = "standard"): LlmRoutingStatus {
  const localSummary = summarizeLocalLlmBaseUrl();
  const backend = (process.env.ANIMA_LOCAL_LLM_BACKEND || "").trim().toLowerCase() || "ollama";
  const localModel =
    backend === "vllm"
      ? process.env.ANIMA_VLLM_MODEL_STANDARD?.trim() ||
        process.env.ANIMA_VLLM_MODEL?.trim() ||
        resolveLocalModel(tier).model
      : process.env.ANIMA_OLLAMA_MODEL_STANDARD?.trim() ||
        resolveLocalModel(tier).model;
  const openRouterModel = resolveOpenRouterModel(tier);
  const minimaxModel = resolveMinimaxModel(tier);
  const deepshiModel = resolveDeepshiModel(tier);
  const chain = getProviderChain();
  const isFreeTier = preferOpenRouterFreeTier() || openRouterModel.model.endsWith(":free");

  // Emit a one-time init line so Vercel logs show host/model without secrets.
  logLocalLlmClientInitOnce();

  const customOnly = preferCustomLlmOnly();
  const openRouterFallback = allowOpenRouterFallback();
  const noLoopback = isLoopbackUnreachableRuntime();
  const noteParts: string[] = [];
  if (localSummary.isLoopbackMisconfigured && !chain.includes("workersai")) {
    noteParts.push(
      "ANIMA_LOCAL_LLM_BASE_URL points at localhost/loopback, which this serverless runtime cannot reach " +
        "(Cloudflare Workers reject isolate fetch to localhost with error 1003). " +
        "This serverless runtime cannot reach localhost. " +
        "Set ANIMA_LOCAL_LLM_BASE_URL to a public HTTPS OpenAI-compatible URL (…/v1) for anima-chat.",
    );
  }
  if (chain.length === 0) {
    if (localSummary.isCloudFlagship) {
      noteParts.push(CLOUD_FLAGSHIP_SETUP_HINT);
    } else if (!localSummary.isLoopbackMisconfigured) {
      noteParts.push(
        noLoopback
          ? "ANIMA_LLM_PROVIDER=custom but ANIMA_LOCAL_LLM_BASE_URL is unset or unusable. " +
            "This serverless runtime cannot invent or reach localhost. " +
            "Set ANIMA_LOCAL_LLM_BASE_URL to a public HTTPS OpenAI-compatible URL (…/v1) and redeploy. " +
            "OpenRouter will not be used. See scripts/llm/public-v1/README.md."
          : LOCAL_LLM_SETUP_HINT,
      );
    }
    if (isCloudRunRuntime() && !hasWorkersAiBinding()) {
      noteParts.push(
        "Cloud Run staging has no Workers AI binding (AI Gateway deepseek-gateway) and no Hyperdrive. " +
          "Chat stays fail-closed rather than switching to OpenRouter, Claude, or MiniMax. " +
          "Production chat remains the Cloudflare Worker.",
      );
    }
  } else {
    if (chain.includes("workersai")) {
      noteParts.push(
        `Cloudflare Workers AI model=${workersAiChatModel()} via AI Gateway ${WORKERS_AI_GATEWAY_ID} ` +
          (isCloudflareChatBrain()
            ? "(ANIMA_CHAT_BRAIN=cloudflare — no self-hosted model host)."
            : "(used because no usable ANIMA_LOCAL_LLM_BASE_URL is set)."),
      );
      noteParts.push(
        `Free Workers AI is ${WORKERS_AI_FREE_PLAN_NEURONS_PER_DAY} neurons/day (error ${WORKERS_AI_FREE_QUOTA_CODE} when exhausted). ` +
          "Enable Workers Paid for steady chat volume.",
      );
      if (openRouterFallback && !chain.includes("openrouter")) {
        noteParts.push(
          "ANIMA_OPENROUTER_FALLBACK is on but OPENROUTER_API_KEY is missing — cannot hop after Workers AI.",
        );
      }
    }
    if (chain.includes("local")) {
      noteParts.push(
        `Self-hosted Anima LLM at host=${localSummary.host ?? "?"} model=${localModel}.`,
      );
      if (localSummary.isLocalhost && noLoopback) {
        noteParts.push(
          "WARNING: local endpoint is localhost on a serverless runtime — it cannot be reached. Use a public HTTPS URL.",
        );
      } else if (!localSummary.isHttps && noLoopback) {
        noteParts.push("WARNING: local endpoint is not HTTPS — Worker/Vercel egress often requires https://…/v1.");
      } else if (!localSummary.hasV1Path) {
        noteParts.push("WARNING: base URL should end with /v1 for OpenAI-compatible chat/completions.");
      }
      if (hasOpenRouterKey() && !chain.includes("openrouter")) {
        noteParts.push(
          openRouterFallback
            ? "ANIMA_OPENROUTER_FALLBACK is on but unused — customOnly keeps chat on the self-hosted Anima LLM (no OpenRouter hop after a usable local host)."
            : "OpenRouter key is present but unused — chat is local-only (ANIMA_LLM_PROVIDER=custom).",
        );
      }
    }
    if (chain.includes("minimax")) {
      const openrouterBeforeMinimax =
        chain.includes("openrouter") &&
        chain.indexOf("openrouter") < chain.indexOf("minimax");
      const minimaxRole =
        chain[0] === "minimax"
          ? "primary cloud provider"
          : openrouterBeforeMinimax
            ? "fallback after OpenRouter free-tier hops"
            : "fallback after local connection failure";
      noteParts.push(`MiniMax model=${minimaxModel.model} (${minimaxRole}).`);
    }
    if (chain.includes("deepshi")) {
      const deepshiRole =
        chain[0] === "deepshi"
          ? "primary cloud provider"
          : "fallback after local / MiniMax";
      noteParts.push(`Deepshi model=${deepshiModel.model} (${deepshiRole}).`);
    }
    if (chain.includes("openrouter")) {
      const openRouterRole =
        chain[0] === "workersai"
          ? " (temporary fallback after Workers AI, including neuron quota 4006)."
          : chain[0] === "local"
            ? " (fallback after local connection failure)."
            : chain[0] === "minimax"
              ? " (fallback after MiniMax)."
              : " (primary — custom LLM not configured: ANIMA_LOCAL_LLM_BASE_URL is unset or unusable).";
      noteParts.push(
        `OpenRouter ${isFreeTier ? "free-tier" : "uncensored"} model=${openRouterModel.model}` +
          openRouterRole +
          (openRouterCreditFallback ? " Paid model needed credits; using free-tier." : ""),
      );
    }
  }

  const preferred = chain[0] ?? null;
  return {
    status: chain.length > 0 ? "ok" : "error",
    preferred,
    brand: preferred ? brandFor(preferred) : "anima",
    localEndpoint: {
      configured: localSummary.configured,
      host: localSummary.host,
      hasV1Path: localSummary.hasV1Path,
      isHttps: localSummary.isHttps,
      isLocalhost: localSummary.isLocalhost,
      isCloudFlagship: localSummary.isCloudFlagship,
      isLoopbackMisconfigured: localSummary.isLoopbackMisconfigured,
      backend,
      model: localModel,
      nativeChat: isOllamaNativeChatEnabled(),
    },
    openrouter: {
      configured: hasOpenRouterKey(),
      model: openRouterModel.model,
      isFreeTier,
      env: getOpenRouterApiKeySource(),
      creditFallback: openRouterCreditFallback,
    },
    minimax: {
      configured: hasMinimaxKey(),
      model: minimaxModel.model,
      env: getMinimaxApiKeySource(),
    },
    deepshi: {
      configured: hasDeepshiKey(),
      model: deepshiModel.model,
      env: getDeepshiApiKeySource(),
    },
    workersai: {
      configured: hasWorkersAiBinding(),
      model: workersAiChatModel(),
      gateway: WORKERS_AI_GATEWAY_ID,
      quotaCode: WORKERS_AI_FREE_QUOTA_CODE,
      freePlanNeuronsPerDay: WORKERS_AI_FREE_PLAN_NEURONS_PER_DAY,
      quotaHint: WORKERS_AI_FREE_QUOTA_HINT,
    },
    chain,
    brain: isCloudflareChatBrain() ? "cloudflare" : "self-hosted",
    backgroundChain: localOnlyProviderChain(),
    customOnly,
    openRouterFallback,
    note: noteParts.join(" "),
  };
}

async function probeOneProvider(
  provider: LlmProviderId,
  tier: ModelTier,
): Promise<LlmProviderProbeResult> {
  if (provider === "cloud") {
    const started = Date.now();
    try {
      const done = await completeWithCloudClient({
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        maxTokens: 16,
        temperature: 0,
      });
      return {
        provider: "cloud",
        configured: true,
        ok: true,
        model: done.model,
        configuredModel: done.model,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;
      const auth = status === 401 || status === 403;
      const quota = !auth && (status === 402 || status === 429);
      return {
        provider: "cloud",
        configured: true,
        ok: false,
        status: Number.isFinite(status) ? status : undefined,
        errorKind: auth ? "auth" : quota ? "quota" : "other",
        message: summarizeError(err),
        latencyMs: Date.now() - started,
      };
    }
  }
  if (provider === "minimax") {
    if (!hasMinimaxKey()) {
      return { provider: "minimax", configured: false, ok: false };
    }
    const resolved = resolveMinimaxModel(tier);
    const started = Date.now();
    try {
      const client = getMinimaxClient();
      if (!client) return { provider: "minimax", configured: false, ok: false };
      await client.chat.completions.create({
        model: resolved.model,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        temperature: 0,
      });
      return {
        provider: "minimax",
        configured: true,
        ok: true,
        model: resolved.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;
      const auth = isProviderAuthError(err);
      const connection = !auth && isProviderConnectionError(err);
      const quota = !auth && !connection && isProviderQuotaError(err);
      return {
        provider: "minimax",
        configured: true,
        ok: false,
        status: Number.isFinite(status) ? status : undefined,
        errorKind: auth ? "auth" : connection ? "connection" : quota ? "quota" : "other",
        message: summarizeError(err),
        model: resolved.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    }
  }

  if (provider === "deepshi") {
    if (!hasDeepshiKey()) {
      return { provider: "deepshi", configured: false, ok: false };
    }
    const resolved = resolveDeepshiModel(tier);
    const started = Date.now();
    try {
      const client = getDeepshiClient();
      if (!client) return { provider: "deepshi", configured: false, ok: false };
      await client.chat.completions.create({
        model: resolved.model,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        temperature: 0,
      });
      return {
        provider: "deepshi",
        configured: true,
        ok: true,
        model: resolved.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;
      const auth = isProviderAuthError(err);
      const connection = !auth && isProviderConnectionError(err);
      const quota = !auth && !connection && isProviderQuotaError(err);
      return {
        provider: "deepshi",
        configured: true,
        ok: false,
        status: Number.isFinite(status) ? status : undefined,
        errorKind: auth ? "auth" : connection ? "connection" : quota ? "quota" : "other",
        message: summarizeError(err),
        model: resolved.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    }
  }

  if (provider === "workersai") {
    if (!hasWorkersAiBinding()) {
      return { provider: "workersai", configured: false, ok: false };
    }
    const started = Date.now();
    try {
      await completeWorkersAi({
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        maxTokens: 16,
        temperature: 0,
      });
      return {
        provider: "workersai",
        configured: true,
        ok: true,
        model: workersAiChatModel(),
        configuredModel: workersAiChatModel(),
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const status =
        err && typeof err === "object" && "status" in err
          ? Number((err as { status?: unknown }).status)
          : undefined;
      const auth = isProviderAuthError(err);
      const connection = !auth && isProviderConnectionError(err);
      const quota = !auth && !connection && isProviderQuotaError(err);
      return {
        provider: "workersai",
        configured: true,
        ok: false,
        status: Number.isFinite(status) ? status : undefined,
        errorKind: auth ? "auth" : connection ? "connection" : quota ? "quota" : "other",
        message: formatWorkersAiError(err),
        model: workersAiChatModel(),
        configuredModel: workersAiChatModel(),
        latencyMs: Date.now() - started,
      };
    }
  }

  if (provider === "openrouter") {
    if (!hasOpenRouterKey()) {
      return { provider: "openrouter", configured: false, ok: false };
    }
    const resolved = resolveOpenRouterModel(tier);
    const started = Date.now();
    try {
      const client = getOpenRouterClient();
      if (!client) {
        return { provider: "openrouter", configured: false, ok: false };
      }
      const { resolved: used } = await withOpenRouterCreditFallback(resolved, (m, remaining) =>
        client.chat.completions.create(
          {
            model: m.model,
            max_tokens: 16,
            messages: [{ role: "user", content: "Reply with the single word: ok" }],
            temperature: 0,
          },
          { maxRetries: openRouterCascadeMaxRetries(remaining) },
        ),
      );
      return {
        provider: "openrouter",
        configured: true,
        ok: true,
        model: used.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const status =
        err && typeof err === "object" && "status" in err
          ? Number((err as { status?: unknown }).status)
          : undefined;
      const auth = isProviderAuthError(err);
      const connection = !auth && isProviderConnectionError(err);
      const quota = !auth && !connection && isProviderQuotaError(err);
      const enriched = enrichError(err, "openrouter");
      return {
        provider: "openrouter",
        configured: true,
        ok: false,
        status: Number.isFinite(status) ? status : undefined,
        errorKind: auth ? "auth" : connection ? "connection" : quota ? "quota" : "other",
        message: enriched.message,
        model: resolved.model,
        configuredModel: resolved.model,
        latencyMs: Date.now() - started,
      };
    }
  }

  if (!hasLocalLlm()) {
    return { provider: "local", configured: false, ok: false };
  }

  if (cloudFlagshipMisconfigured()) {
    const resolved = resolveLocalModel(tier);
    return {
      provider: "local",
      configured: true,
      ok: false,
      status: 400,
      errorKind: "other",
      message: CLOUD_FLAGSHIP_SETUP_HINT.slice(0, 160),
      model: resolved.model,
    };
  }

  const resolved = resolveLocalModel(tier);
  if (companionLlmTurnOpen()) {
    return {
      provider: "local",
      configured: true,
      ok: false,
      errorKind: "busy",
      message: "Skipped while a companion reply is in progress.",
      model: resolved.model,
      configuredModel: resolved.model,
    };
  }
  const started = Date.now();
  const probeSignal = localCallSignal();
  try {
    const client = requireLocalClient();
    // Native Ollama keeps one cached prompt. A generate here would replace
    // it, so the probe only checks that the model is listed — unless the
    // proxy rejects both list routes, in which case the tiny generate below
    // is the only signal that the model can answer.
    if (useOllamaNativeChat()) {
      try {
        const { value: presence, resolved: used } = await withModelFallback(
          client,
          resolved,
          async (candidate) => {
            const listed = await probeOllamaModelListed({
              model: candidate.model,
              signal: probeSignal,
            });
            if (listed.listBlocked) {
              throw new OllamaChatError(
                listed.message || "Ollama model list endpoints are not available.",
                { code: "probe_paths_blocked", status: 501 },
              );
            }
            if (!listed.ok) {
              throw new OllamaChatError(
                listed.message || `Model ${candidate.model} is not listed by Ollama.`,
                { status: 404, code: "model_not_found" },
              );
            }
            return listed;
          },
        );
        return {
          provider: "local",
          configured: true,
          ok: true,
          model: used.model,
          configuredModel: resolved.model,
          availableModels: presence.models,
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err
            ? String((err as { code?: unknown }).code || "")
            : "";
        if (code !== "probe_paths_blocked") throw err;
      }
    }
    const { resolved: used } = await withModelFallback(
      client,
      { ...resolved, maxTokens: Math.min(resolved.maxTokens, 16) },
      async (m) => {
        await client.chat.completions.create(
          {
            model: m.model,
            max_tokens: m.maxTokens,
            messages: [{ role: "user", content: "Reply with the single word: ok" }],
            temperature: 0,
            ...localChatKeepAliveFields(),
          },
          localRequestOptions(probeSignal),
        );
      },
    );
    const catalog = await listLocalModels(client);
    return {
      provider: "local",
      configured: true,
      ok: true,
      model: used.model,
      configuredModel: resolved.model,
      availableModels: catalog.models,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;
    const auth = isProviderAuthError(err);
    const subrequest = !auth && isWorkerSubrequestLimitError(err);
    const connection = !auth && !subrequest && isProviderConnectionError(err);
    // A down / budget-exhausted host will not answer /v1/models — skip that
    // extra hop so a failed probe cannot burn the Worker subrequest budget.
    const probeClient =
      !auth && !subrequest && !connection ? getLocalLlmClient() : null;
    const catalog = probeClient ? await listLocalModels(probeClient) : null;
    const errorKind = auth
      ? "auth"
      : subrequest
        ? "busy"
        : connection
          ? "connection"
          : "other";
    const enriched = enrichError(err, "local");
    const host = summarizeLocalLlmBaseUrl().host;
    return {
      provider: "local",
      configured: true,
      ok: false,
      status: Number.isFinite(status) ? status : undefined,
      errorKind,
      message: enriched.message,
      ...(auth
        ? { hint: LOCAL_LLM_AUTH_FIX_HINT }
        : subrequest
          ? { hint: LOCAL_LLM_SUBREQUEST_HINT }
          : connection
            ? { hint: localLlmConnectionHint(host) }
            : {}),
      model: resolved.model,
      configuredModel: resolved.model,
      availableModels: catalog?.models ?? [],
      latencyMs: Date.now() - started,
    };
  }
}

/** Live-probe configured chat providers with a tiny completion. Secret-free. */
export async function probeLlmProviders(tier: ModelTier = "standard"): Promise<LlmProviderProbeResult[]> {
  const chain = getProviderChain();
  if (chain.length === 0) {
    return [
      {
        provider: "local",
        configured: hasLocalLlm(),
        ok: false,
        message: LOCAL_LLM_SETUP_HINT,
      },
    ];
  }
  const out: LlmProviderProbeResult[] = [];
  for (const provider of chain) {
    out.push(await probeOneProvider(provider, tier));
  }
  return out;
}

function openRouterModelCandidates(preferred: ResolvedModel): ResolvedModel[] {
  const out: ResolvedModel[] = [preferred];
  for (const model of OPENROUTER_FREE_MODEL_CANDIDATES) {
    if (!out.some((m) => m.model === model)) {
      out.push({ ...preferred, model });
    }
  }
  return out;
}

/**
 * Try the preferred OpenRouter model, then other :free candidates when the
 * account has no credits (HTTP 402) or a free provider returns 400/429/5xx
 * that is not ZDR / data-policy / the account-wide daily/minute cap.
 * Intermediate hops pass remainingCandidates > 0 so the SDK skips retries
 * (`openRouterCascadeMaxRetries`); the last candidate keeps maxRetries.
 */
async function withOpenRouterCreditFallback<T>(
  preferred: ResolvedModel,
  run: (resolved: ResolvedModel, remainingCandidates: number) => Promise<T>,
): Promise<{ value: T; resolved: ResolvedModel }> {
  let lastErr: unknown;
  const candidates = openRouterModelCandidates(preferred);
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const remainingCandidates = candidates.length - i - 1;
    try {
      const value = await run(candidate, remainingCandidates);
      return { value, resolved: candidate };
    } catch (err) {
      lastErr = err;
      if (err && typeof err === "object") {
        (err as { openRouterModel?: string }).openRouterModel = candidate.model;
      }
      const next = candidates[i + 1];
      if (next && shouldTryNextOpenRouterFreeModel(err, candidate.model)) {
        const creditFallback =
          isOpenRouterCreditFallbackError(err) && !isOpenRouterFreeModel(candidate.model);
        if (creditFallback) {
          openRouterCreditFallback = true;
        }
        console.warn(
          `[llm] OpenRouter ${candidate.model} ${
            creditFallback
              ? "needs credits"
              : isOpenRouterModelSpecificClientError(err)
                ? "rejected the request"
                : isOpenRouterTransientGatewayError(err)
                  ? "hit a gateway error"
                  : "is quota/rate limited"
          } (${summarizeError(err)}); retrying ${next.model}.`,
        );
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? new Error(
    isOpenRouterAlreadyFreeTier(preferred.model)
      ? OPENROUTER_FREE_PROVIDER_HINT
      : OPENROUTER_CREDITS_HINT,
  );
}

/**
 * Adult OpenRouter cascade: only ANIMA_ADULT_MODEL + ANIMA_ADULT_MODEL_FALLBACKS
 * (default Venice :free). Does not walk the general :free candidate list, so
 * adult turns never land on Gemma, MiniMax, or other non-uncensored slugs,
 * and never silently upgrade to paid Venice.
 */
async function withAdultOpenRouterFallback<T>(
  preferred: ResolvedModel,
  run: (resolved: ResolvedModel, remainingCandidates: number) => Promise<T>,
): Promise<{ value: T; resolved: ResolvedModel }> {
  let lastErr: unknown;
  const candidates = resolveAdultOpenRouterModels(preferred.tier);
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const remainingCandidates = candidates.length - i - 1;
    try {
      const value = await run(candidate, remainingCandidates);
      return { value, resolved: candidate };
    } catch (err) {
      lastErr = err;
      if (err && typeof err === "object") {
        (err as { openRouterModel?: string }).openRouterModel = candidate.model;
      }
      const next = candidates[i + 1];
      if (next && shouldTryNextOpenRouterFreeModel(err, candidate.model)) {
        console.warn(
          `[llm] OpenRouter adult model ${candidate.model} failed (${summarizeError(err)}); retrying ${next.model}.`,
        );
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? adultRouteUnavailableError();
}

/**
 * Pull the first iterator result before treating an OpenRouter stream as
 * open. `chat.completions.create({ stream: true })` can resolve while the
 * first SSE event is still a 429 / provider error — that used to skip the
 * :free cascade and toast "companion service encountered an issue."
 */
async function ensureChatStreamOpens<T>(
  stream: AsyncIterable<T>,
): Promise<AsyncIterable<T>> {
  const iterator = stream[Symbol.asyncIterator]();
  let first: IteratorResult<T>;
  try {
    first = await iterator.next();
  } catch (err) {
    try {
      void iterator.return?.();
    } catch {
      // Ignore cancel failures; the cascade must see the original error.
    }
    throw err;
  }

  async function* replay(): AsyncGenerator<T> {
    try {
      if (!first.done) yield first.value;
      while (true) {
        const next = await iterator.next();
        if (next.done) return;
        yield next.value;
      }
    } finally {
      try {
        void iterator.return?.();
      } catch {
        // Best-effort cancel.
      }
    }
  }

  return replay();
}

/**
 * OpenRouter takes the same knobs (OpenAI fields plus top_k /
 * repetition_penalty as provider passthrough). Only the chat mind sets
 * `sampling`; without it the request is unchanged.
 */
export function openRouterSamplingFields(req: Pick<ChatStreamRequest, "temperature" | "sampling">): Record<string, number> {
  if (!req.sampling) return {};
  return {
    ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
    ...workersAiSamplingOptions(req.sampling),
  };
}

async function runOpenRouterStream(
  req: ChatStreamRequest,
  failedOver: boolean,
): Promise<ChatStreamResult> {
  const client = getOpenRouterClient();
  if (!client) throw req.adultActive ? adultRouteUnavailableError() : new Error(OPENROUTER_SETUP_HINT);
  const preferred = req.adultActive
    ? resolveAdultOpenRouterModel(req.tier)
    : resolveOpenRouterModel(req.tier);
  if (req.adultActive) {
    const { value: stream, resolved } = await withAdultOpenRouterFallback(
      preferred,
      async (m, remaining) => {
        const raw = await client.chat.completions.create(
          {
            model: m.model,
            max_tokens: Math.min(hostedTokens(req, m.model), m.maxTokens),
            messages: req.messages,
            stream: true,
            ...openRouterSamplingFields(req),
          },
          {
            ...(req.signal ? { signal: req.signal } : {}),
            maxRetries: openRouterCascadeMaxRetries(remaining),
          },
        );
        return ensureChatStreamOpens(raw);
      },
    );
    return {
      stream,
      provider: "openrouter",
      brand: "openrouter",
      model: resolved.model,
      tier: resolved.tier,
      failedOver,
    };
  }
  const { value: stream, resolved } = await withOpenRouterCreditFallback(
    preferred,
    async (m, remaining) => {
      const raw = await client.chat.completions.create(
        {
          model: m.model,
          max_tokens: Math.min(hostedTokens(req, m.model), m.maxTokens),
          messages: req.messages,
          stream: true,
          ...openRouterSamplingFields(req),
        },
        {
          ...(req.signal ? { signal: req.signal } : {}),
          maxRetries: openRouterCascadeMaxRetries(remaining),
        },
      );
      return ensureChatStreamOpens(raw);
    },
  );
  return {
    stream,
    provider: "openrouter",
    brand: "openrouter",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
  };
}

async function runMinimaxStream(
  req: ChatStreamRequest,
  failedOver: boolean,
): Promise<ChatStreamResult> {
  const client = getMinimaxClient();
  if (!client) throw new Error("Set MINIMAX_API_KEY for MiniMax chat.");
  const resolved = resolveMinimaxModel(req.tier);
  const stream = await client.chat.completions.create(
    {
      model: resolved.model,
      max_tokens: Math.min(hostedTokens(req, resolved.model), resolved.maxTokens),
      messages: req.messages,
      stream: true,
    },
    ...(req.signal ? [{ signal: req.signal }] : []),
  );
  return {
    stream,
    provider: "minimax",
    brand: "minimax",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
  };
}

async function runDeepshiStream(
  req: ChatStreamRequest,
  failedOver: boolean,
): Promise<ChatStreamResult> {
  const client = getDeepshiClient();
  if (!client) throw new Error("Set DEEPSHI_API_KEY for Deepshi chat.");
  const resolved = resolveDeepshiModel(req.tier);
  const stream = await client.chat.completions.create(
    {
      model: resolved.model,
      max_tokens: Math.min(hostedTokens(req, resolved.model), resolved.maxTokens),
      messages: req.messages,
      stream: true,
    },
    ...(req.signal ? [{ signal: req.signal }] : []),
  );
  return {
    stream,
    provider: "deepshi",
    brand: "deepshi",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
  };
}

async function runOpenRouterCompletion(
  req: ChatCompletionRequest,
  failedOver: boolean,
): Promise<ChatCompletionResult> {
  const client = getOpenRouterClient();
  if (!client) throw req.adultActive ? adultRouteUnavailableError() : new Error(OPENROUTER_SETUP_HINT);
  const preferred = req.adultActive
    ? resolveAdultOpenRouterModel(req.tier)
    : resolveOpenRouterModel(req.tier);
  if (req.adultActive) {
    const { value: completion, resolved } = await withAdultOpenRouterFallback(
      preferred,
      (m, remaining) =>
        client.chat.completions.create(
          {
            model: m.model,
            max_tokens: Math.min(req.maxTokens, m.maxTokens),
            messages: req.messages,
            ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
            ...(req.tools && req.tools.length
              ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" }
              : {}),
          },
          {
            ...(req.signal ? { signal: req.signal } : {}),
            maxRetries: openRouterCascadeMaxRetries(remaining),
          },
        ),
    );
    const content = completion.choices?.[0]?.message?.content ?? "";
    return {
      content: typeof content === "string" ? content : "",
      provider: "openrouter",
      brand: "openrouter",
      model: resolved.model,
      tier: resolved.tier,
      failedOver,
      toolCalls: completion.choices?.[0]?.message?.tool_calls ?? null,
    };
  }
  const { value: completion, resolved } = await withOpenRouterCreditFallback(
    preferred,
    (m, remaining) =>
      client.chat.completions.create(
        {
          model: m.model,
          max_tokens: Math.min(req.maxTokens, m.maxTokens),
          messages: req.messages,
          ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
          ...(req.tools && req.tools.length
            ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" }
            : {}),
        },
        {
          ...(req.signal ? { signal: req.signal } : {}),
          maxRetries: openRouterCascadeMaxRetries(remaining),
        },
      ),
  );
  const content = completion.choices?.[0]?.message?.content ?? "";
  return {
    content: typeof content === "string" ? content : "",
    provider: "openrouter",
    brand: "openrouter",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
    toolCalls: completion.choices?.[0]?.message?.tool_calls ?? null,
  };
}

async function runMinimaxCompletion(
  req: ChatCompletionRequest,
  failedOver: boolean,
): Promise<ChatCompletionResult> {
  const client = getMinimaxClient();
  if (!client) throw new Error("Set MINIMAX_API_KEY for MiniMax chat.");
  const resolved = resolveMinimaxModel(req.tier);
  const completion = await client.chat.completions.create(
    {
      model: resolved.model,
      max_tokens: Math.min(req.maxTokens, resolved.maxTokens),
      messages: req.messages,
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
      ...(req.tools && req.tools.length
        ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" }
        : {}),
    },
    req.signal ? { signal: req.signal } : undefined,
  );
  const content = completion.choices?.[0]?.message?.content ?? "";
  return {
    content: typeof content === "string" ? content : "",
    provider: "minimax",
    brand: "minimax",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
    toolCalls: completion.choices?.[0]?.message?.tool_calls ?? null,
  };
}

async function runDeepshiCompletion(
  req: ChatCompletionRequest,
  failedOver: boolean,
): Promise<ChatCompletionResult> {
  const client = getDeepshiClient();
  if (!client) throw new Error("Set DEEPSHI_API_KEY for Deepshi chat.");
  const resolved = resolveDeepshiModel(req.tier);
  const completion = await client.chat.completions.create(
    {
      model: resolved.model,
      max_tokens: Math.min(req.maxTokens, resolved.maxTokens),
      messages: req.messages,
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
      ...(req.tools && req.tools.length
        ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" }
        : {}),
    },
    req.signal ? { signal: req.signal } : undefined,
  );
  const content = completion.choices?.[0]?.message?.content ?? "";
  return {
    content: typeof content === "string" ? content : "",
    provider: "deepshi",
    brand: "deepshi",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
    toolCalls: completion.choices?.[0]?.message?.tool_calls ?? null,
  };
}

async function streamFromLocalHost(
  req: ChatStreamRequest,
  baseUrl: string,
  signal: AbortSignal | undefined,
  failedOver: boolean,
): Promise<ChatStreamResult> {
  const client = openAiClientForLocalBase(baseUrl);
  if (!client) throw new Error(LOCAL_LLM_SETUP_HINT);
  const preferred = resolveLocalModel(req.tier, { adultActive: req.adultActive });
  // Live companion chat posts to Ollama's native /api/chat (the tunnel
  // serves :11434 directly). A body that ends without `done: true` throws,
  // and consumeLlmStream keeps that partial. ANIMA_OLLAMA_NATIVE_CHAT=0
  // uses the OpenAI-style /v1 stream, which is the same consumer.
  const { value: stream, resolved } = await withModelFallback(client, preferred, (m) =>
    useOllamaNativeChat()
      ? createOllamaChatStream({
          model: m.model,
          messages: req.messages,
          maxTokens: localOllamaMaxTokens(req.maxTokens, m.maxTokens),
          temperature: req.temperature,
          signal,
          baseUrl,
        })
      : client.chat.completions.create(
          {
            model: m.model,
            max_tokens: localOllamaMaxTokens(req.maxTokens, m.maxTokens),
            messages: req.messages,
            stream: true,
            ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
            ...localChatKeepAliveFields(),
          },
          localRequestOptions(signal),
        ),
  );
  return {
    stream,
    provider: "local",
    brand: "anima",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
  };
}

async function completeFromLocalHost(
  req: ChatCompletionRequest,
  baseUrl: string,
  signal: AbortSignal | undefined,
  failedOver: boolean,
): Promise<ChatCompletionResult> {
  const client = openAiClientForLocalBase(baseUrl);
  if (!client) throw new Error(LOCAL_LLM_SETUP_HINT);
  const preferred = resolveLocalModel(req.tier, { adultActive: req.adultActive });
  const hasTools = Boolean(req.tools && req.tools.length);
  const { value: completion, resolved } = await withModelFallback(client, preferred, async (m) => {
    if (useOllamaNativeChat(hasTools)) {
      const native = await createOllamaChatCompletion({
        model: m.model,
        messages: req.messages,
        maxTokens: localOllamaMaxTokens(req.maxTokens, m.maxTokens, req.ollamaPredictCeiling),
        numPredictCeiling: req.ollamaPredictCeiling,
        temperature: req.temperature,
        signal,
        baseUrl,
      });
      return {
        choices: [
          {
            message: {
              content: native.content,
              tool_calls: null,
            },
          },
        ],
      };
    }
    return client.chat.completions.create(
      {
        model: m.model,
        max_tokens: localOllamaMaxTokens(req.maxTokens, m.maxTokens, req.ollamaPredictCeiling),
        messages: req.messages,
        ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
        ...(hasTools ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" } : {}),
        ...localChatKeepAliveFields(),
      },
      localRequestOptions(signal),
    );
  });
  const content = completion.choices?.[0]?.message?.content ?? "";
  return {
    content: typeof content === "string" ? content : "",
    provider: "local",
    brand: "anima",
    model: resolved.model,
    tier: resolved.tier,
    failedOver,
    toolCalls: completion.choices?.[0]?.message?.tool_calls ?? null,
  };
}

/**
 * Primary self-hosted host, then the optional backup URL. With no backup
 * configured this is the existing single attempt (including the 12s hop
 * only when a later chain provider exists). Backup failures never select
 * OpenRouter or OpenAI.
 */
async function runLocalStreamWithOptionalBackup(
  req: ChatStreamRequest,
  hasNextChain: boolean,
): Promise<ChatStreamResult> {
  await refuseBackgroundSendWhileChatActive(req.localOnly);
  const primary = localLlmBaseUrl();
  if (!primary) throw new Error(LOCAL_LLM_SETUP_HINT);
  const backup = usableLocalLlmBackupBaseUrl(process.env, primary);
  const primarySignal = backup
    ? localBackupHostSignal(req.signal)
    : localAttemptSignal(req.signal, hasNextChain);
  try {
    return await streamFromLocalHost(req, primary, primarySignal.signal, false);
  } catch (err) {
    if (!backup || !shouldFailoverToLocalBackup(err)) throw err;
    console.warn(
      `[llm] local primary failed (${summarizeError(err)}); trying backup self-hosted host`,
    );
    const backupSignal = localBackupHostSignal(
      req.signal?.aborted ? undefined : req.signal,
    );
    try {
      return await streamFromLocalHost(req, backup, backupSignal.signal, true);
    } finally {
      backupSignal.cancel();
    }
  } finally {
    primarySignal.cancel();
  }
}

async function runLocalCompletionWithOptionalBackup(
  req: ChatCompletionRequest,
  hasNextChain: boolean,
): Promise<ChatCompletionResult> {
  await refuseBackgroundSendWhileChatActive(req.localOnly);
  const primary = localLlmBaseUrl();
  if (!primary) throw new Error(LOCAL_LLM_SETUP_HINT);
  const backup = usableLocalLlmBackupBaseUrl(process.env, primary);
  const primarySignal = backup
    ? localBackupHostSignal(req.signal)
    : localAttemptSignal(localCallSignal(req.signal), hasNextChain);
  try {
    return await completeFromLocalHost(req, primary, primarySignal.signal, false);
  } catch (err) {
    if (!backup || !shouldFailoverToLocalBackup(err)) throw err;
    console.warn(
      `[llm] local primary failed (${summarizeError(err)}); trying backup self-hosted host`,
    );
    const backupSignal = localBackupHostSignal(
      req.signal?.aborted ? undefined : req.signal,
    );
    try {
      return await completeFromLocalHost(req, backup, backupSignal.signal, true);
    } finally {
      backupSignal.cancel();
    }
  } finally {
    primarySignal.cancel();
  }
}

/** Open a streaming chat completion (Workers AI when bound, else local Anima LLM). */
export async function createChatStreamWithFailover(req: ChatStreamRequest): Promise<ChatStreamResult> {
  beginChatProviderTurn();
  if (req.adultActive) {
    if (!adultChatRouteAvailable()) throw adultRouteUnavailableError();
  } else if (cloudFlagshipMisconfigured() && !hasWorkersAiBinding() && !req.localOnly) {
    throw new Error(CLOUD_FLAGSHIP_SETUP_HINT);
  }
  const fullChain = req.adultActive
    ? getProviderChain({ adultActive: true })
    : req.localOnly
      ? localOnlyProviderChain()
      : getProviderChain();
  const excluded = new Set(req.excludeProviders ?? []);
  const chain = excluded.size ? fullChain.filter((p) => !excluded.has(p)) : fullChain;
  if (!chain.length) throw req.adultActive ? adultRouteUnavailableError() : noProviderConfiguredError();

  let lastErr: unknown;
  let triedLocal = false;
  let triedWorkersAi = false;
  let triedOpenRouter = false;
  let localConnectionFailed = false;
  let openRouterZdrBlocked = false;

  for (const provider of chain) {
    try {
      if (provider === "workersai") {
        if (isWorkersAiQuotaExhaustedThisIsolate()) {
          triedWorkersAi = true;
          throw new WorkersAiRequestError(WORKERS_AI_FREE_QUOTA_HINT);
        }
        triedWorkersAi = true;
        const stream = await streamWorkersAi({
          messages: req.messages,
          maxTokens: hostedTokens(req, workersAiChatModel()),
          temperature: req.temperature,
          ...(req.sampling ? { sampling: req.sampling } : {}),
        });
        return {
          stream,
          provider: "workersai",
          brand: "workersai",
          model: workersAiChatModel(),
          tier: req.tier,
          failedOver: false,
        };
      }

      if (provider === "local") {
        triedLocal = true;
        const hasNext = chain.indexOf(provider) < chain.length - 1;
        return await runLocalStreamWithOptionalBackup(req, hasNext);
      }

      if (provider === "minimax") {
        return await runMinimaxStream(req, triedLocal || triedOpenRouter);
      }

      if (provider === "deepshi") {
        return await runDeepshiStream(req, triedLocal || triedOpenRouter);
      }

      if (provider === "openrouter") {
        triedOpenRouter = true;
        return await runOpenRouterStream(req, triedLocal || triedWorkersAi);
      }

      if (provider === "cloud") {
        const opened = await streamWithCloudClient({
          messages: req.messages,
          maxTokens: hostedTokens(req, process.env.ANIMA_CLOUD_MODEL ?? ""),
          temperature: req.temperature,
          signal: req.signal,
        });
        return {
          stream: opened.stream,
          provider: "cloud",
          brand: "cloud",
          model: opened.model,
          tier: req.tier,
          failedOver: triedWorkersAi,
        };
      }

      throw new Error(`Unsupported chat provider: ${provider}`);
    } catch (err) {
      lastErr = err;
      if (provider === "workersai" && isWorkersAiFreeQuotaError(err)) {
        markWorkersAiQuotaExhausted();
      }
      if (provider === "local" && isProviderConnectionError(err)) {
        localConnectionFailed = true;
      }
      if (provider === "openrouter" && isOpenRouterZdrOrDataPolicyError(err)) {
        openRouterZdrBlocked = true;
      }
      const hasNext = chain.indexOf(provider) < chain.length - 1;
      const nextProvider = hasNext ? chain[chain.indexOf(provider) + 1] : undefined;
      if (shouldTryNextProvider(provider, err, hasNext, {
        adultActive: req.adultActive,
        nextProvider,
      })) {
        console.warn(
          `[llm] ${provider} failed (${summarizeError(err)}); trying next provider in chain=[${chain.join(",")}]`,
        );
        continue;
      }
      throw enrichError(err, provider, {
        localConnectionFailed: localConnectionFailed && provider === "openrouter",
        openRouterHopsExhausted: provider === "minimax" && triedOpenRouter,
        openRouterZdrBlocked,
      });
    }
  }

  throw enrichError(lastErr ?? noProviderConfiguredError(), chain[chain.length - 1] ?? "local", {
    localConnectionFailed: localConnectionFailed && chain[chain.length - 1] === "openrouter",
    openRouterHopsExhausted: chain[chain.length - 1] === "minimax" && triedOpenRouter,
    openRouterZdrBlocked,
  });
}

/**
 * Non-streaming chat completion (Workers AI when bound, else local Anima LLM).
 * Used by companion generation, evolution, and other one-shot LLM helpers.
 */
export async function createChatCompletionWithFailover(
  req: ChatCompletionRequest,
): Promise<ChatCompletionResult> {
  beginChatProviderTurn();
  if (req.adultActive) {
    if (!adultChatRouteAvailable()) throw adultRouteUnavailableError();
  } else if (cloudFlagshipMisconfigured() && !hasWorkersAiBinding() && !req.localOnly) {
    throw new Error(CLOUD_FLAGSHIP_SETUP_HINT);
  }
  const chain = req.adultActive
    ? getProviderChain({ adultActive: true })
    : req.localOnly
      ? localOnlyProviderChain()
      : getProviderChain();
  if (!chain.length) throw req.adultActive ? adultRouteUnavailableError() : noProviderConfiguredError();

  let lastErr: unknown;
  let triedLocal = false;
  let triedWorkersAi = false;
  let triedOpenRouter = false;
  let localConnectionFailed = false;
  let openRouterZdrBlocked = false;

  for (const provider of chain) {
    try {
      if (provider === "workersai") {
        if (isWorkersAiQuotaExhaustedThisIsolate()) {
          triedWorkersAi = true;
          throw new WorkersAiRequestError(WORKERS_AI_FREE_QUOTA_HINT);
        }
        triedWorkersAi = true;
        // Background brain jobs (localOnly) use the small background model.
        const model = req.localOnly ? workersAiBackgroundModel() : workersAiChatModel();
        const content = await completeWorkersAi({
          messages: req.messages,
          maxTokens: req.maxTokens,
          temperature: req.temperature,
          model,
        });
        return {
          content,
          provider: "workersai",
          brand: "workersai",
          model,
          tier: req.tier,
          failedOver: false,
          toolCalls: null,
        };
      }

      if (provider === "local") {
        triedLocal = true;
        const hasNext = chain.indexOf(provider) < chain.length - 1;
        return await runLocalCompletionWithOptionalBackup(req, hasNext);
      }

      if (provider === "minimax") {
        return await runMinimaxCompletion(req, triedLocal || triedOpenRouter);
      }

      if (provider === "deepshi") {
        return await runDeepshiCompletion(req, triedLocal || triedOpenRouter);
      }

      if (provider === "openrouter") {
        triedOpenRouter = true;
        return await runOpenRouterCompletion(req, triedLocal || triedWorkersAi);
      }

      if (provider === "cloud") {
        const completed = await completeWithCloudClient({
          messages: req.messages,
          maxTokens: req.maxTokens,
          temperature: req.temperature,
          signal: req.signal,
        });
        return {
          content: completed.content,
          provider: "cloud",
          brand: "cloud",
          model: completed.model,
          tier: req.tier,
          failedOver: triedWorkersAi,
          toolCalls: null,
        };
      }

      throw new Error(`Unsupported chat provider: ${provider}`);
    } catch (err) {
      lastErr = err;
      if (provider === "workersai" && isWorkersAiFreeQuotaError(err)) {
        markWorkersAiQuotaExhausted();
      }
      if (provider === "local" && isProviderConnectionError(err)) {
        localConnectionFailed = true;
      }
      if (provider === "openrouter" && isOpenRouterZdrOrDataPolicyError(err)) {
        openRouterZdrBlocked = true;
      }
      const hasNext = chain.indexOf(provider) < chain.length - 1;
      const nextProvider = hasNext ? chain[chain.indexOf(provider) + 1] : undefined;
      if (shouldTryNextProvider(provider, err, hasNext, {
        adultActive: req.adultActive,
        nextProvider,
      })) {
        console.warn(
          `[llm] ${provider} failed (${summarizeError(err)}); trying next provider in chain=[${chain.join(",")}]`,
        );
        continue;
      }
      throw enrichError(err, provider, {
        localConnectionFailed: localConnectionFailed && provider === "openrouter",
        openRouterHopsExhausted: provider === "minimax" && triedOpenRouter,
        openRouterZdrBlocked,
      });
    }
  }

  throw enrichError(lastErr ?? noProviderConfiguredError(), chain[chain.length - 1] ?? "local", {
    localConnectionFailed: localConnectionFailed && chain[chain.length - 1] === "openrouter",
    openRouterHopsExhausted: chain[chain.length - 1] === "minimax" && triedOpenRouter,
    openRouterZdrBlocked,
  });
}

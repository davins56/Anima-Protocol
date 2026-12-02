import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Existing failover tests mock the OpenAI /v1 client. Native /api/chat is
// covered by ollamaChat.test.ts and the HTTP stub suites.
process.env.ANIMA_OLLAMA_NATIVE_CHAT = "0";

const createMock = vi.fn();
const backupCreateMock = vi.fn();
const modelsListMock = vi.fn();

vi.mock("../src/lib/openaiClient", () => {
  const client = {
    chat: { completions: { create: (...args: unknown[]) => createMock(...args) } },
    models: { list: (...args: unknown[]) => modelsListMock(...args) },
  };
  const openRouterClient = {
    chat: { completions: { create: (...args: unknown[]) => createMock(...args) } },
    models: { list: (...args: unknown[]) => modelsListMock(...args) },
  };
  const serverlessNoLoopback = () =>
    Boolean(
      process.env.ANIMA_RUNTIME === "worker" ||
        process.env.ANIMA_RUNTIME === "cloudrun" ||
        process.env.ANIMA_RUNTIME === "cloud-run" ||
        process.env.ANIMA_RUNTIME === "gcp" ||
        process.env.VERCEL ||
        process.env.VERCEL_ENV ||
        process.env.CF_PAGES ||
        process.env.K_SERVICE ||
        process.env.CLOUD_RUN_JOB,
    );
  return {
    OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1",
    OPENROUTER_VENICE_UNCENSORED:
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
    OPENROUTER_VENICE_UNCENSORED_FREE:
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    OPENROUTER_FREE_MODEL: "minimax/minimax-m2.7:free",
    OPENROUTER_FREE_M3_MODEL: "minimax/minimax-m3:free",
    OPENROUTER_FREE_M27_MODEL: "minimax/minimax-m2.7:free",
    OPENROUTER_FREE_GEMMA4_26B_MODEL: "google/gemma-4-26b-a4b-it:free",
    OPENROUTER_FREE_GEMMA4_31B_MODEL: "google/gemma-4-31b-it:free",
    MINIMAX_FREE_MODEL: "minimax/minimax-m3:free",
    OPENROUTER_FREE_MODEL_CANDIDATES: [
      "minimax/minimax-m2.7:free",
      "minimax/minimax-m3:free",
      "google/gemma-4-26b-a4b-it:free",
      "google/gemma-4-31b-it:free",
    ],
    MINIMAX_DEFAULT_MODEL: "MiniMax-M2.7",
    hasOpenAIKey: () => Boolean(process.env.OPENAI_API_KEY?.trim()),
    hasOpenRouterKey: () =>
      Boolean(
        process.env.OPENROUTER_API_KEY?.trim() ||
          process.env.ANIMA_OPENROUTER_API_KEY?.trim() ||
          process.env.OPEN_ROUTER_API_KEY?.trim(),
      ),
    getOpenRouterApiKey: () =>
      process.env.OPENROUTER_API_KEY?.trim() ||
      process.env.ANIMA_OPENROUTER_API_KEY?.trim() ||
      process.env.OPEN_ROUTER_API_KEY?.trim() ||
      null,
    getOpenRouterApiKeySource: () =>
      process.env.OPENROUTER_API_KEY?.trim()
        ? "OPENROUTER_API_KEY"
        : process.env.ANIMA_OPENROUTER_API_KEY?.trim()
          ? "ANIMA_OPENROUTER_API_KEY"
          : process.env.OPEN_ROUTER_API_KEY?.trim()
            ? "OPEN_ROUTER_API_KEY"
            : null,
    openRouterKeyFingerprint: () => {
      const key =
        process.env.OPENROUTER_API_KEY?.trim() ||
        process.env.ANIMA_OPENROUTER_API_KEY?.trim() ||
        process.env.OPEN_ROUTER_API_KEY?.trim();
      return key && key.length >= 8 ? key.slice(-4) : null;
    },
    getOpenRouterClient: () => {
      if (
        !(
          process.env.OPENROUTER_API_KEY?.trim() ||
          process.env.ANIMA_OPENROUTER_API_KEY?.trim() ||
          process.env.OPEN_ROUTER_API_KEY?.trim()
        )
      ) {
        return null;
      }
      return openRouterClient;
    },
    hasMinimaxKey: () =>
      Boolean(process.env.MINIMAX_API_KEY?.trim() || process.env.ANIMA_MINIMAX_API_KEY?.trim()),
    hasDeepshiKey: () =>
      Boolean(process.env.DEEPSHI_API_KEY?.trim() || process.env.ANIMA_DEEPSHI_API_KEY?.trim()),
    getDeepshiApiKeySource: () =>
      process.env.DEEPSHI_API_KEY?.trim()
        ? "DEEPSHI_API_KEY"
        : process.env.ANIMA_DEEPSHI_API_KEY?.trim()
          ? "ANIMA_DEEPSHI_API_KEY"
          : null,
    getDeepshiClient: () => {
      if (!(process.env.DEEPSHI_API_KEY?.trim() || process.env.ANIMA_DEEPSHI_API_KEY?.trim())) {
        return null;
      }
      return openRouterClient;
    },
    DEEPSHI_DEFAULT_MODEL: "deepshi-3.0",
    getMinimaxApiKeySource: () =>
      process.env.MINIMAX_API_KEY?.trim()
        ? "MINIMAX_API_KEY"
        : process.env.ANIMA_MINIMAX_API_KEY?.trim()
          ? "ANIMA_MINIMAX_API_KEY"
          : null,
    getMinimaxClient: () => {
      if (!(process.env.MINIMAX_API_KEY?.trim() || process.env.ANIMA_MINIMAX_API_KEY?.trim())) {
        return null;
      }
      return openRouterClient;
    },
    isLoopbackUnreachableRuntime: () => serverlessNoLoopback(),
    isCloudRunRuntime: () =>
      Boolean(
        process.env.ANIMA_RUNTIME === "cloudrun" ||
          process.env.ANIMA_RUNTIME === "cloud-run" ||
          process.env.ANIMA_RUNTIME === "gcp" ||
          process.env.K_SERVICE ||
          process.env.CLOUD_RUN_JOB,
      ),
    localLlmBaseUrl: () => {
      const explicit =
        process.env.ANIMA_LOCAL_LLM_BASE_URL?.trim() ||
        process.env.VLLM_BASE_URL?.trim();
      if (explicit) {
        if (
          serverlessNoLoopback() &&
          /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i.test(explicit)
        ) {
          return null;
        }
        return explicit.replace(/\/$/, "");
      }
      const ollama = process.env.OLLAMA_BASE_URL?.trim();
      if (ollama) {
        const root = ollama.replace(/\/$/, "");
        return root.endsWith("/v1") ? root : `${root}/v1`;
      }
      if (serverlessNoLoopback()) {
        return null;
      }
      return "http://localhost:11434/v1";
    },
    hasLocalLlm: () => {
      const explicit =
        process.env.ANIMA_LOCAL_LLM_BASE_URL?.trim() ||
        process.env.VLLM_BASE_URL?.trim() ||
        process.env.OLLAMA_BASE_URL?.trim();
      if (
        explicit &&
        serverlessNoLoopback() &&
        /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i.test(explicit)
      ) {
        return false;
      }
      if (explicit) return true;
      if (serverlessNoLoopback()) {
        return false;
      }
      return true;
    },
    isCloudFlagshipLlmHost: (host: string | null | undefined) => {
      if (!host) return false;
      const h = host.trim().toLowerCase();
      return (
        h === "api.openai.com" ||
        h === "openai.com" ||
        h === "api.groq.com" ||
        h.endsWith(".api.openai.com")
      );
    },
    summarizeLocalLlmBaseUrl: () => {
      const explicit =
        process.env.ANIMA_LOCAL_LLM_BASE_URL?.trim() ||
        process.env.VLLM_BASE_URL?.trim();
      let base = explicit?.replace(/\/$/, "") || null;
      if (!base) {
        const ollama = process.env.OLLAMA_BASE_URL?.trim();
        if (ollama) {
          const root = ollama.replace(/\/$/, "");
          base = root.endsWith("/v1") ? root : `${root}/v1`;
        }
      }
      const noLoopback = serverlessNoLoopback();
      const explicitLoopback = Boolean(
        explicit && /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i.test(explicit),
      );
      const loopbackRejected = noLoopback && explicitLoopback;
      if (!base && !noLoopback) {
        base = "http://localhost:11434/v1";
      }
      if (loopbackRejected) {
        try {
          const url = new URL(explicit.replace(/\/$/, ""));
          return {
            configured: false,
            host: url.hostname,
            hasV1Path: true,
            isHttps: url.protocol === "https:",
            isLocalhost: true,
            isCloudFlagship: false,
            isLoopbackMisconfigured: true,
          };
        } catch {
          return {
            configured: false,
            host: "localhost",
            hasV1Path: true,
            isHttps: false,
            isLocalhost: true,
            isCloudFlagship: false,
            isLoopbackMisconfigured: true,
          };
        }
      }
      if (!base) {
        return {
          configured: false,
          host: null,
          hasV1Path: false,
          isHttps: false,
          isLocalhost: false,
          isCloudFlagship: false,
          isLoopbackMisconfigured: false,
        };
      }
      try {
        const url = new URL(base);
        const host = url.hostname || null;
        const path = (url.pathname || "").replace(/\/$/, "");
        const isCloudFlagship =
          host === "api.openai.com" ||
          host === "openai.com" ||
          host === "api.groq.com" ||
          Boolean(host?.endsWith(".api.openai.com"));
        return {
          configured: true,
          host,
          hasV1Path: path === "/v1" || path.endsWith("/v1"),
          isHttps: url.protocol === "https:",
          isLocalhost: host === "localhost" || host === "127.0.0.1" || host === "::1",
          isCloudFlagship,
          isLoopbackMisconfigured: false,
        };
      } catch {
        return {
          configured: true,
          host: null,
          hasV1Path: /\/v1\/?$/.test(base),
          isHttps: /^https:/i.test(base),
          isLocalhost: /localhost|127\.0\.0\.1/i.test(base),
          isCloudFlagship: /api\.openai\.com|api\.groq\.com/i.test(base),
          isLoopbackMisconfigured: false,
        };
      }
    },
    logLocalLlmClientInitOnce: () => {},
    getOpenAIClient: () => client,
    getLocalLlmClientForBase: () => ({
      chat: { completions: { create: (...args: unknown[]) => backupCreateMock(...args) } },
      models: { list: (...args: unknown[]) => modelsListMock(...args) },
    }),
    getLocalLlmClient: () => {
      const explicit =
        process.env.ANIMA_LOCAL_LLM_BASE_URL?.trim() ||
        process.env.VLLM_BASE_URL?.trim() ||
        process.env.OLLAMA_BASE_URL?.trim();
      const noLoopback = Boolean(
        process.env.ANIMA_RUNTIME === "worker" ||
          process.env.VERCEL ||
          process.env.VERCEL_ENV ||
          process.env.CF_PAGES,
      );
      if (
        explicit &&
        noLoopback &&
        /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i.test(explicit)
      ) {
        return null;
      }
      if (explicit) return client;
      if (noLoopback) return null;
      return client;
    },
    normalizeApiKey: (raw: string | undefined) => (raw ? raw.trim() || null : null),
    isLoopbackLlmHost: (host: string | null | undefined) => {
      const h = (host || "").trim().toLowerCase();
      return h === "localhost" || h === "127.0.0.1" || h === "::1";
    },
    localLlmMaxRetries: () => 2,
    openRouterMaxRetries: () => {
      const raw = Number(process.env.ANIMA_OPENROUTER_MAX_RETRIES);
      if (Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
      return 2;
    },
    openRouterCascadeMaxRetries: (remaining: number) => {
      if (remaining > 0) return 0;
      const raw = Number(process.env.ANIMA_OPENROUTER_MAX_RETRIES);
      if (Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
      return 2;
    },
    resetLlmClientsForTests: () => {},
  };
});

import { resetLocalModelCatalogForTests } from "../src/lib/localModelCatalog";
import { resetAiBindingForTests, setAiBinding } from "../src/lib/aiBinding";
import {
  WORKERS_AI_CHAT_MODEL,
  WORKERS_AI_GATEWAY_ID,
  resetWorkersAiQuotaSkipForTests,
} from "../src/lib/workersAi";
import {
  allowOpenRouterFallback,
  createChatCompletionWithFailover,
  createChatStreamWithFailover,
  getLlmRoutingStatus,
  getProviderChain,
  adultChatRouteAvailable,
  adultRouteUnavailableError,
  resolveAdultOpenRouterModel,
  resolveAdultOpenRouterModels,
  ADULT_ROUTE_UNAVAILABLE,
  usesFreeTierOpenBudget,
  isAnimaCustomMode,
  isWorkersAiHoppableError,
  isWorkersAiNeuronQuotaError,
  shouldTryNextProvider,
  isLlmAbortOrTimeoutError,
  isProviderAuthError,
  isProviderConnectionError,
  isProviderQuotaError,
  isOpenRouterAlreadyFreeTier,
  isOpenRouterAccountPolicyError,
  isOpenRouterCreditFallback,
  isOpenRouterFreeDailyLimitError,
  isOpenRouterFreeMinuteLimitError,
  isOpenRouterGenericProviderError,
  isOpenRouterModelSpecificClientError,
  isOpenRouterTransientGatewayError,
  isOpenRouterZdrOrDataPolicyError,
  LOCAL_LLM_CONNECTION_FIX_HINT,
  LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT,
  LOCAL_LLM_SUBREQUEST_HINT,
  LOCAL_LLM_TIMEOUT_HINT,
  isHomeTunnelLlmHost,
  isWorkerSubrequestLimitError,
  localLlmConnectionHint,
  OPENROUTER_FREE_PROVIDER_HINT,
  OPENROUTER_ZDR_PRIVACY_HINT,
  shouldTryNextOpenRouterFreeModel,
  preferCustomLlmOnly,
  preferMinimaxOnly,
  probeLlmProviders,
  remapGenericProviderError,
  resetOpenRouterCreditFallbackForTests,
  resolveLocalModel,
  resolveOpenRouterModel,
  honorCallerMaxTokens,
  localOllamaMaxTokens,
  chatCompletionHttpFailure,
} from "../src/lib/llmFailover";

function fakeStream(label = "ok") {
  return {
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ delta: { content: label } }] };
    },
  };
}

function fakeCompletion(content = "ok") {
  return { choices: [{ message: { content } }] };
}

describe("isProviderAuthError", () => {
  it("detects 401 / 403 / invalid API key (including SDK 'no body' message)", () => {
    expect(isProviderAuthError({ status: 401, message: "401 status code (no body)" })).toBe(true);
    expect(isProviderAuthError({ status: 403, message: "403 status code (no body)" })).toBe(true);
    expect(isProviderAuthError({ status: 403 })).toBe(true);
    expect(isProviderAuthError({ status: 429, message: "rate limited" })).toBe(false);
  });

  it("does not throw when code/type/message are non-strings", () => {
    expect(() => isProviderAuthError({ code: 401, type: { nested: true }, message: { raw: true } })).not.toThrow();
    expect(isProviderAuthError({ code: 401, status: 401 })).toBe(true);
    expect(isProviderAuthError({ type: {}, message: {} })).toBe(false);
  });
});

describe("isProviderConnectionError", () => {
  it("detects OpenAI SDK Connection error. (including nested TLS cause)", () => {
    const err = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
      cause: Object.assign(new Error("Client network socket disconnected before secure TLS connection was established"), {
        code: "ECONNRESET",
      }),
    });
    expect(isProviderConnectionError(err)).toBe(true);
    expect(isProviderAuthError(err)).toBe(false);
  });

  it("detects undici / DNS connect failures by code", () => {
    expect(isProviderConnectionError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" })).toBe(true);
    expect(isProviderConnectionError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" })).toBe(true);
    expect(isProviderConnectionError({ message: "fetch failed" })).toBe(true);
  });

  it("does not treat HTTP auth / quota responses as connection errors", () => {
    expect(isProviderConnectionError({ status: 401, message: "401 status code (no body)" })).toBe(false);
    expect(isProviderConnectionError({ status: 403, message: "403 status code (no body)" })).toBe(false);
    expect(isProviderConnectionError({ status: 429, message: "rate limited" })).toBe(false);
    expect(isProviderConnectionError({ status: 500, message: "internal" })).toBe(false);
  });

  it("does not throw when code/type/message are non-strings", () => {
    expect(() => isProviderConnectionError({ code: -111, type: {}, message: { errno: -111 } })).not.toThrow();
    expect(isProviderConnectionError({ code: -111, type: {} })).toBe(false);
  });
});

describe("Worker subrequest limit vs host connection hints", () => {
  it("detects the production Cloudflare subrequest error under an SDK Connection error wrapper", () => {
    const err = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
      cause: new Error("Too many subrequests by single Worker invocation."),
    });
    expect(isWorkerSubrequestLimitError(err)).toBe(true);
    expect(isProviderConnectionError(err)).toBe(true);
  });

  it("keeps tunnel copy for home-box hosts and Fly/public copy otherwise", () => {
    expect(isHomeTunnelLlmHost("llm.anima-protocol.com")).toBe(true);
    expect(isHomeTunnelLlmHost("localhost")).toBe(true);
    expect(isHomeTunnelLlmHost("anima-chat-llm.fly.dev")).toBe(false);
    expect(localLlmConnectionHint("llm.anima-protocol.com")).toBe(
      LOCAL_LLM_CONNECTION_FIX_HINT,
    );
    expect(localLlmConnectionHint("anima-chat-llm.fly.dev")).toBe(
      LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT,
    );
    expect(localLlmConnectionHint(null)).toBe(LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT);
  });
});

describe("isProviderConnectionError numeric code", () => {
  it("still detects string connect codes when type is non-string", () => {
    expect(isProviderConnectionError({ code: "ECONNREFUSED", type: 1 })).toBe(true);
  });
});

describe("shouldTryNextProvider Workers AI 4006", () => {
  const neuronQuota = {
    code: 4006,
    message: "You have used up your daily free allocation of 10,000 neurons",
  };

  it("detects 4006 / neuron quota / daily free allocation", () => {
    expect(isWorkersAiNeuronQuotaError(neuronQuota)).toBe(true);
    expect(
      isWorkersAiNeuronQuotaError(
        new Error("DeepSeek on Workers AI failed: 4006 daily free allocation exhausted"),
      ),
    ).toBe(true);
    expect(
      isWorkersAiNeuronQuotaError({
        success: false,
        errors: [{ code: 4006, message: "Workers AI neurons exhausted" }],
      }),
    ).toBe(true);
    expect(isWorkersAiNeuronQuotaError({ message: "3006 inference failed" })).toBe(false);
  });

  it("hops from Workers AI to OpenRouter on 4006 when a next provider exists", () => {
    expect(isWorkersAiHoppableError(neuronQuota)).toBe(true);
    expect(shouldTryNextProvider("workersai", neuronQuota, true)).toBe(true);
    expect(shouldTryNextProvider("workersai", neuronQuota, false)).toBe(false);
  });

  it("does not let local auth/quota errors hop even when fallback is configured", () => {
    expect(shouldTryNextProvider("local", { status: 401, message: "401" }, true)).toBe(false);
    expect(shouldTryNextProvider("local", { status: 429, message: "quota" }, true)).toBe(false);
  });

  it("hops from local to the next provider on abort / open timeout", () => {
    const abortErr = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    expect(isLlmAbortOrTimeoutError(abortErr)).toBe(true);
    expect(shouldTryNextProvider("local", abortErr, true)).toBe(true);
    expect(shouldTryNextProvider("local", abortErr, false)).toBe(false);
    expect(isLlmAbortOrTimeoutError(new Error("connect ECONNREFUSED"))).toBe(false);

    const timedOut = Object.assign(new Error("Request timed out."), {
      name: "APIConnectionTimeoutError",
    });
    expect(isLlmAbortOrTimeoutError(timedOut)).toBe(true);
    expect(shouldTryNextProvider("local", timedOut, true)).toBe(true);

    const wrapped = new Error("Failed query");
    (wrapped as Error & { cause?: unknown }).cause = Object.assign(
      new Error("Request was aborted."),
      { name: "APIUserAbortError" },
    );
    expect(isLlmAbortOrTimeoutError(wrapped)).toBe(true);
    expect(shouldTryNextProvider("local", wrapped, true)).toBe(true);
  });
});

describe("isProviderQuotaError", () => {
  it("detects HTTP 429 and rate-limit codes", () => {
    expect(isProviderQuotaError({ status: 429 })).toBe(true);
    expect(isProviderQuotaError({ code: "rate_limit_exceeded" })).toBe(true);
    expect(isProviderQuotaError({ code: "insufficient_quota" })).toBe(true);
    expect(isProviderQuotaError({ message: "Rate limit reached" })).toBe(true);
    expect(isProviderQuotaError({ status: 500, message: "internal" })).toBe(false);
  });

  it("detects OpenRouter HTTP 402 insufficient credits", () => {
    expect(isProviderQuotaError({ status: 402 })).toBe(true);
    expect(
      isProviderQuotaError({
        status: 402,
        message: "402 Insufficient credits. This account never purchased credits.",
      }),
    ).toBe(true);
  });

  it("does not throw when code is a number (OpenAI-compatible servers)", () => {
    expect(() => isProviderQuotaError({ code: 429, type: "rate_limit_error" })).not.toThrow();
    expect(isProviderQuotaError({ code: 429, type: "rate_limit_error" })).toBe(true);
    expect(isProviderQuotaError({ code: 500, type: {} })).toBe(false);
  });

  it("detects Workers AI error 4006 (free-plan neurons) as quota", () => {
    expect(isProviderQuotaError({ code: 4006 })).toBe(true);
    expect(
      isProviderQuotaError({
        message:
          "4006: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if",
      }),
    ).toBe(true);
    expect(isProviderQuotaError({ message: "3006: inference failed" })).toBe(false);
  });
});

describe("isOpenRouterFreeDailyLimitError", () => {
  it("detects OpenRouter's free-models-per-day 429", () => {
    expect(
      isOpenRouterFreeDailyLimitError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day.",
      }),
    ).toBe(true);
    expect(
      isOpenRouterFreeDailyLimitError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-min.",
      }),
    ).toBe(false);
    expect(isOpenRouterFreeDailyLimitError({ status: 429, message: "rate limited" })).toBe(false);
    expect(isOpenRouterFreeDailyLimitError({ status: 402, message: "Insufficient credits" })).toBe(false);
  });
});

describe("isOpenRouterTransientGatewayError", () => {
  it("detects 502/503/504 and connection failures, not provider 429", () => {
    expect(isOpenRouterTransientGatewayError({ status: 502, message: "Bad Gateway" })).toBe(true);
    expect(isOpenRouterTransientGatewayError({ status: 503, message: "Unavailable" })).toBe(true);
    expect(isOpenRouterTransientGatewayError({ status: 504, message: "Timeout" })).toBe(true);
    expect(
      isOpenRouterTransientGatewayError(
        Object.assign(new Error("Connection error."), { name: "APIConnectionError" }),
      ),
    ).toBe(true);
    expect(isOpenRouterTransientGatewayError({ status: 429, message: "Provider returned error" })).toBe(
      false,
    );
    expect(isOpenRouterTransientGatewayError({ status: 402, message: "Insufficient credits" })).toBe(
      false,
    );
  });
});

const OPENROUTER_ZDR_PRODUCTION_TOAST =
  "404 0 endpoints out of 1 requested are available matching your guardrail restrictions and data policy. We removed them for the following reasons (an endpoint may have matched multiple reasons): ZDR violation (account settings): 1 endpoint excluded; configurable at https://openrouter.ai/settings/privacy";

describe("isOpenRouterZdrOrDataPolicyError", () => {
  it("detects the production ZDR / guardrail / data-policy toast", () => {
    expect(
      isOpenRouterZdrOrDataPolicyError({
        status: 404,
        message: OPENROUTER_ZDR_PRODUCTION_TOAST,
      }),
    ).toBe(true);
    expect(isOpenRouterZdrOrDataPolicyError({ message: "ZDR violation (account settings)" })).toBe(
      true,
    );
    expect(isOpenRouterZdrOrDataPolicyError({ message: "matching your guardrail restrictions" })).toBe(
      true,
    );
    expect(isOpenRouterZdrOrDataPolicyError({ message: "0 endpoints out of 1 requested are available" })).toBe(
      true,
    );
    expect(
      isOpenRouterZdrOrDataPolicyError({
        message: "No endpoints found matching your data policy (Free model publication)",
      }),
    ).toBe(true);
    expect(isOpenRouterZdrOrDataPolicyError({ status: 400, message: "400 Provider returned error" })).toBe(
      false,
    );
    expect(
      isOpenRouterZdrOrDataPolicyError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-day. Add 10 credits.",
      }),
    ).toBe(false);
  });
});

describe("isOpenRouterAccountPolicyError", () => {
  it("detects ZDR / data-policy / free daily-minute caps", () => {
    expect(
      isOpenRouterAccountPolicyError({
        status: 404,
        message: "No endpoints found matching your data policy (Free model publication)",
      }),
    ).toBe(true);
    expect(
      isOpenRouterAccountPolicyError({
        status: 400,
        message: "This request requires ZDR endpoints only",
      }),
    ).toBe(true);
    expect(
      isOpenRouterAccountPolicyError({
        status: 404,
        message: OPENROUTER_ZDR_PRODUCTION_TOAST,
      }),
    ).toBe(true);
    expect(
      isOpenRouterAccountPolicyError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-day. Add 10 credits.",
      }),
    ).toBe(true);
    expect(
      isOpenRouterAccountPolicyError({
        status: 400,
        message: "400 Provider returned error",
      }),
    ).toBe(false);
  });
});

describe("isOpenRouterModelSpecificClientError", () => {
  it("treats provider HTTP 400/404/422 as model-specific, not account policy", () => {
    expect(
      isOpenRouterModelSpecificClientError({
        status: 400,
        message: "400 Provider returned error",
      }),
    ).toBe(true);
    expect(
      isOpenRouterModelSpecificClientError({
        status: 404,
        message: "No endpoints found for minimax/minimax-m3:free",
      }),
    ).toBe(true);
    expect(
      isOpenRouterModelSpecificClientError({
        status: 422,
        message: "Unprocessable Entity",
      }),
    ).toBe(true);
    expect(
      isOpenRouterModelSpecificClientError({
        status: 404,
        message: "No endpoints found matching your data policy (Free model publication)",
      }),
    ).toBe(false);
    expect(
      isOpenRouterModelSpecificClientError({
        status: 401,
        message: "401 Provider returned error",
      }),
    ).toBe(true);
    expect(
      isOpenRouterModelSpecificClientError({
        status: 401,
        message: "User not found. Invalid API key.",
      }),
    ).toBe(false);
  });
});

describe("isOpenRouterGenericProviderError", () => {
  it("detects the opaque OpenRouter wrapper in any casing", () => {
    expect(isOpenRouterGenericProviderError({ status: 400, message: "400 Provider returned error" })).toBe(
      true,
    );
    expect(isOpenRouterGenericProviderError({ message: "400 provider returned error" })).toBe(true);
    expect(isOpenRouterGenericProviderError({ message: "Provider returned error" })).toBe(true);
    expect(isOpenRouterGenericProviderError({ status: 400, message: "context length exceeded" })).toBe(
      false,
    );
  });
});

describe("remapGenericProviderError", () => {
  it("replaces the raw wrapper with the free-tier hint", () => {
    const remapped = remapGenericProviderError(new Error("400 Provider returned error"));
    expect(remapped.message).toBe(OPENROUTER_FREE_PROVIDER_HINT);
    expect(remapped.message).not.toMatch(/Provider returned error/i);
    expect(remapGenericProviderError(new Error("context length exceeded")).message).toBe(
      "context length exceeded",
    );
  });

  it("replaces the raw ZDR dump with the privacy hint", () => {
    const remapped = remapGenericProviderError(new Error(OPENROUTER_ZDR_PRODUCTION_TOAST));
    expect(remapped.message).toBe(OPENROUTER_ZDR_PRIVACY_HINT);
    expect(remapped.message).toMatch(/Zero Data Retention/i);
    expect(remapped.message).toContain("https://openrouter.ai/settings/privacy");
    expect(remapped.message).not.toMatch(/0 endpoints out of/i);
    expect(remapped.message).not.toMatch(/ZDR violation/i);
    expect(remapped.message).not.toMatch(/guardrail restrictions/i);
  });
});

describe("shouldTryNextOpenRouterFreeModel", () => {
  it("failovers a free model on provider 429/5xx but not the daily cap", () => {
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 429, message: "429 Provider returned error" },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 502, message: "Bad Gateway" },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        {
          status: 429,
          message: "Rate limit exceeded: free-models-per-day. Add 10 credits.",
        },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(false);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 429, message: "Rate limit exceeded: free-models-per-min." },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(false);
  });

  it("failovers a free model on provider HTTP 400 unless it is a policy error", () => {
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 400, message: "400 Provider returned error" },
        "minimax/minimax-m3:free",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 404, message: "No endpoints found for this model" },
        "minimax/minimax-m3:free",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        {
          status: 400,
          message: "No endpoints found matching your data policy (Free model publication)",
        },
        "minimax/minimax-m3:free",
      ),
    ).toBe(false);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 400, message: "This organization requires zero data retention" },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(false);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 404, message: OPENROUTER_ZDR_PRODUCTION_TOAST },
        "minimax/minimax-m2.7:free",
      ),
    ).toBe(false);
  });

  it("still failovers a paid model on credit/quota errors", () => {
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 402, message: "Insufficient credits" },
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 429, message: "Rate limit reached" },
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      ),
    ).toBe(true);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 502, message: "Bad Gateway" },
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      ),
    ).toBe(false);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 400, message: "400 Provider returned error" },
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      ),
    ).toBe(false);
    expect(
      shouldTryNextOpenRouterFreeModel(
        { status: 401, message: "401 Provider returned error" },
        "google/gemma-4-26b-a4b-it:free",
      ),
    ).toBe(true);
  });
});

describe("isOpenRouterAlreadyFreeTier", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
    resetOpenRouterCreditFallbackForTests();
  });

  it("is true when ANIMA_OPENROUTER_FREE is set or the model is already :free", () => {
    delete process.env.ANIMA_OPENROUTER_FREE;
    expect(isOpenRouterAlreadyFreeTier("minimax/minimax-m2.7:free")).toBe(true);
    expect(
      isOpenRouterAlreadyFreeTier("cognitivecomputations/dolphin-mistral-24b-venice-edition"),
    ).toBe(false);
    process.env.ANIMA_OPENROUTER_FREE = "true";
    expect(
      isOpenRouterAlreadyFreeTier("cognitivecomputations/dolphin-mistral-24b-venice-edition"),
    ).toBe(true);
  });
});

describe("isOpenRouterFreeMinuteLimitError", () => {
  it("detects OpenRouter's free-models-per-min 429 separately from daily caps", () => {
    expect(
      isOpenRouterFreeMinuteLimitError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-min.",
      }),
    ).toBe(true);
    expect(
      isOpenRouterFreeMinuteLimitError({
        status: 429,
        message: "Rate limit exceeded: free-models-per-day.",
      }),
    ).toBe(false);
  });
});

describe("isAnimaCustomMode", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
  });

  it("is true when the first provider is the self-hosted Anima LLM", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    expect(isAnimaCustomMode()).toBe(true);
  });

  it("stays custom-mode when OpenRouter is the only cloud key (empty chain)", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    expect(isAnimaCustomMode()).toBe(true);
  });

  it("stays custom-mode when Workers AI is bound but the Anima LLM URL is set", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    expect(isAnimaCustomMode()).toBe(true);
    expect(getProviderChain()).toEqual(["local"]);
  });
});

describe("resolveOpenRouterModel", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
    resetOpenRouterCreditFallbackForTests();
  });

  it("defaults to Venice Uncensored", () => {
    delete process.env.ANIMA_OPENROUTER_MODEL_STANDARD;
    delete process.env.ANIMA_OPENROUTER_FREE;
    expect(resolveOpenRouterModel("standard").model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
    );
  });

  it("uses the free model when ANIMA_OPENROUTER_FREE=true", () => {
    process.env.ANIMA_OPENROUTER_FREE = "true";
    delete process.env.ANIMA_OPENROUTER_MODEL_STANDARD;
    delete process.env.ANIMA_OPENROUTER_MODEL_FAMILY;
    expect(resolveOpenRouterModel("standard").model).toBe("minimax/minimax-m2.7:free");
  });

  it("can select a supported OpenRouter family by name", () => {
    process.env.ANIMA_OPENROUTER_MODEL_FAMILY = "deepseek";
    delete process.env.ANIMA_OPENROUTER_MODEL_STANDARD;
    expect(resolveOpenRouterModel("standard").model).toBe("deepseek/deepseek-r1:free");
  });

  it("lets exact OpenRouter model overrides beat family defaults", () => {
    process.env.ANIMA_OPENROUTER_MODEL_FAMILY = "llama";
    process.env.ANIMA_OPENROUTER_MODEL_STANDARD = "custom/provider-model";
    expect(resolveOpenRouterModel("standard").model).toBe("custom/provider-model");
  });
});

describe("getProviderChain", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
  });
  beforeEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
    delete process.env.MINIMAX_API_KEY;
    delete process.env.ANIMA_MINIMAX_API_KEY;
    delete process.env.DEEPSHI_API_KEY;
    delete process.env.ANIMA_DEEPSHI_API_KEY;
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    delete process.env.ANIMA_LOCAL_LLM_FALLBACK;
  });

  it("keeps chain [local] when customOnly even if OpenRouter fallback and key are set", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    expect(preferCustomLlmOnly()).toBe(true);
    expect(allowOpenRouterFallback()).toBe(true);
    expect(getProviderChain()).toEqual(["local"]);
    expect(getProviderChain()).not.toContain("openrouter");
  });

  it("keeps local-only when ANIMA_LLM_PROVIDER is unset (durable default)", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    process.env.MINIMAX_API_KEY = "minimax-test";
    delete process.env.ANIMA_LLM_PROVIDER;
    expect(getProviderChain()).toEqual(["local"]);
    expect(preferCustomLlmOnly()).toBe(true);
  });

  it("appends OpenRouter after local when local fallback is explicitly enabled", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:11434/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_LOCAL_LLM_FALLBACK = "true";
    expect(getProviderChain()).toEqual(["local", "openrouter"]);
  });

  it("does not skip a usable local host when ANIMA_LLM_PROVIDER=minimax", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_LLM_PROVIDER = "minimax";
    process.env.MINIMAX_API_KEY = "minimax-test";
    expect(preferMinimaxOnly()).toBe(true);
    expect(getProviderChain()).toEqual(["local"]);
  });

  it("fails closed when local is unset even if every cloud key is present", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    delete process.env.ANIMA_LLM_PROVIDER;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.MINIMAX_API_KEY = "minimax-test";
    process.env.DEEPSHI_API_KEY = "sk-bf-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    expect(getProviderChain()).toEqual([]);
    expect(allowOpenRouterFallback()).toBe(true);
  });

  it("fails closed when ANIMA_LLM_PROVIDER pins MiniMax or Deepshi and local is missing", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.MINIMAX_API_KEY = "minimax-test";
    process.env.DEEPSHI_API_KEY = "sk-bf-test";
    process.env.ANIMA_LLM_PROVIDER = "minimax";
    expect(getProviderChain()).toEqual([]);
    process.env.ANIMA_LLM_PROVIDER = "deepshi";
    expect(getProviderChain()).toEqual([]);
  });

  it("does not use the 80s free-tier open budget for local-only chat", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    expect(getProviderChain()).toEqual(["local"]);
    expect(isOpenRouterAlreadyFreeTier()).toBe(true);
    expect(usesFreeTierOpenBudget()).toBe(false);
  });

  it("prefers the configured Anima LLM over Workers AI", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    expect(getProviderChain()).toEqual(["local"]);
    expect(allowOpenRouterFallback()).toBe(false);
  });

  it("fails closed on Cloud Run even when OpenRouter and MiniMax keys exist", () => {
    process.env.ANIMA_RUNTIME = "cloudrun";
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.MINIMAX_API_KEY = "minimax-test";
    expect(getProviderChain()).toEqual([]);
  });

  it("does not append OpenRouter after a usable custom host even when ANIMA_OPENROUTER_FALLBACK is truthy", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    expect(preferCustomLlmOnly()).toBe(true);
    expect(allowOpenRouterFallback()).toBe(true);
    expect(getProviderChain()).toEqual(["local"]);
  });

  it("appends OpenRouter after Workers AI when fallback is on and no custom host is set", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    expect(getProviderChain()).toEqual(["workersai", "openrouter"]);
    expect(getProviderChain()[0]).toBe("workersai");
  });

  it("accepts 1|true|yes for ANIMA_OPENROUTER_FALLBACK and ignores other values", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    for (const value of ["1", "true", "yes", "TRUE", "Yes"]) {
      process.env.ANIMA_OPENROUTER_FALLBACK = value;
      expect(allowOpenRouterFallback()).toBe(true);
      expect(getProviderChain()).toEqual(["workersai", "openrouter"]);
    }
    for (const value of ["false", "0", "no", "off", ""]) {
      process.env.ANIMA_OPENROUTER_FALLBACK = value;
      expect(allowOpenRouterFallback()).toBe(false);
      expect(getProviderChain()).toEqual(["workersai"]);
    }
  });

  it("does not append OpenRouter after Workers AI when the key is missing", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    expect(allowOpenRouterFallback()).toBe(true);
    expect(getProviderChain()).toEqual(["workersai"]);
  });

  describe("CloudClient hop (ANIMA_CLOUD_CLIENT_MODE)", () => {
    const CLOUD_KEYS = [
      "ANIMA_CLOUD_CLIENT_MODE",
      "ANIMA_CLOUD_API_KEY",
      "ANIMA_CLOUD_PROVIDER",
      "ANIMA_CLOUD_MODEL",
      "ANIMA_CLOUD_BASE_URL",
    ];

    beforeEach(() => {
      for (const key of CLOUD_KEYS) delete process.env[key];
      delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
      delete process.env.OLLAMA_BASE_URL;
      delete process.env.VLLM_BASE_URL;
      delete process.env.ANIMA_OPENROUTER_FALLBACK;
      process.env.VERCEL = "1";
      setAiBinding({
        run: async () => ({ response: "ok" }),
      });
    });

    afterEach(() => {
      for (const key of CLOUD_KEYS) delete process.env[key];
    });

    it("appends the cloud client after Workers AI when mode is after_workers", () => {
      process.env.ANIMA_CLOUD_CLIENT_MODE = "after_workers";
      process.env.ANIMA_CLOUD_API_KEY = "sk-cloud-test";
      expect(getProviderChain()).toEqual(["workersai", "cloud"]);
    });

    it("keeps OpenRouter last when both hops are enabled", () => {
      process.env.ANIMA_CLOUD_CLIENT_MODE = "after_workers";
      process.env.ANIMA_CLOUD_API_KEY = "sk-cloud-test";
      process.env.OPENROUTER_API_KEY = "sk-or-test";
      process.env.ANIMA_OPENROUTER_FALLBACK = "true";
      expect(getProviderChain()).toEqual(["workersai", "cloud", "openrouter"]);
    });

    it("stays off without a key, in byok mode, or with the mode unset", () => {
      process.env.ANIMA_CLOUD_CLIENT_MODE = "after_workers";
      expect(getProviderChain()).toEqual(["workersai"]);
      process.env.ANIMA_CLOUD_API_KEY = "sk-cloud-test";
      process.env.ANIMA_CLOUD_CLIENT_MODE = "byok";
      expect(getProviderChain()).toEqual(["workersai"]);
      delete process.env.ANIMA_CLOUD_CLIENT_MODE;
      expect(getProviderChain()).toEqual(["workersai"]);
    });

    it("never follows a usable custom host (customOnly stays fail-closed)", () => {
      process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
      process.env.ANIMA_CLOUD_CLIENT_MODE = "after_workers";
      process.env.ANIMA_CLOUD_API_KEY = "sk-cloud-test";
      expect(getProviderChain()).toEqual(["local"]);
    });

    it("never joins the adult chain", () => {
      process.env.ANIMA_CLOUD_CLIENT_MODE = "after_workers";
      process.env.ANIMA_CLOUD_API_KEY = "sk-cloud-test";
      expect(getProviderChain({ adultActive: true })).not.toContain("cloud");
    });
  });
});

describe("resolveLocalModel", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
  });

  it("defaults to the ollama registry lineup", () => {
    delete process.env.ANIMA_LOCAL_LLM_BACKEND;
    expect(resolveLocalModel("standard").model).toBeTruthy();
  });

  it("switches to the vLLM lineup when ANIMA_LOCAL_LLM_BACKEND=vllm", () => {
    process.env.ANIMA_LOCAL_LLM_BACKEND = "vllm";
    expect(resolveLocalModel("standard").model).toBeTruthy();
  });
});

describe("getLlmRoutingStatus", () => {
  const SAVED = { ...process.env };

  beforeEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
    delete process.env.MINIMAX_API_KEY;
    delete process.env.ANIMA_MINIMAX_API_KEY;
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    resetOpenRouterCreditFallbackForTests();
  });

  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
  });

  it("reports ok with brand anima when a local endpoint is configured", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("ok");
    expect(status.preferred).toBe("local");
    expect(status.brand).toBe("anima");
    expect(status.chain).toEqual(["local"]);
    expect(status.customOnly).toBe(true);
    expect(status.openRouterFallback).toBe(false);
    expect(status.note).toMatch(/Self-hosted Anima LLM/i);
  });

  it("reports error and a local-only setup hint when no local endpoint is set on Vercel", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.MINIMAX_API_KEY = "minimax-test";
    process.env.VERCEL = "1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("error");
    expect(status.preferred).toBeNull();
    expect(status.customOnly).toBe(true);
    expect(status.chain).toEqual([]);
    expect(status.localEndpoint.configured).toBe(false);
    expect(status.localEndpoint.model).toBe("anima-chat");
    expect(status.note).toMatch(/ANIMA_LLM_PROVIDER=custom/i);
    expect(status.note).toMatch(/ANIMA_LOCAL_LLM_BASE_URL/i);
    expect(status.note).not.toMatch(/Set MINIMAX_API_KEY|OPENROUTER_API_KEY for OpenRouter/i);
  });

  it("reports error when ANIMA_LOCAL_LLM_BASE_URL points at api.openai.com", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://api.openai.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("error");
    expect(status.preferred).toBeNull();
    expect(status.localEndpoint.configured).toBe(true);
    expect(status.localEndpoint.isCloudFlagship).toBe(true);
    expect(status.localEndpoint.host).toBe("api.openai.com");
    expect(status.note).toMatch(/cloud chat API/i);
    expect(status.note).toMatch(/self-hosted/i);
  });

  it("reports custom-only error instead of OpenRouter when ANIMA_LLM_PROVIDER=custom and local is unset", () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("error");
    expect(status.preferred).toBeNull();
    expect(status.customOnly).toBe(true);
    expect(status.chain).toEqual([]);
    expect(status.note).toMatch(/ANIMA_LLM_PROVIDER=custom/i);
    expect(status.note).toMatch(/OpenRouter will not be used/i);
  });

  it("reports the self-hosted Anima LLM as preferred even when Workers AI is bound", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("ok");
    expect(status.preferred).toBe("local");
    expect(status.brand).toBe("anima");
    expect(status.chain).toEqual(["local"]);
    expect(status.workersai.configured).toBe(true);
    expect(status.openRouterFallback).toBe(false);
    expect(status.note).toMatch(/Self-hosted Anima LLM/i);
    expect(status.note).toMatch(/llm\.anima-protocol\.com/i);
    expect(status.note).not.toMatch(/unused while the Workers AI binding is present/i);
    expect(status.customOnly).toBe(true);
  });

  it("reports customOnly local-only chain even when OpenRouter fallback flag and key are set", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => ({ response: "ok" }),
    });
    const status = getLlmRoutingStatus();
    expect(status.status).toBe("ok");
    expect(status.preferred).toBe("local");
    expect(status.brand).toBe("anima");
    expect(status.customOnly).toBe(true);
    expect(status.openRouterFallback).toBe(true);
    expect(status.chain).toEqual(["local"]);
    expect(status.openrouter.configured).toBe(true);
    expect(status.openrouter.isFreeTier).toBe(true);
    expect(status.note).toMatch(/Self-hosted Anima LLM/i);
    expect(status.note).toMatch(/ANIMA_OPENROUTER_FALLBACK is on but unused/i);
    expect(status.note).not.toMatch(/fallback after local connection failure/i);
  });
});

describe("createChatStreamWithFailover", () => {
  const SAVED = { ...process.env };

  beforeEach(() => {
    process.env = { ...SAVED };
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    delete process.env.MINIMAX_API_KEY;
    delete process.env.ANIMA_MINIMAX_API_KEY;
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    delete process.env.ANIMA_LOCAL_LLM_BACKUP_BASE_URL;
    createMock.mockReset();
    backupCreateMock.mockReset();
    modelsListMock.mockReset();
    resetLocalModelCatalogForTests();
    resetOpenRouterCreditFallbackForTests();
    resetAiBindingForTests();
    resetWorkersAiQuotaSkipForTests();
  });

  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
    resetWorkersAiQuotaSkipForTests();
  });

  it("streams from the local Anima LLM", async () => {
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 8192,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("local");
    expect(result.brand).toBe("anima");
    expect(result.failedOver).toBe(false);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("forwards sampling temperature on the local stream", async () => {
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 8192,
      temperature: 0.85,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({
      stream: true,
      temperature: 0.85,
    });
  });

  it("honors the caller max_tokens cap on the local stream", async () => {
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({
      stream: true,
      max_tokens: 200,
    });
  });

  it("omits keep_alive unless ANIMA_OLLAMA_KEEP_ALIVE is set", async () => {
    delete process.env.ANIMA_OLLAMA_KEEP_ALIVE;
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(createMock.mock.calls[0]?.[0].keep_alive).toBeUndefined();
  });

  it("sends Ollama keep_alive when ANIMA_OLLAMA_KEEP_ALIVE is set", async () => {
    process.env.ANIMA_OLLAMA_KEEP_ALIVE = "30m";
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({
      stream: true,
      keep_alive: "30m",
    });
  });

  it("does not send keep_alive when the backend is vllm", async () => {
    process.env.ANIMA_LOCAL_LLM_BACKEND = "vllm";
    createMock.mockResolvedValueOnce(fakeStream("anima"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(createMock.mock.calls[0]?.[0].keep_alive).toBeUndefined();
  });

  it("clamps a fractional caller max_tokens to at least 1", () => {
    expect(honorCallerMaxTokens(0.7, 8192)).toBe(1);
    expect(honorCallerMaxTokens(1024.9, 8192)).toBe(1024);
    expect(honorCallerMaxTokens(undefined, 8192)).toBe(8192);
  });

  it("passes a 90-token short reply through the Ollama num_predict ceiling", () => {
    expect(localOllamaMaxTokens(90, 8192)).toBe(90);
    expect(localOllamaMaxTokens(1024, 8192)).toBe(200);
    expect(localOllamaMaxTokens(8192, 8192)).toBe(200);
  });

  it("throws a local-only setup error when the self-hosted LLM is missing", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.MINIMAX_API_KEY = "minimax-test";
    process.env.DEEPSHI_API_KEY = "sk-bf-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.VERCEL = "1";

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM/i);

    expect(createMock).not.toHaveBeenCalled();
  });

  it("does not skip the custom LLM after a local auth failure", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    process.env.OPENROUTER_API_KEY = "sk-or-test-key-abcd";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("401 status code (no body)"), { status: 401 }),
    );

    try {
      await createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      });
      throw new Error("expected local auth to reject without OpenRouter");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toMatch(/Anima LLM authentication failed/i);
      expect(message).not.toMatch(/OpenRouter credits/i);
      expect(message).not.toMatch(/also unreachable/i);
    }
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("uses host-neutral recovery guidance for custom local connection failures", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://custom-llm.example.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    process.env.OPENROUTER_API_KEY = "sk-or-test-key-abcd";
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    delete process.env.ANIMA_LLM_PROVIDER;
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("Connection error."), { name: "APIConnectionError" }),
    );

    try {
      await createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      });
      throw new Error("expected local connection to reject without OpenRouter");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).toMatch(/custom-llm\.example\.com/);
      expect(message).toMatch(/Anima LLM connection failed/i);
      expect(message).not.toMatch(/openrouter\.ai\/settings\/credits/i);
      expect(message).not.toMatch(/fly apps restart anima-chat-llm/);
    }
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("does not fail over to OpenRouter when local is unreachable", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    delete process.env.ANIMA_LLM_PROVIDER;
    createMock
      .mockRejectedValueOnce(Object.assign(new Error("Connection error."), { name: "APIConnectionError" }))
      .mockResolvedValueOnce(fakeStream("venice"));

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/Anima LLM connection failed/i);

    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("refuses OpenRouter even when the local URL is missing", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    delete process.env.ANIMA_LLM_PROVIDER;

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM/i);

    expect(createMock).not.toHaveBeenCalled();
  });

  it("throws a clear setup error when base URL is api.openai.com (not a self-hosted LLM)", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://api.openai.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/cloud chat API/i);

    expect(createMock).not.toHaveBeenCalled();
  });

  it("retries the standard-tier model on model-unavailable before giving up", async () => {
    // Distinct tags per tier so the rescue chain has more than one candidate
    // (the default single-model ollama lineup collapses all tiers to one tag).
    process.env.ANIMA_OLLAMA_MODEL_HEAVY = "anima-heavy";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    createMock
      .mockRejectedValueOnce({ status: 404, code: "model_not_found", message: "The model does not exist" })
      .mockResolvedValueOnce(fakeStream("standard"));

    const result = await createChatStreamWithFailover({
      tier: "heavy",
      model: "anima-heavy",
      maxTokens: 8192,
      messages: [{ role: "user", content: "hi" }],
    });

    expect(result.provider).toBe("local");
    expect(result.model).toBe("anima-chat");
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to a model the endpoint actually serves when the configured tag is missing", async () => {
    // The real-world failure: every tier resolves to `anima-chat`, but the
    // host only ever had the base weights pulled — `ollama create` was never
    // run — so the configured tag 404s on every single turn.
    createMock
      .mockRejectedValueOnce({
        status: 404,
        message: "The model `anima-chat` does not exist or you do not have access to it.",
      })
      .mockResolvedValueOnce(fakeStream("recovered"));
    modelsListMock.mockResolvedValueOnce({
      data: [{ id: "nomic-embed-text:latest" }, { id: "qwen2.5:3b" }],
    });

    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 8192,
      messages: [{ role: "user", content: "hi" }],
    });

    expect(result.model).toBe("qwen2.5:3b");
    expect(modelsListMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: "qwen2.5:3b" }),
      expect.objectContaining({ maxRetries: 2 }),
    );
  });

  it("reuses the discovered model on later turns instead of re-earning the 404", async () => {
    createMock
      .mockRejectedValueOnce({ status: 404, message: "model `anima-chat` does not exist" })
      .mockResolvedValueOnce(fakeStream("first"))
      .mockResolvedValueOnce(fakeStream("second"));
    modelsListMock.mockResolvedValueOnce({ data: [{ id: "qwen2.5:3b" }] });

    const req = {
      tier: "standard" as const,
      model: "anima-chat",
      maxTokens: 8192,
      messages: [{ role: "user", content: "hi" }],
    };
    await createChatStreamWithFailover(req);
    const second = await createChatStreamWithFailover(req);

    expect(second.model).toBe("qwen2.5:3b");
    // Three calls total, not four: the second turn skipped the dead tag.
    expect(createMock).toHaveBeenCalledTimes(3);
    expect(createMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ model: "qwen2.5:3b" }),
      expect.objectContaining({ maxRetries: 2 }),
    );
    // And discovery was not repeated either.
    expect(modelsListMock).toHaveBeenCalledTimes(1);
  });

  it("never substitutes an embedding model for chat", async () => {
    createMock.mockRejectedValue({ status: 404, message: "model `anima-chat` does not exist" });
    modelsListMock.mockResolvedValueOnce({
      data: [{ id: "nomic-embed-text:latest" }, { id: "bge-large" }],
    });

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/does not serve a model named "anima-chat"/i);

    // Only the configured tag was tried — no embedding model was ever called.
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("explains the mismatch with the host's real lineup when nothing works", async () => {
    createMock.mockRejectedValue({ status: 404, message: "model not found" });
    modelsListMock.mockResolvedValueOnce({ data: [{ id: "llama3.2:1b" }] });
    createMock.mockRejectedValue({ status: 404, message: "model not found" });

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/llama3\.2:1b/);
  });

  it("still fails clearly when the endpoint lists no models at all", async () => {
    createMock.mockRejectedValue({ status: 404, message: "model `anima-chat` does not exist" });
    modelsListMock.mockRejectedValueOnce(new Error("404 page not found"));

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/reported no models at all/i);
  });

  it("does not retry on a quota/rate-limit error — surfaces it immediately", async () => {
    createMock.mockRejectedValueOnce({ status: 429, message: "rate limited" });

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toBeTruthy();

    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("names the LLM host when the OpenAI SDK only says Connection error.", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const sdkErr = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
      cause: Object.assign(new Error("SSL_ERROR_SYSCALL"), { code: "ECONNRESET" }),
    });
    createMock.mockRejectedValueOnce(sdkErr);

    let thrown: unknown;
    try {
      await createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toMatch(
      /Anima LLM connection failed for host=anima-chat-llm\.fly\.dev model=anima-chat/i,
    );
    expect(message).toMatch(/Connection error/i);
    expect(message).toMatch(/SSL_ERROR_SYSCALL|ECONNRESET/i);
    expect(message).toMatch(/does not fall through to OpenRouter/i);
    expect(message).toContain(LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT);
    expect(message).not.toMatch(/home box|Cloudflare Tunnel|public-v1/i);
  });

  it("keeps the tunnel/home-box recipe only for named-tunnel hosts", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const sdkErr = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
    });
    createMock.mockRejectedValueOnce(sdkErr);

    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(LOCAL_LLM_CONNECTION_FIX_HINT);
  });

  it("surfaces a HUD-safe busy message for Worker subrequest-limit failures", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const sdkErr = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
      cause: new Error("Too many subrequests by single Worker invocation."),
    });
    createMock.mockRejectedValueOnce(sdkErr);

    let thrown: unknown;
    try {
      await createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 8192,
        messages: [{ role: "user", content: "hi" }],
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toBe(LOCAL_LLM_SUBREQUEST_HINT);
    expect(message).not.toMatch(/Too many subrequests/i);
    expect(message).not.toMatch(/home box|Cloudflare Tunnel|public-v1/i);
    expect(message).not.toMatch(/anima-chat-llm\.fly\.dev/i);
    expect(chatCompletionHttpFailure(thrown)).toMatchObject({
      status: 503,
      error: LOCAL_LLM_SUBREQUEST_HINT,
      code: "ai_request_failed",
    });
  });

  it("caps local SDK retries on the generate call so a wedged host cannot fan out", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    createMock.mockResolvedValueOnce(fakeStream("ok"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(createMock).toHaveBeenCalledTimes(1);
    const opts = createMock.mock.calls[0]?.[1] as { maxRetries?: number };
    expect(opts?.maxRetries).toBe(2);
  });

  it("does not hop to OpenRouter when the custom Anima LLM host is unreachable even if fallback is on", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    const sdkErr = Object.assign(new Error("Connection error."), {
      name: "APIConnectionError",
    });
    createMock.mockRejectedValueOnce(sdkErr);
    createMock.mockResolvedValueOnce(fakeStream("openrouter-after-local"));
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/Anima LLM connection failed/i);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed on a busy primary when no backup URL is configured", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    delete process.env.ANIMA_LOCAL_LLM_BACKUP_BASE_URL;
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("model is busy"), { status: 503 }),
    );
    createMock.mockResolvedValueOnce(fakeStream("openrouter-should-not-run"));
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow();
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(backupCreateMock).not.toHaveBeenCalled();
  });

  it("switches to the backup self-hosted URL when the primary times out", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LOCAL_LLM_BACKUP_BASE_URL =
      "https://llm-backup.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    const abortErr = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    createMock.mockRejectedValueOnce(abortErr);
    createMock.mockResolvedValueOnce(fakeStream("openrouter-should-not-run"));
    backupCreateMock.mockResolvedValueOnce(fakeStream("from backup"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("local");
    expect(result.brand).toBe("anima");
    expect(result.failedOver).toBe(true);
    let text = "";
    for await (const chunk of result.stream as AsyncIterable<{
      choices?: Array<{ delta?: { content?: string } }>;
    }>) {
      text += chunk.choices?.[0]?.delta?.content || "";
    }
    expect(text).toBe("from backup");
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(backupCreateMock).toHaveBeenCalledTimes(1);
    expect(getProviderChain()).toEqual(["local"]);
  });

  it("switches to the backup URL when the primary is busy and does not call OpenAI", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LOCAL_LLM_BACKUP_BASE_URL = "https://llm-backup.anima-protocol.com";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENAI_API_KEY = "sk-openai-should-not-be-used";
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("server is busy"), { status: 429 }),
    );
    backupCreateMock.mockResolvedValueOnce(fakeStream("backup-busy"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("local");
    expect(result.failedOver).toBe(true);
    expect(backupCreateMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("does not send an auth failure or a subrequest limit to the backup host", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LOCAL_LLM_BACKUP_BASE_URL =
      "https://llm-backup.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("401 status code (no body)"), { status: 401 }),
    );
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow();
    expect(backupCreateMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledTimes(1);

    createMock.mockReset();
    backupCreateMock.mockReset();
    createMock.mockRejectedValueOnce(new Error("Too many subrequests"));
    createMock.mockResolvedValueOnce(fakeStream("openrouter-should-not-run"));
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow();
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(backupCreateMock).not.toHaveBeenCalled();
  });

  it("does not hop to OpenRouter when local stream-open times out even if fallback is on", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    const abortErr = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    createMock.mockRejectedValueOnce(abortErr);
    createMock.mockResolvedValueOnce(fakeStream("openrouter-after-local"));
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(LOCAL_LLM_TIMEOUT_HINT);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("streams from the Anima LLM even when Workers AI is bound", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    createMock.mockResolvedValueOnce(fakeStream("from anima-chat"));
    const run = vi.fn(async () => ({ response: "from workersai" }));
    setAiBinding({ run });
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 8192,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("local");
    expect(result.brand).toBe("anima");
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    const chunks: Array<{ choices?: Array<{ delta?: { content?: string } }> }> = [];
    for await (const chunk of result.stream) {
      chunks.push(chunk);
    }
    expect(chunks.some((chunk) => chunk.choices?.[0]?.delta?.content === "from anima-chat")).toBe(true);
  });

  it("surfaces a clear DeepSeek error when Workers AI run fails", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    setAiBinding({
      run: async () => {
        throw new Error("3006 inference failed");
      },
    });
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/Workers AI chat failed: 3006 inference failed/);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("surfaces the Workers AI 4006 free-quota hint instead of a generic DeepSeek wrap", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    setAiBinding({
      run: async () => {
        throw new Error(
          "4006: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if",
        );
      },
    });
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(
      /Workers AI daily free quota exhausted — enable Workers Paid or temporarily allow OpenRouter failover/,
    );
    expect(createMock).not.toHaveBeenCalled();
  });

  it("hops to free-tier OpenRouter when Workers AI returns neuron quota 4006", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => {
        throw Object.assign(
          new Error("4006: You have used up your daily free allocation of 10,000 neurons"),
          { code: 4006 },
        );
      },
    });
    createMock.mockResolvedValueOnce(fakeStream("openrouter-free"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.brand).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(result.model).toBe("minimax/minimax-m2.7:free");
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("hops to OpenRouter when Workers AI returns a 4006 error object at stream open", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => ({
        success: false,
        errors: [
          {
            code: 4006,
            message: "You have used up your daily free allocation of 10,000 neurons",
          },
        ],
      }),
    });
    createMock.mockResolvedValueOnce(fakeStream("openrouter-object"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("hops to OpenRouter when Workers AI streams a 4006 SSE error after run() returns", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    const encoder = new TextEncoder();
    setAiBinding({
      run: async () =>
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"success":false,"errors":[{"code":4006,"message":"You have used up your daily free allocation of 10,000 neurons"}]}\n\n',
              ),
            );
            controller.close();
          },
        }),
    });
    createMock.mockResolvedValueOnce(fakeStream("openrouter-sse"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(result.model).toBe("minimax/minimax-m2.7:free");
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("hops to OpenRouter when Workers AI returns a 429 Response with 4006", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [
              {
                code: 4006,
                message: "You have used up your daily free allocation of 10,000 neurons",
              },
            ],
          }),
          { status: 429 },
        ),
    });
    createMock.mockResolvedValueOnce(fakeStream("openrouter-429"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("cascades to the next OpenRouter :free model when the first stream 429s on first chunk", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => {
        throw Object.assign(
          new Error("4006: You have used up your daily free allocation of 10,000 neurons"),
          { code: 4006 },
        );
      },
    });
    createMock.mockResolvedValueOnce({
      async *[Symbol.asyncIterator]() {
        throw Object.assign(new Error("Request failed with status code 429"), {
          status: 429,
        });
      },
    });
    createMock.mockResolvedValueOnce(fakeStream("openrouter-m3"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(result.model).toBe("minimax/minimax-m3:free");
    expect(createMock).toHaveBeenCalledTimes(2);
    const chunks: Array<{ choices?: Array<{ delta?: { content?: string } }> }> = [];
    for await (const chunk of result.stream) {
      chunks.push(chunk);
    }
    expect(chunks.some((chunk) => chunk.choices?.[0]?.delta?.content === "openrouter-m3")).toBe(
      true,
    );
  });

  it("skips Workers AI on the next turn after isolate 4006 so OpenRouter is first", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    let workersAiRuns = 0;
    setAiBinding({
      run: async () => {
        workersAiRuns += 1;
        throw Object.assign(
          new Error("4006: You have used up your daily free allocation of 10,000 neurons"),
          { code: 4006 },
        );
      },
    });
    createMock.mockResolvedValueOnce(fakeStream("hop-1"));
    createMock.mockResolvedValueOnce(fakeStream("hop-2"));
    await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "first" }],
    });
    const second = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "second" }],
    });
    expect(workersAiRuns).toBe(1);
    expect(second.provider).toBe("openrouter");
    expect(second.failedOver).toBe(true);
    expect(createMock).toHaveBeenCalledTimes(2);
  });
});

describe("createChatCompletionWithFailover", () => {
  const SAVED = { ...process.env };

  beforeEach(() => {
    process.env = { ...SAVED };
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    delete process.env.MINIMAX_API_KEY;
    delete process.env.ANIMA_MINIMAX_API_KEY;
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    createMock.mockReset();
    modelsListMock.mockReset();
    resetLocalModelCatalogForTests();
    resetOpenRouterCreditFallbackForTests();
    resetAiBindingForTests();
    resetWorkersAiQuotaSkipForTests();
  });

  afterEach(() => {
    process.env = { ...SAVED };
    resetWorkersAiQuotaSkipForTests();
    resetAiBindingForTests();
  });

  it("returns a completion from the local Anima LLM", async () => {
    createMock.mockResolvedValueOnce(fakeCompletion("anima reply"));
    const result = await createChatCompletionWithFailover({
      tier: "standard",
      maxTokens: 1024,
      messages: [{ role: "system", content: "You are Serenity." }],
    });
    expect(result.content).toBe("anima reply");
    expect(result.provider).toBe("local");
    expect(result.brand).toBe("anima");
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 200 });
  });

  it("caps the local completion at the Ollama num_predict ceiling", async () => {
    createMock.mockResolvedValueOnce(fakeCompletion("anima reply"));
    await createChatCompletionWithFailover({
      tier: "standard",
      maxTokens: 1024,
      messages: [{ role: "system", content: "You are Serenity." }],
    });
    expect(createMock.mock.calls[0]?.[0]).toMatchObject({
      max_tokens: 200,
    });
  });

  it("refuses OpenRouter and MiniMax for non-streaming completions when local is unset", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test-key-abcd";
    process.env.MINIMAX_API_KEY = "minimax-test";
    process.env.ANIMA_OPENROUTER_FREE = "true";

    await expect(
      createChatCompletionWithFailover({
        tier: "standard",
        maxTokens: 1024,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(/ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM/i);

    expect(createMock).not.toHaveBeenCalled();
  });

  it("completes via the Anima LLM even when Workers AI is bound", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    createMock.mockResolvedValueOnce(fakeCompletion("anima-chat reply"));
    const run = vi.fn(async () => ({ response: "workersai reply" }));
    setAiBinding({ run });
    const result = await createChatCompletionWithFailover({
      tier: "standard",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.content).toBe("anima-chat reply");
    expect(result.provider).toBe("local");
    expect(result.brand).toBe("anima");
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("completes via OpenRouter after Workers AI neuron quota 4006", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    setAiBinding({
      run: async () => ({
        success: false,
        errors: [
          {
            code: 4006,
            message: "You have used up your daily free allocation of 10,000 neurons",
          },
        ],
      }),
    });
    createMock.mockResolvedValueOnce(fakeCompletion("openrouter reply"));
    const result = await createChatCompletionWithFailover({
      tier: "standard",
      maxTokens: 1024,
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.content).toBe("openrouter reply");
    expect(result.provider).toBe("openrouter");
    expect(result.failedOver).toBe(true);
    expect(result.model).toBe("minimax/minimax-m2.7:free");
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("does not hop to OpenRouter when local times out even if fallback is enabled", async () => {
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    const abortErr = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    createMock.mockRejectedValueOnce(abortErr).mockResolvedValueOnce(fakeCompletion("openrouter reply"));
    await expect(
      createChatCompletionWithFailover({
        tier: "standard",
        maxTokens: 256,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(LOCAL_LLM_TIMEOUT_HINT);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("surfaces a local timeout as-is when there is no next provider", async () => {
    const abortErr = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    createMock.mockRejectedValueOnce(abortErr);
    await expect(
      createChatCompletionWithFailover({
        tier: "standard",
        maxTokens: 256,
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow(LOCAL_LLM_TIMEOUT_HINT);
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});

describe("probeLlmProviders", () => {
  const SAVED = { ...process.env };

  beforeEach(() => {
    process.env = { ...SAVED };
    delete process.env.MINIMAX_API_KEY;
    delete process.env.ANIMA_MINIMAX_API_KEY;
    delete process.env.ANIMA_OPENROUTER_FALLBACK;
    createMock.mockReset();
    modelsListMock.mockReset();
    resetLocalModelCatalogForTests();
    resetOpenRouterCreditFallbackForTests();
    resetAiBindingForTests();
  });

  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
  });

  it("reports not configured when there is no local endpoint", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    process.env.VERCEL = "1";
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ provider: "local", configured: false, ok: false });
    expect(probes[0].message).toMatch(/ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM/i);
    expect(probes[0].message).not.toMatch(/Set OPENROUTER_API_KEY|MINIMAX_API_KEY/i);
  });

  it("probes the local endpoint with a tiny completion", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:8000/v1";
    createMock.mockResolvedValueOnce(fakeCompletion("ok"));
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ provider: "local", configured: true, ok: true });
  });

  it("reports errorKind=connection with host + fix hint when the host is unreachable", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("Connection error."), { name: "APIConnectionError" }),
    );
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      provider: "local",
      configured: true,
      ok: false,
      errorKind: "connection",
      hint: LOCAL_LLM_PUBLIC_HOST_UNREACHABLE_HINT,
    });
    expect(probes[0]?.message).toMatch(/host=anima-chat-llm\.fly\.dev/i);
    expect(probes[0]?.message).toMatch(/model=anima-chat/i);
    expect(probes[0]?.message).not.toMatch(/home box|Cloudflare Tunnel/i);
  });

  it("reports errorKind=busy without tunnel copy when the Worker hits the subrequest cap", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://anima-chat-llm.fly.dev/v1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("Connection error."), {
        name: "APIConnectionError",
        cause: new Error("Too many subrequests by single Worker invocation."),
      }),
    );
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      provider: "local",
      configured: true,
      ok: false,
      errorKind: "busy",
      hint: LOCAL_LLM_SUBREQUEST_HINT,
      message: LOCAL_LLM_SUBREQUEST_HINT,
    });
    expect(probes[0]?.message).not.toMatch(/Too many subrequests|home box|Cloudflare Tunnel/i);
  });

  it("does not probe OpenRouter when local is unset even if a key is present", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test-key-abcd";

    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      provider: "local",
      configured: false,
      ok: false,
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("probes the custom Anima LLM instead of Workers AI when the host is configured", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    createMock.mockResolvedValueOnce(fakeCompletion("ok"));
    const run = vi.fn(async () => ({ response: "ok" }));
    setAiBinding({ run });
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      provider: "local",
      configured: true,
      ok: true,
    });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("does not probe OpenRouter when customOnly even if fallback and key are set", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    createMock.mockResolvedValueOnce(fakeCompletion("ok"));
    const probes = await probeLlmProviders();
    expect(probes.map((p) => p.provider)).toEqual(["local"]);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("classifies a Workers AI 4006 probe as quota with the free-quota hint", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    setAiBinding({
      run: async () => {
        throw Object.assign(
          new Error(
            "4006: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if",
          ),
          { code: 4006 },
        );
      },
    });
    const probes = await probeLlmProviders();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      provider: "workersai",
      configured: true,
      ok: false,
      errorKind: "quota",
      message: expect.stringMatching(/Workers AI daily free quota exhausted/),
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("probes native Ollama with /api/ps and does not generate", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.ANIMA_OLLAMA_NATIVE_CHAT = "1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "qwen2.5:0.5b";
    delete process.env.ANIMA_LOCAL_LLM_BACKEND;
    delete process.env.VERCEL;
    const urls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(
        JSON.stringify({ models: [{ name: "qwen2.5:0.5b" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const probes = await probeLlmProviders();
      expect(createMock).not.toHaveBeenCalled();
      expect(urls.some((url) => url.endsWith("/api/chat"))).toBe(false);
      expect(urls.some((url) => url.endsWith("/api/ps"))).toBe(true);
      expect(probes[0]).toMatchObject({
        provider: "local",
        configured: true,
        ok: true,
        model: "qwen2.5:0.5b",
        configuredModel: "qwen2.5:0.5b",
        availableModels: ["qwen2.5:0.5b"],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to a tiny generate when /api/ps and /api/tags both return 404", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.ANIMA_OLLAMA_NATIVE_CHAT = "1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "qwen2.5:0.5b";
    process.env.ANIMA_OLLAMA_MODEL_LIGHT = "qwen2.5:0.5b";
    process.env.ANIMA_OLLAMA_MODEL_HEAVY = "qwen2.5:0.5b";
    delete process.env.ANIMA_LOCAL_LLM_BACKEND;
    delete process.env.VERCEL;
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ error: { message: "not found" } }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    createMock.mockResolvedValueOnce(fakeCompletion("ok"));
    modelsListMock.mockResolvedValueOnce({ data: [{ id: "qwen2.5:0.5b" }] });
    try {
      const probes = await probeLlmProviders();
      expect(urls.some((url) => url.endsWith("/api/ps"))).toBe(true);
      expect(urls.some((url) => url.endsWith("/api/tags"))).toBe(true);
      expect(createMock).toHaveBeenCalledTimes(1);
      const body = createMock.mock.calls[0]?.[0] as { max_tokens?: number; messages?: Array<{ content?: string }> };
      expect(body.max_tokens).toBeGreaterThan(0);
      expect(body.max_tokens).toBeLessThanOrEqual(16);
      expect(body.messages?.[0]?.content).toBe("Reply with the single word: ok");
      expect(probes[0]).toMatchObject({
        provider: "local",
        configured: true,
        ok: true,
        model: "qwen2.5:0.5b",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses another listed model when the configured tag is missing from /api/ps", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.ANIMA_OLLAMA_NATIVE_CHAT = "1";
    process.env.ANIMA_OLLAMA_MODEL_STANDARD = "anima-chat";
    process.env.ANIMA_OLLAMA_MODEL_LIGHT = "anima-chat";
    process.env.ANIMA_OLLAMA_MODEL_HEAVY = "anima-chat";
    delete process.env.ANIMA_LOCAL_LLM_BACKEND;
    delete process.env.VERCEL;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ models: [{ name: "qwen2.5:3b" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    modelsListMock.mockResolvedValue({ data: [{ id: "qwen2.5:3b" }] });
    try {
      const probes = await probeLlmProviders();
      expect(createMock).not.toHaveBeenCalled();
      expect(probes[0]).toMatchObject({
        provider: "local",
        configured: true,
        ok: true,
        model: "qwen2.5:3b",
        configuredModel: "anima-chat",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("chatCompletionHttpFailure", () => {
  it("maps local Ollama setup hints to 503 llm_not_configured", () => {
    const failure = chatCompletionHttpFailure(
      new Error(
        "ANIMA_LLM_PROVIDER=custom requires a self-hosted Anima LLM. On local Node: install Ollama",
      ),
    );
    expect(failure).toEqual({
      status: 503,
      error: expect.stringMatching(/ANIMA_LLM_PROVIDER=custom/),
      code: "llm_not_configured",
    });
  });

  it("keeps a generic provider failure as 502 with the enriched message", () => {
    expect(chatCompletionHttpFailure(new Error("connection refused"))).toEqual({
      status: 502,
      error: "connection refused",
      code: "ai_request_failed",
    });
  });

  it("maps abort / timeout to the signed-in chat took-too-long hint", () => {
    const failure = chatCompletionHttpFailure(new Error("Request was aborted."));
    expect(failure.status).toBe(502);
    expect(failure.code).toBe("ai_timeout");
    expect(failure.error).toMatch(/took too long/i);
  });

  it("uses the local-only timeout hint when the chain is customOnly", () => {
    const previous = process.env.ANIMA_LOCAL_LLM_BASE_URL;
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "http://localhost:11434/v1";
    try {
      expect(chatCompletionHttpFailure(new Error("Request was aborted."))).toEqual({
        status: 502,
        error: LOCAL_LLM_TIMEOUT_HINT,
        code: "ai_timeout",
      });
    } finally {
      if (previous === undefined) delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
      else process.env.ANIMA_LOCAL_LLM_BASE_URL = previous;
    }
  });
});

describe("adult mode OpenRouter Venice routing", () => {
  const SAVED = { ...process.env };
  afterEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
    createMock.mockReset();
  });
  beforeEach(() => {
    process.env = { ...SAVED };
    resetAiBindingForTests();
    createMock.mockReset();
    delete process.env.ANIMA_ADULT_MODEL;
    delete process.env.ANIMA_ADULT_MODEL_FALLBACKS;
    delete process.env.ANIMA_ADULT_LOCAL_MODEL;
    delete process.env.ANIMA_OLLAMA_MODEL_ADULT;
  });

  it("defaults to Venice Uncensored :free and ignores the general free-tier flag", () => {
    process.env.ANIMA_OPENROUTER_FREE = "true";
    process.env.ANIMA_OPENROUTER_MODEL_STANDARD = "minimax/minimax-m2.7:free";
    expect(resolveAdultOpenRouterModel("standard").model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    );
    expect(resolveAdultOpenRouterModels("standard").map((m) => m.model)).toEqual([
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    ]);
  });

  it("honors ANIMA_ADULT_MODEL and ANIMA_ADULT_MODEL_FALLBACKS", () => {
    process.env.ANIMA_ADULT_MODEL = "cognitivecomputations/dolphin-mistral-24b-venice-edition:free";
    process.env.ANIMA_ADULT_MODEL_FALLBACKS = "some-org/other-uncensored:free";
    expect(resolveAdultOpenRouterModels("standard").map((m) => m.model)).toEqual([
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
      "some-org/other-uncensored:free",
    ]);
  });

  it("uses OpenRouter then local for adult turns, never Workers AI", () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    setAiBinding({ run: async () => ({ response: "ok" }) });
    expect(getProviderChain()).toEqual(["local"]);
    expect(getProviderChain({ adultActive: true })).toEqual(["openrouter", "local"]);
    expect(getProviderChain({ adultActive: true })).not.toContain("workersai");
    expect(adultChatRouteAvailable()).toBe(true);
    expect(resolveLocalModel("standard", { adultActive: true }).model).toBe(
      "anima-uncensored",
    );
  });

  it("allows a local-only adult route when no OpenRouter key is set", () => {
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    setAiBinding({ run: async () => ({ response: "ok" }) });
    expect(getProviderChain({ adultActive: true })).toEqual(["local"]);
    expect(adultChatRouteAvailable()).toBe(true);
  });

  it("fails closed when adultActive and neither OpenRouter nor a local host is configured", () => {
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    setAiBinding({ run: async () => ({ response: "ok" }) });
    expect(getProviderChain({ adultActive: true })).toEqual([]);
    expect(adultChatRouteAvailable()).toBe(false);
    expect(adultRouteUnavailableError().message).toBe(ADULT_ROUTE_UNAVAILABLE);
  });

  it("streams Venice Uncensored :free for adult turns and does not hop to Gemma or MiniMax", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_OPENROUTER_FREE = "true";
    process.env.ANIMA_OPENROUTER_FALLBACK = "true";
    setAiBinding({ run: async () => ({ response: "from workersai" }) });
    createMock.mockResolvedValueOnce(fakeStream("venice-free"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
      adultActive: true,
    });
    expect(result.provider).toBe("openrouter");
    expect(result.model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    );
    expect(createMock).toHaveBeenCalledTimes(1);
    const body = createMock.mock.calls[0][0];
    expect(body.model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    );
  });

  it("hops to ANIMA_ADULT_MODEL_FALLBACKS when the primary adult model is unavailable", async () => {
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.ANIMA_ADULT_MODEL = "cognitivecomputations/dolphin-mistral-24b-venice-edition:free";
    process.env.ANIMA_ADULT_MODEL_FALLBACKS = "some-org/other-uncensored:free";
    setAiBinding({ run: async () => ({ response: "from workersai" }) });
    createMock.mockRejectedValueOnce(
      Object.assign(new Error("No endpoints available"), { status: 404 }),
    );
    createMock.mockResolvedValueOnce(fakeStream("fallback-free"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
      adultActive: true,
    });
    expect(result.provider).toBe("openrouter");
    expect(result.model).toBe("some-org/other-uncensored:free");
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[0][0].model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    );
    expect(createMock.mock.calls[1][0].model).toBe("some-org/other-uncensored:free");
    const used = createMock.mock.calls.map((c) => c[0].model);
    expect(used).not.toContain("minimax/minimax-m2.7:free");
    expect(used).not.toContain("google/gemma-4-26b-a4b-it:free");
  });

  it("hops to the self-hosted uncensored model when OpenRouter adult routing fails", async () => {
    process.env.ANIMA_LOCAL_LLM_BASE_URL = "https://llm.anima-protocol.com/v1";
    process.env.ANIMA_LLM_PROVIDER = "custom";
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    process.env.VERCEL = "1";
    setAiBinding({ run: async () => ({ response: "from workersai" }) });
    createMock
      .mockRejectedValueOnce(Object.assign(new Error("No endpoints available"), { status: 404 }))
      .mockResolvedValueOnce(fakeStream("from-local-uncensored"));
    const result = await createChatStreamWithFailover({
      tier: "standard",
      model: "anima-chat",
      maxTokens: 32,
      messages: [{ role: "user", content: "hello" }],
      adultActive: true,
    });
    expect(result.provider).toBe("local");
    expect(result.model).toBe("anima-uncensored");
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[0][0].model).toBe(
      "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
    );
    expect(createMock.mock.calls[1][0].model).toBe("anima-uncensored");
  });

  it("throws a clear error for adult turns when no OpenRouter key and no local host exist", async () => {
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ANIMA_OPENROUTER_API_KEY;
    delete process.env.OPEN_ROUTER_API_KEY;
    delete process.env.ANIMA_LOCAL_LLM_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.VLLM_BASE_URL;
    process.env.VERCEL = "1";
    setAiBinding({ run: async () => ({ response: "from workersai" }) });
    await expect(
      createChatStreamWithFailover({
        tier: "standard",
        model: "anima-chat",
        maxTokens: 32,
        messages: [{ role: "user", content: "hello" }],
        adultActive: true,
      }),
    ).rejects.toMatchObject({ code: "adult_route_unavailable", message: ADULT_ROUTE_UNAVAILABLE });
    expect(createMock).not.toHaveBeenCalled();
  });
});

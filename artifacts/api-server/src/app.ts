declare const require: (moduleName: string) => any;

type Express = any;
type Request = any;
type Response = any;
type NextFunction = any;

const express: any = require("express");

import { runWithDbRequestScope } from "@workspace/db";
import {
  chatCompletionHttpFailure,
  createChatCompletionWithFailover,
} from "./lib/llmFailover";
import { combineAbortSignals, llmAiChatOpenTimeoutMs, openStreamAbort } from "./lib/chatTimeouts";
import { tryBeginCompanionLlmTurn } from "./lib/sidecarLlm";
import { acquireLocalLlmBackground } from "./lib/localLlmSlot";
import { createRateLimit } from "./lib/rateLimit";
import { isAllowedCorsOrigin } from "./lib/corsPolicy";
import {
  AI_CHAT_RATE_LIMIT_MAX,
  AI_CHAT_RATE_LIMIT_WINDOW_MS,
  aiChatHasSessionCredential,
  aiChatProbeAuthorized,
  aiChatRequiresCredential,
} from "./lib/aiChatGate";
import { getAuth } from "@clerk/express";
import { visibleAssistantReply } from "./lib/visibleAssistantReply";
import { syncCloudflareRuntimeEnvMiddleware } from "./lib/cloudflareEnv";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
} from "./middlewares/clerkProxyMiddleware";
import { safeClerkMiddleware } from "./middlewares/clerkAuthFallback";
import clerkWebhookRouter from "./webhooks/clerk";
import stripeWebhookRouter from "./webhooks/stripe";
import healthRouter from "./routes/health";
import cspReportRouter from "./routes/cspReport";
import { securityHeadersMiddleware } from "./lib/securityHeaders";
import botBridgeWebhookRouter from "./webhooks/botBridge";
import router from "./routes";
import { logger } from "./lib/logger";
import { classifyDbError } from "./lib/dbErrors";
import { isStoreApiPath } from "./lib/workerApiGuard";
import {
  isUnhandledConfigError,
  SERVER_MISCONFIGURED_MESSAGE,
} from "./lib/configErrors";

const app: Express = express();

const corsMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const origin = req.headers.origin;
  res.setHeader("Vary", "Origin");
  if (typeof origin === "string" && isAllowedCorsOrigin(origin, req.headers.host)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization",
  );
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  );
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
};
// Vercel (and most hosts) terminate TLS in front of the function. Without this,
// req.ip is the proxy hop and every visitor shares one rate-limit bucket —
// which surfaces as "Too many requests" after a single chat send.
app.set("trust proxy", 1);

// HSTS, nosniff, Referrer-Policy, X-Frame-Options and a locked-down CSP on
// every API response (security audit 2026-11-14, H2). The Clerk proxy only
// gets the transport headers. See lib/securityHeaders.ts.
app.use(securityHeadersMiddleware);

// Re-apply Worker secrets onto process.env on every request. cloudflare:node
// may snapshot or reset process.env after fetch() mirroring; Clerk/DB readers
// then see empty keys and 503 "API is misconfigured".
app.use(syncCloudflareRuntimeEnvMiddleware());

// Open a new database request scope. Cloudflare Workers bind every socket to
// the request context that created it, so a Postgres client cached at module
// scope cannot be reused — or closed — by a later request. Without this, the
// second request on a warm isolate fails with "Cannot perform I/O on behalf of
// a different request" (or hangs until the 20s Worker timeout), which the UI
// reports as "the database could not be reached". Must run before any route
// that touches the database, including /api/healthz/db.
app.use((_req, _res, next) => {
  // ALS.run must wrap next() so async store/chat handlers keep this
  // request's Postgres client. Passing `next` directly is the same call,
  // but the arrow makes the lifetime explicit. A no-op stub here (c7c6c1e)
  // reused the previous request's Hyperdrive socket and hung authed
  // /api/store lists until the 20s Worker wall timeout.
  runWithDbRequestScope(() => next());
});

// Clerk Frontend API proxy — must be mounted before the body parsers because it
// streams raw request bytes. It self-guards and is only active in production /
// pk_live; otherwise it returns a deterministic 503. Keys are read per request.
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

// CSP report-only violations (own parser: application/csp-report bodies).
app.use("/api", cspReportRouter);

// Webhook route needs the raw request body for svix signature verification, so
// it must be mounted before the JSON body parser.
app.use("/api/webhooks", clerkWebhookRouter);
// Stripe webhook: raw body for signature verification (see webhooks/stripe.ts).
app.use("/api/webhooks", stripeWebhookRouter);
// Grok Bot → Anima bridge: HMAC over the raw body, behind ANIMA_BOT_BRIDGE
// (off by default; 503 bridge_disabled). See webhooks/botBridge.ts.
app.use("/api/webhooks/bot-bridge", botBridgeWebhookRouter);

app.use(corsMiddleware);
// Limit raised to accommodate base64 image data URLs (e.g. avatar AI edit,
// which posts the source image inline). Individual routes enforce their own
// byte caps on the decoded buffer.
// 140 MB fits a 100 MB file as base64 JSON (~134 MB) plus fields.
// Hands-free turn-end checks carry a short transcript tail: a small parser
// runs first, so the 140 MB limit below never applies to them.
app.use("/api/chat/turn-end", express.json({ limit: "16kb" }));
app.use(express.json({ limit: "140mb" }));
app.use(express.urlencoded({ extended: true, limit: "140mb" }));

// Health mounts before Clerk. `/api/healthz` (liveness) stays public so
// platform startup probes can tell service availability from auth problems;
// the detailed diagnostics and live `?probe=1` calls need the ops bearer
// (see routes/health.ts).
app.use("/api", healthRouter);
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

const aiChatRateLimit = createRateLimit({
  name: "ai-chat",
  max: AI_CHAT_RATE_LIMIT_MAX,
  windowMs: AI_CHAT_RATE_LIMIT_WINDOW_MS,
  identity: "ip",
});

// Operator chat probe. Same provider chain as signed-in chat. In production
// a signed-in Clerk user or ANIMA_AI_CHAT_PROBE_KEY is required so the open
// internet cannot queue the single Ollama slot. `/api/healthz/llm?probe=1`
// is ops-bearer only and does not use this route. Local Node stays open.
app.post("/api/ai/chat", async (req: Request, res: Response) => {
  if (aiChatRequiresCredential()) {
    const probeOk = aiChatProbeAuthorized(req);
    if (!probeOk) {
      if (!aiChatHasSessionCredential(req)) {
        res.status(401).json({ error: "Unauthorized", code: "ai_chat_unauthorized" });
        return;
      }
      const userId = await new Promise<string | null>((resolve) => {
        safeClerkMiddleware()(req, res, () => {
          if (res.headersSent) {
            resolve(null);
            return;
          }
          try {
            resolve(getAuth(req).userId ?? null);
          } catch {
            resolve(null);
          }
        });
      });
      if (res.headersSent) return;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized", code: "ai_chat_unauthorized" });
        return;
      }
    }
  }

  await new Promise<void>((resolve) => {
    aiChatRateLimit(req, res, () => resolve());
  });
  if (res.headersSent) return;

  const releaseSlot = tryBeginCompanionLlmTurn();
  if (!releaseSlot) {
    res.status(429).json({
      error: "The companion is using the model. Try again in a moment.",
      code: "llm_busy",
    });
    return;
  }
  const background = await acquireLocalLlmBackground("ai-chat", {
    job: "ai-chat",
    ledgerOnly: true,
  });
  if (!background) {
    releaseSlot();
    res.status(429).json({
      error: "The companion is using the model. Try again in a moment.",
      code: "llm_busy",
    });
    return;
  }

  const { prompt, messages } = req.body ?? {};
  const chatMessages = Array.isArray(messages)
    ? messages
    : [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: prompt ?? "Hello!" },
      ];
  // Under the Worker ~20s wall so a hung Fly/Ollama generate returns JSON
  // `ai_timeout` instead of a 0-byte cut. ANIMA_LLM_OPEN_TIMEOUT_MS is a
  // test/ops override, still capped at LLM_OPEN_TIMEOUT_AI_CHAT_MS.
  const open = openStreamAbort(llmAiChatOpenTimeoutMs());
  try {
    const result = await createChatCompletionWithFailover({
      tier: "standard",
      maxTokens: 256,
      messages: chatMessages,
      signal: combineAbortSignals(open.signal, background.signal),
    });
    const content = visibleAssistantReply(result.content);
    if (!String(content).trim()) {
      throw new Error("The companion returned an empty reply. Please try again.");
    }
    res.json({
      response: content,
      provider: result.provider,
      model: result.model,
      failed_over: result.failedOver,
    });
  } catch (err) {
    logger.error({ err }, "Chat LLM request failed");
    const failure = chatCompletionHttpFailure(err);
    res.status(failure.status).json({
      error: failure.error,
      code: failure.code,
    });
  } finally {
    open.cancel();
    releaseSlot();
    await background.release();
  }
});

// Verify Clerk JWTs before hitting any protected routes; populates req.auth for
// the @clerk/express helpers used downstream. Wrapped so a bad/missing
// CLERK_PUBLISHABLE_KEY cannot 500 every character/store request.
app.use(safeClerkMiddleware());

// Application API routes (store, chat, openai, storage, admin, character image,
// battle models, elevenlabs, placeholder image).
app.use("/api", router);

// Global error handler — prevents an unhandled error from wedging the process.
app.use(
  (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, "Unhandled API error");
    if (!res.headersSent) {
      const message =
        err instanceof Error ? err.message : "Internal server error";
      const payloadTooLarge =
        (err &&
          typeof err === "object" &&
          ("status" in err || "statusCode" in err || "type" in err) &&
          ((err as { status?: number }).status === 413 ||
            (err as { statusCode?: number }).statusCode === 413 ||
            (err as { type?: string }).type === "entity.too.large")) ||
        /entity too large|request entity too large/i.test(message);
      if (payloadTooLarge) {
        res.status(413).json({
          error: "That image is too large. Try a smaller photo.",
          code: "payload_too_large",
        });
        return;
      }
      const dbInfo = classifyDbError(err);
      const isConfig = isUnhandledConfigError(message);
      const store = isStoreApiPath(req.path || req.originalUrl || "");
      // Dead Hyperdrive / isolate throws on /api/store must be JSON 503 so
      // the Character library can show the bundled roster — never HTML 1101.
      if (dbInfo.isDbError || store) {
        res.status(503).json({
          error: dbInfo.isDbError
            ? dbInfo.safeMessage
            : "The companion store is temporarily unavailable.",
          // Report the real verdict. Previously a non-database failure on a
          // store path was sent as reason 'unavailable' -- a DbErrorReason --
          // so the UI told users the database was down whenever any store
          // route threw. dbError is the explicit signal clients read; reason
          // stays for older clients and is now honest ('internal' when the
          // database was not involved).
          dbError: dbInfo.isDbError,
          reason: dbInfo.reason,
          code: dbInfo.code ?? (store ? "store_unavailable" : "database_unavailable"),
        });
        return;
      }
      res.status(isConfig ? 503 : 500).json({
        error: isConfig ? SERVER_MISCONFIGURED_MESSAGE : "Internal server error",
      });
    }
  },
);

export default app;
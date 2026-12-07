/// <reference lib="dom" />

import "./lib/cloudflareEnvBootstrap";
import { httpServerHandler } from "cloudflare:node";
import { env as importableWorkerEnv } from "cloudflare:workers";
import { runWithDbRequestScope } from "@workspace/db";
import app from "./app";
import {
  applyCloudflareRequestEnv,
  bindImportableEnv,
} from "./lib/cloudflareEnv";
import { handleClerkCnameGateway, isClerkCnameRequestHost } from "./lib/clerkCnameGateway";
import { fetchAssetsRejectingSpaHtml } from "./lib/spaAssetFallback";
import {
  fetchApiThroughExpress,
  isWorkerApiPath,
  jsonApiErrorResponse,
} from "./lib/workerApiGuard";
import { apexRedirectForWww } from "./lib/wwwHostRedirect";
import { collapseClerkProxyPathname } from "./middlewares/clerkProxyHosts";
import {
  httpsRedirectFor,
  securityHeaderKindForPath,
  withSecurityHeaders,
} from "./lib/securityHeaders";
import { setAiBinding } from "./lib/aiBinding";
import { setAssetsBinding } from "./lib/assetsBinding";
import {
  clearWorkerWaitUntil,
  registerWorkerWaitUntil,
} from "./lib/workerBackground";

export { LocalLlmSlot } from "./lib/localLlmSlotDo";
export { UserRateLimiter } from "./lib/usage/userRateLimiterDo";

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  HYPERDRIVE?: { connectionString?: string };
  AI?: { run: (model: string, options: Record<string, unknown>) => Promise<unknown> };
  [key: string]: unknown;
}

bindImportableEnv(importableWorkerEnv);

const WORKER_API_PORT = 8080;
app.listen(WORKER_API_PORT);

const expressHandler = httpServerHandler({ port: WORKER_API_PORT });

/** wrangler.jsonc triggers.crons entry that runs the dream layer. */
const DREAM_CRON = "0,15,30,45 * * * *";
/** wrangler.jsonc triggers.crons entry that compiles CharacterJournal chronicles. */
const CHRONICLES_CRON = "15 0,3,6,9,12,15,18,21 * * *";

/**
 * Run one cron job inside a fresh DB request scope, so it opens its own
 * Postgres client instead of a socket owned by another invocation.
 */
function runCronJob(job: () => Promise<void>): Promise<void> {
  return runWithDbRequestScope(job);
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    let url = new URL(request.url);

    // `/api/__clerk//v1/oauth_callback` (Clerk proxy URL saved with a
    // trailing slash) → `/api/__clerk/v1/oauth_callback` before routing.
    const collapsedClerkPath = collapseClerkProxyPathname(url.pathname);
    if (collapsedClerkPath) {
      url = new URL(url);
      url.pathname = collapsedClerkPath;
      request = new Request(url.toString(), request);
    }

    // Plain http → https (301 GET/HEAD, 308 otherwise) for every path this
    // Worker sees. Static documents not in run_worker_first never reach the
    // Worker, so the zone's "Always Use HTTPS" is still the edge-wide switch
    // (needs Dàvīn's OK); HSTS in public/_headers covers repeat visits.
    const httpsRedirect = httpsRedirectFor(request);
    if (httpsRedirect) return httpsRedirect;

    // GitHub's document callback is clerk.{apex}. That hostname is a
    // CNAME to Clerk (Safari ITP cloaking). Terminate it here so we can
    // inject Domain=apex `__client` and never render 403 JSON.
    if (isClerkCnameRequestHost(url.hostname)) {
      // Secrets Store bindings are needed for Clerk-Secret-Key on the
      // rewritten frontend-api.clerk.dev hop. Mirror them before the
      // gateway runs (this path returns before Express).
      try {
        await applyCloudflareRequestEnv(env);
      } catch {
        // Still gateway; environment may be host_invalid without the secret.
      }
      return handleClerkCnameGateway(request);
    }

    const wwwRedirect = apexRedirectForWww(request);
    if (wwwRedirect) return wwwRedirect;

    if (isWorkerApiPath(url.pathname)) {
      setAiBinding(env.AI);
      setAssetsBinding(env.ASSETS);
      const backgroundToken = crypto.randomUUID();
      registerWorkerWaitUntil(backgroundToken, (promise) => ctx.waitUntil(promise));
      const headers = new Headers(request.headers);
      headers.set("x-anima-bg", backgroundToken);
      const forwarded = new Request(request, { headers });
      try {
        await applyCloudflareRequestEnv(env);
        // Express sets these too; the guard's own timeout JSON does not.
        return withSecurityHeaders(
          await fetchApiThroughExpress(forwarded, env, ctx, expressHandler),
          securityHeaderKindForPath(url.pathname),
        );
      } catch (err) {
        return withSecurityHeaders(jsonApiErrorResponse(err, 503, url.pathname), "api");
      } finally {
        clearWorkerWaitUntil(backgroundToken);
      }
    }

    // /assets/* (run_worker_first). public/_headers covers Assets-direct paths.
    return withSecurityHeaders(
      await fetchAssetsRejectingSpaHtml(request, env.ASSETS),
      "document",
    );
  },

  /**
   * Hourly, same minute as the Vercel proactive cron. Drains milestone
   * evolution and distilled memories that waited out the chat quiet window.
   * Does not send proactive pushes — that stays on `/api/notifications/proactive/run`.
   *
   * Every job runs in its own DB request scope (runCronJob). Without it the
   * cron reused the isolate-global Postgres client: at :15 the hourly drain,
   * the dream layer and the chronicles cron fire together and shared one
   * socket ("Cannot perform I/O on behalf of a different request"), and with
   * the app closed no HTTP request ever bumped the epoch, so later crons kept
   * reusing a dead client. Journals then only filled while the app was open.
   */
  async scheduled(
    controller: { cron: string },
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (controller?.cron === CHRONICLES_CRON) {
      ctx.waitUntil(
        runCronJob(async () => {
          try {
            await applyCloudflareRequestEnv(env);
            setAiBinding(env.AI);
            const { runChroniclesCycle } = await import("./lib/chronicles/compileChronicles");
            const { logger } = await import("./lib/logger");
            logger.info(await runChroniclesCycle(), "Chronicles compile cycle");
          } catch (err) {
            console.error("Chronicles compile cycle failed", err);
          }
          try {
            // Lore Book + calendar recaps for chats the live post-turn step missed.
            const { runChronicleSweep } = await import("./lib/mind/chronicleSweep");
            const { logger } = await import("./lib/logger");
            logger.info(await runChronicleSweep(), "Lore chronicle sweep");
          } catch (err) {
            console.error("Lore chronicle sweep failed", err);
          }
        }),
      );
      return;
    }
    if (controller?.cron === DREAM_CRON) {
      // Dream layer: quarter-hourly so the 30-minute inactivity window is honoured.
      ctx.waitUntil(
        runCronJob(async () => {
          try {
            await applyCloudflareRequestEnv(env);
            setAiBinding(env.AI);
            const { runDreamCycle } = await import("./lib/dreams/dreamLayer");
            const { logger } = await import("./lib/logger");
            logger.info(await runDreamCycle(), "Dream layer cycle");
          } catch (err) {
            // postgres.js ErrorResponse stacks carry no text; log the server's own fields.
            const pgErr = err as { message?: string; code?: string; detail?: string; hint?: string; routine?: string; table_name?: string; constraint_name?: string };
            console.error("Dream layer cycle failed", {
              message: pgErr?.message,
              code: pgErr?.code,
              detail: pgErr?.detail,
              hint: pgErr?.hint,
              routine: pgErr?.routine,
              table: pgErr?.table_name,
              constraint: pgErr?.constraint_name,
            }, err);
          }
          try {
            // Memory consolidation (ANIMA_KERNEL_MEMORY_CONSOLIDATION, default off):
            // old episodic events → literal semantic notes. No-op when the switch is off.
            const { runConsolidationCycle } = await import("./lib/memoryCore/consolidation");
            const summary = await runConsolidationCycle();
            if (summary.enabled) {
              const { logger } = await import("./lib/logger");
              logger.info(summary, "Memory consolidation cycle");
            }
          } catch (err) {
            console.error("Memory consolidation cycle failed", err);
          }
        }),
      );
      return;
    }
    ctx.waitUntil(
      runCronJob(async () => {
        try {
          await applyCloudflareRequestEnv(env);
          const { drainDeferredLocalLlmJobs } = await import("./lib/deferredLocalLlm");
          const { logger } = await import("./lib/logger");
          const summary = await drainDeferredLocalLlmJobs();
          logger.info(summary, "Deferred local LLM cron drain");
        } catch (err) {
          console.error("Deferred local LLM cron drain failed", err);
        }
        try {
          // Memory core: embed events logged without a vector (DB triggers,
          // offline embedder). Append-only rows only gain their embedding once.
          setAiBinding(env.AI);
          const { backfillMemoryEmbeddings } = await import("./lib/memoryCore/memoryCore");
          await backfillMemoryEmbeddings(64);
        } catch (err) {
          console.error("Memory embedding backfill failed", err);
        }
        try {
          // Character notifications: proactive check-ins pushed while the app
          // is closed. Claims are atomic, so the Vercel cron cannot double-send.
          const { proactivePushConfigured, runProactiveMessageBatch } = await import(
            "./lib/proactiveMessages"
          );
          if (proactivePushConfigured()) {
            setAiBinding(env.AI);
            const results = await runProactiveMessageBatch();
            const { logger } = await import("./lib/logger");
            logger.info(
              { sent: results.filter((r) => r.status === "sent").length, claimed: results.length },
              "Character notification cycle",
            );
          }
        } catch (err) {
          console.error("Character notification cycle failed", err);
        }
        try {
          // User-approved research watches: bounded, audited, and never auto-saved to memory.
          const { runDueResearchWatches } = await import("./lib/researchInitiatives");
          const { logger } = await import("./lib/logger");
          logger.info(await runDueResearchWatches(20), "Research watch cycle");
        } catch (err) {
          console.error("Research watch cycle failed", err);
        }
      }),
    );
  },
};

/**
 * /api/tools — the user's side of companion tools (docs/tools-guardrails.md,
 * client: artifacts/anima-protocol/src/lib/tools/toolsApi.ts).
 *
 *   GET  /settings?character_id=            per-companion permissions, limits, kill state
 *   PUT  /settings                          { character_id, tools?: [...], tools_killed? }
 *   GET  /actions?character_id=&limit=20    { actions: [latest frame per action] }
 *   POST /actions/:id/confirm               { confirmation_id, decision, request_hash }
 *   POST /actions/:id/stop                  stop one action
 *   POST /stop                              stop every open action
 *   GET  /actions/:id/events?after_seq=N    SSE replay: `data: {"tool": frame}`
 *   GET  /actions/:id/preview               501 preview_not_available (phase 3)
 *
 * Nothing here starts a tool. Tools start only from an explicit command or
 * button in a user-typed chat turn (lib/tools/toolActions.ts startToolAction).
 *
 * Errors: 401 auth, 503 {error:"tools_disabled"} while ANIMA_TOOLS is off,
 * 503 {error:"tools_schema_missing"} until the migration is applied,
 * 423 {error:"killed", killed:true} for a confirm under a kill switch
 * (stop and deny still work), 404/409/410/412 per the client's ERROR_COPY.
 */
import { Router, type IRouter, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { getAuth } from "@clerk/express";
import { and, eq, inArray } from "drizzle-orm";
import { db, userEntities } from "@workspace/db";
import { createRateLimit } from "../lib/rateLimit";
import { scheduleWorkerBackground } from "../lib/workerBackground";
import { TERMINAL_TOOL_EVENTS, TOOL_NAMES, createPostgresToolStore, type ToolName, type ToolStore } from "../lib/tools/toolStore";
import {
  CONFIRM_ALWAYS,
  decideAction,
  effectiveLimit,
  expireIfDue,
  framesFor,
  getToolExecutor,
  killState,
  startOfUtcDay,
  stopAction,
  stopAllActions,
  toolsEnabled,
  type DecisionOutcome,
} from "../lib/tools/toolActions";

export type ToolsRouterDeps = {
  store?: ToolStore;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  ownsCharacter?: (userId: string, characterId: string) => Promise<boolean>;
  rateLimit?: RequestHandler;
  /** SSE poll interval and lifetime for /events (tests shorten them). */
  pollMs?: number;
  streamMs?: number;
};

const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{64}$/;

async function defaultOwnsCharacter(userId: string, characterId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: userEntities.entityId })
    .from(userEntities)
    .where(and(eq(userEntities.userId, userId), inArray(userEntities.entityName, ["Character", "Anima"]), eq(userEntities.entityId, characterId)))
    .limit(1);
  return !!row;
}

function userOf(req: Request): string | null {
  try {
    return getAuth(req).userId ?? null;
  } catch {
    return null;
  }
}

function sendOutcome(res: Response, out: DecisionOutcome): void {
  if (out.ok) return void res.json({ status: out.status, action: out.action });
  res.status(out.http).json({
    error: out.error,
    ...(out.killed ? { killed: true } : {}),
    ...(out.action ? { action: out.action } : {}),
  });
}

export function createToolsRouter(deps: ToolsRouterDeps = {}): IRouter {
  const router: IRouter = Router();
  const store = deps.store ?? createPostgresToolStore();
  const env = () => deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const owns = deps.ownsCharacter ?? defaultOwnsCharacter;
  const limiter = deps.rateLimit ?? createRateLimit({ name: "tools-decisions", max: 30 });
  const pollMs = deps.pollMs ?? 1000;
  const streamMs = deps.streamMs ?? 25_000;
  const runner = () => ({ store, env: env(), now });

  // Auth → flag → schema, for every route.
  router.use(async (req: Request, res: Response, next: NextFunction) => {
    const userId = userOf(req);
    if (!userId) return void res.status(401).json({ error: "auth" });
    if (!toolsEnabled(env())) return void res.status(503).json({ error: "tools_disabled" });
    try {
      if (!(await store.schemaReady())) return void res.status(503).json({ error: "tools_schema_missing" });
    } catch (err) {
      console.warn("[tools] schema check failed:", (err as Error)?.message);
      return void res.status(503).json({ error: "tools_schema_missing" });
    }
    res.locals.userId = userId;
    next();
  });

  const wrap =
    (fn: (req: Request, res: Response, userId: string) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        await fn(req, res, res.locals.userId as string);
      } catch (err) {
        console.warn("[tools] route failed:", (err as Error)?.message);
        if (!res.headersSent) res.status(500).json({ error: "error" });
        else res.end();
      }
    };

  // ── Settings ──────────────────────────────────────────────────────────────

  async function settingsBody(userId: string, characterId: string) {
    const [perms, kill] = await Promise.all([store.getPermissions(userId, characterId), killState(store, userId, env())]);
    const since = startOfUtcDay(now());
    const tools = await Promise.all(
      TOOL_NAMES.map(async (tool) => {
        const p = perms.find((x) => x.tool === tool);
        const limit = effectiveLimit(p, tool);
        const used = await store.countStarted(userId, characterId, tool, since);
        return {
          tool,
          enabled: p?.allowed === true,
          confirm_all: p?.confirm_all === true,
          requires_confirmation: CONFIRM_ALWAYS.has(tool) || p?.confirm_all === true,
          daily_limit: limit,
          daily_limit_is_default: p?.daily_limit == null,
          used_today: used,
          remaining: Math.max(0, limit - used),
          available: !!getToolExecutor(tool),
          updated_at: p?.updated_at ?? null,
        };
      }),
    );
    return { character_id: characterId, killed: kill.killed, killed_by: kill.by, tools };
  }

  router.get(
    "/settings",
    wrap(async (req, res, userId) => {
      const characterId = String(req.query.character_id ?? "");
      if (!ID_RE.test(characterId)) return void res.status(400).json({ error: "character_id_required" });
      if (!(await owns(userId, characterId))) return void res.status(404).json({ error: "not_found" });
      res.json(await settingsBody(userId, characterId));
    }),
  );

  // GUESS: the client has no settings writer yet (the Settings UI is on hold).
  // This shape is a proposal: per-tool { tool, enabled?, confirm_all?, daily_limit? }
  // and an optional per-user tools_killed. Not written to the action log in v1.
  router.put(
    "/settings",
    limiter,
    wrap(async (req, res, userId) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const characterId = String(body.character_id ?? "");
      if (!ID_RE.test(characterId)) return void res.status(400).json({ error: "character_id_required" });
      if (!(await owns(userId, characterId))) return void res.status(404).json({ error: "not_found" });
      if (body.tools !== undefined && !Array.isArray(body.tools)) return void res.status(400).json({ error: "invalid" });
      const updates = (body.tools as unknown[] | undefined) ?? [];
      if (updates.length > TOOL_NAMES.length) return void res.status(400).json({ error: "invalid" });
      const current = await store.getPermissions(userId, characterId);
      const planned: Array<{ tool: ToolName; allowed: boolean; confirm_all: boolean; daily_limit: number | null }> = [];
      for (const raw of updates) {
        const u = (raw ?? {}) as Record<string, unknown>;
        const tool = String(u.tool ?? "") as ToolName;
        if (!(TOOL_NAMES as readonly string[]).includes(tool)) return void res.status(400).json({ error: "invalid_tool" });
        if (planned.some((p) => p.tool === tool)) return void res.status(400).json({ error: "duplicate_tool" });
        if ((u.enabled !== undefined && typeof u.enabled !== "boolean") || (u.confirm_all !== undefined && typeof u.confirm_all !== "boolean")) {
          return void res.status(400).json({ error: "invalid" });
        }
        const prev = current.find((p) => p.tool === tool);
        const limit = u.daily_limit === undefined ? (prev?.daily_limit ?? null) : u.daily_limit;
        if (limit !== null && !(Number.isInteger(limit) && (limit as number) >= 0 && (limit as number) <= 500)) {
          return void res.status(400).json({ error: "invalid_daily_limit" });
        }
        planned.push({
          tool,
          allowed: typeof u.enabled === "boolean" ? u.enabled : (prev?.allowed ?? false),
          confirm_all: typeof u.confirm_all === "boolean" ? u.confirm_all : (prev?.confirm_all ?? false),
          daily_limit: limit as number | null,
        });
      }
      if (body.tools_killed !== undefined && typeof body.tools_killed !== "boolean") {
        return void res.status(400).json({ error: "invalid" });
      }
      for (const p of planned) await store.upsertPermission(userId, characterId, p);
      if (typeof body.tools_killed === "boolean") {
        await store.setUserKilled(userId, body.tools_killed);
        if (body.tools_killed) await stopAllActions(runner(), userId);
      }
      res.json(await settingsBody(userId, characterId));
    }),
  );

  // ── Actions ───────────────────────────────────────────────────────────────

  router.get(
    "/actions",
    wrap(async (req, res, userId) => {
      const characterId = req.query.character_id == null ? null : String(req.query.character_id);
      if (characterId !== null && !ID_RE.test(characterId)) return void res.status(400).json({ error: "invalid" });
      const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 20)));
      let rows = await store.latestPerAction(userId, { characterId, limit });
      const due = rows.filter((r) => r.event === "confirmation_required");
      if (due.length) {
        for (const r of due) await expireIfDue(runner(), userId, r.action_id);
        rows = await store.latestPerAction(userId, { characterId, limit });
      }
      res.json({ actions: await framesFor(store, userId, rows) });
    }),
  );

  router.post(
    "/actions/:id/confirm",
    limiter,
    wrap(async (req, res, userId) => {
      const actionId = String(req.params.id);
      if (!UUID_RE.test(actionId)) return void res.status(404).json({ error: "not_found" });
      const body = (req.body ?? {}) as Record<string, unknown>;
      const decision = body.decision;
      const confirmationId = String(body.confirmation_id ?? "");
      const hash = String(body.request_hash ?? "");
      if ((decision !== "confirm" && decision !== "deny") || !UUID_RE.test(confirmationId)) {
        return void res.status(400).json({ error: "invalid" });
      }
      if (decision === "confirm" && !HASH_RE.test(hash)) return void res.status(412).json({ error: "changed" });
      const out = await decideAction(
        { ...runner(), background: (p) => scheduleWorkerBackground(p, req.header("x-anima-bg")) },
        { userId, actionId, confirmationId, decision, requestHash: hash },
      );
      sendOutcome(res, out);
    }),
  );

  router.post(
    "/actions/:id/stop",
    limiter,
    wrap(async (req, res, userId) => {
      const actionId = String(req.params.id);
      if (!UUID_RE.test(actionId)) return void res.status(404).json({ error: "not_found" });
      sendOutcome(res, await stopAction(runner(), { userId, actionId }));
    }),
  );

  router.post(
    "/stop",
    limiter,
    wrap(async (_req, res, userId) => {
      const { stopped } = await stopAllActions(runner(), userId);
      res.json({ status: "stopped", stopped, count: stopped.length });
    }),
  );

  router.get(
    "/actions/:id/preview",
    wrap(async (req, res, userId) => {
      const actionId = String(req.params.id);
      if (!UUID_RE.test(actionId)) return void res.status(404).json({ error: "not_found" });
      const rows = await store.listEvents(userId, actionId, 0);
      if (!rows.length) return void res.status(404).json({ error: "not_found" });
      res.status(501).json({ error: "preview_not_available" });
    }),
  );

  router.get(
    "/actions/:id/events",
    wrap(async (req, res, userId) => {
      const actionId = String(req.params.id);
      if (!UUID_RE.test(actionId)) return void res.status(404).json({ error: "not_found" });
      let afterSeq = Math.max(0, Math.floor(Number(req.query.after_seq) || 0));
      await expireIfDue(runner(), userId, actionId);
      const first = await store.listEvents(userId, actionId, 0);
      if (!first.length) return void res.status(404).json({ error: "not_found" });

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") res.flushHeaders();

      let closed = false;
      req.on("close", () => {
        closed = true;
      });
      const deadline = now() + streamMs;
      let rows = first.filter((r) => r.seq > afterSeq);
      let finished = TERMINAL_TOOL_EVENTS.has(first[first.length - 1].event);
      for (;;) {
        if (rows.length) {
          for (const frame of await framesFor(store, userId, rows)) {
            res.write(`event: tool\ndata: ${JSON.stringify({ tool: frame })}\n\n`);
          }
          afterSeq = rows[rows.length - 1].seq;
          finished = rows.some((r) => TERMINAL_TOOL_EVENTS.has(r.event));
        }
        if (finished || closed || now() >= deadline) break;
        await new Promise((r) => setTimeout(r, pollMs));
        if (closed) break;
        await expireIfDue(runner(), userId, actionId);
        rows = await store.listEvents(userId, actionId, afterSeq);
        if (!rows.length) res.write(`: keep-alive\n\n`);
      }
      res.end();
    }),
  );

  return router;
}

export default createToolsRouter();

/**
 * Companion tool actions: gates, SSE frames, the action runner and the user's
 * decisions (confirm / deny / stop). docs/tools-guardrails.md has the rules.
 *
 * Only an explicit command or button in a user-typed chat turn starts a tool,
 * so nothing here is reachable from the browser except decisions on actions
 * that already exist. `startToolAction` is for the chat route, which must pass
 * the turn ids from the chat_turns row its own request created.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  TERMINAL_TOOL_EVENTS,
  TOOL_NAMES,
  ToolLogConflictError,
  type ActionKind,
  type ConfirmationRow,
  type ToolEventName,
  type ToolLogRow,
  type ToolName,
  type ToolPermission,
  type ToolStore,
  type TriggerKind,
} from "./toolStore";

// ─── Flags and kill switches ────────────────────────────────────────────────

const TRUTHY = /^(1|on|true|yes)$/i;

/** ANIMA_TOOLS: server-side master flag. Unset is off. */
export function toolsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return TRUTHY.test(String(env.ANIMA_TOOLS ?? "").trim());
}

/** ANIMA_TOOLS_KILL: global kill switch (Worker secret/var). Unset is not killed. */
export function toolsGloballyKilled(env: NodeJS.ProcessEnv = process.env): boolean {
  return TRUTHY.test(String(env.ANIMA_TOOLS_KILL ?? "").trim());
}

export type KillState = { killed: boolean; by: "global" | "user" | null };

export async function killState(store: ToolStore, userId: string, env: NodeJS.ProcessEnv = process.env): Promise<KillState> {
  if (toolsGloballyKilled(env)) return { killed: true, by: "global" };
  if (await store.isUserKilled(userId)) return { killed: true, by: "user" };
  return { killed: false, by: null };
}

// ─── Policy ─────────────────────────────────────────────────────────────────

/** Tools whose actions always need the user's confirmation (tool_pending_confirmations.tool). */
export const CONFIRM_ALWAYS: ReadonlySet<ToolName> = new Set(["webhook", "browser"]);

/**
 * GUESS: default daily limits when tool_permissions.daily_limit is NULL. The
 * schema allows 0..500 and says nothing about a default.
 */
export const DEFAULT_DAILY_LIMIT: Record<ToolName, number> = {
  web_search: 25,
  web_read: 50,
  webhook: 20,
  browser: 20,
};

/** GUESS: how long a confirmation stays open. The schema only requires expires_at > created_at. */
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

export function startOfUtcDay(nowMs: number): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

export function effectiveLimit(p: ToolPermission | undefined, tool: ToolName): number {
  return p?.daily_limit ?? DEFAULT_DAILY_LIMIT[tool];
}

// ─── Frames ─────────────────────────────────────────────────────────────────

export type ToolFrame = {
  action_id: string;
  tool: ToolName;
  turn_id: string | null;
  user_message_id: string | null;
  character_id: string;
  seq: number;
  event: ToolEventName;
  summary: string;
  reason: string | null;
  confirmation?: {
    id: string;
    action_kind: ActionKind;
    expires_at: string;
    request_hash: string;
    target: string;
    payload_summary: string;
    amount: number | null;
    currency: string | null;
    status: ConfirmationRow["status"];
  };
  result?: Record<string, unknown>;
  created_at: string;
};

const TOOL_LABEL: Record<ToolName, string> = {
  web_search: "Web search",
  web_read: "Read a page",
  webhook: "Webhook",
  browser: "Web page action",
};

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/**
 * The frame the chat stream, the replay stream and the actions list share.
 * `opening` is the action's seq 1 row (its request carries the summary).
 */
export function toFrame(row: ToolLogRow, opts: { opening?: ToolLogRow | null; confirmation?: ConfirmationRow | null } = {}): ToolFrame {
  const opening = opts.opening ?? (row.seq === 1 ? row : null);
  const summary =
    text(row.result.summary, 500) || text(opening?.request.summary, 500) || text(row.request.summary, 500) || TOOL_LABEL[row.tool] || row.tool;
  const result = Object.keys(row.result).length ? { ...row.result } : undefined;
  if (result) delete result.summary;
  const c = opts.confirmation;
  return {
    action_id: row.action_id,
    tool: row.tool,
    turn_id: row.turn_id,
    user_message_id: row.user_message_id,
    character_id: row.character_id,
    seq: row.seq,
    event: row.event,
    summary,
    reason: row.reason,
    ...(c && CONFIRM_ALWAYS.has(row.tool)
      ? {
          confirmation: {
            id: c.id,
            action_kind: c.action_kind,
            expires_at: c.expires_at,
            request_hash: c.request_hash,
            target: c.target,
            payload_summary: c.payload_summary,
            amount: c.amount,
            currency: c.currency,
            status: c.status,
          },
        }
      : {}),
    ...(result && Object.keys(result).length ? { result } : {}),
    created_at: row.created_at,
  };
}

/** Frames for a list of rows, filling in the opening row and confirmation. */
export async function framesFor(store: ToolStore, userId: string, rows: ToolLogRow[]): Promise<ToolFrame[]> {
  if (!rows.length) return [];
  const actionIds = [...new Set(rows.map((r) => r.action_id))];
  const needOpening = [...new Set(rows.filter((r) => r.seq > 1).map((r) => r.action_id))];
  // Two batched queries, whatever the number of actions. A later event
  // (started, progress, expired) keeps showing the confirmation it followed.
  const [confs, openings] = await Promise.all([
    store.confirmationsForActions(userId, actionIds),
    store.openingRows(userId, needOpening),
  ]);
  const confByAction = new Map(confs.map((c) => [c.action_id, c]));
  const openingById = new Map(openings.map((r) => [r.action_id, r]));
  return rows.map((r) => toFrame(r, { opening: openingById.get(r.action_id) ?? null, confirmation: confByAction.get(r.action_id) ?? null }));
}

// ─── Executors ──────────────────────────────────────────────────────────────

export type ToolExecutionResult =
  | { ok: true; summary?: string; result?: Record<string, unknown>; target_host?: string | null; resolved_ip?: string | null }
  | { ok: false; reason: string; summary?: string; target_host?: string | null; resolved_ip?: string | null };

export type ToolExecutor = (ctx: {
  actionId: string;
  userId: string;
  characterId: string;
  tool: ToolName;
  /** The redacted request stored on the action's opening row. */
  request: Record<string, unknown>;
  signal: AbortSignal;
}) => Promise<ToolExecutionResult>;

const executors = new Map<ToolName, ToolExecutor>();

/** Executors register themselves (web_read from lib/tools/webRead.ts, etc.). */
export function registerToolExecutor(tool: ToolName, fn: ToolExecutor | null): void {
  if (fn) executors.set(tool, fn);
  else executors.delete(tool);
}

export function getToolExecutor(tool: ToolName): ToolExecutor | undefined {
  return executors.get(tool);
}

/** In-process abort handles so Stop can cut a running executor short. */
const running = new Map<string, AbortController>();

/** How often a running executor checks the log for a Stop from another instance. */
export const STOP_POLL_MS = 1000;

// ─── Hashing ────────────────────────────────────────────────────────────────

function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

/** sha256 hex of the canonical request the user is asked to confirm. */
export function requestHash(parts: {
  tool: ToolName;
  action_kind: ActionKind;
  target: string;
  payload_summary: string;
  amount: number | null;
  currency: string | null;
  request: Record<string, unknown>;
}): string {
  return createHash("sha256").update(canonical(parts)).digest("hex");
}

// ─── Runner ─────────────────────────────────────────────────────────────────

export type StartToolActionInput = {
  userId: string;
  characterId: string;
  /** chat_sessions.id; null only for settings_test. */
  conversationId: string | null;
  /** chat_turns.id of the user-typed turn; null only for settings_test. */
  turnId: string | null;
  tool: ToolName;
  triggerKind: TriggerKind;
  /** Redacted args to log, never secrets. Put a short human summary in `summary`. */
  request: Record<string, unknown>;
  summary: string;
  /** Required for webhook/browser, or when the companion has confirm_all. */
  confirm?: { actionKind: ActionKind; target: string; payloadSummary: string; amount?: number | null; currency?: string | null };
  /** Called with each frame as it is logged (the chat SSE writes `{ tool: frame }`). */
  onFrame?: (frame: ToolFrame) => void;
  signal?: AbortSignal;
};

export type StartToolActionResult = {
  actionId: string;
  frame: ToolFrame;
  /** Set when the executor ran here (no confirmation needed). */
  execution?: ToolExecutionResult;
};

type RunnerDeps = { store: ToolStore; env?: NodeJS.ProcessEnv; now?: () => number };

function ids(input: Pick<StartToolActionInput, "conversationId" | "turnId" | "triggerKind" | "tool">) {
  if (input.triggerKind === "settings_test") {
    if (input.tool !== "webhook") throw new Error("settings_test is only for webhook");
    return { conversation_id: null, turn_id: null, user_message_id: null };
  }
  if (!input.turnId || !input.conversationId) throw new Error("tool actions need the user turn that triggered them");
  return { conversation_id: input.conversationId, turn_id: input.turnId, user_message_id: `${input.turnId}:user` };
}

/**
 * Start one tool action for an explicit command or button. Logs every step,
 * enforces the flag, kill switches, per-companion permission, daily limit and
 * confirmation rule, and runs the executor when no confirmation is needed.
 */
export async function startToolAction(deps: RunnerDeps, input: StartToolActionInput): Promise<StartToolActionResult> {
  const { store } = deps;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  if (!(TOOL_NAMES as readonly string[]).includes(input.tool)) throw new Error(`unknown tool ${input.tool}`);
  if (!toolsEnabled(env)) throw new Error("tools_disabled");
  const actionId = randomUUID();
  const base = {
    action_id: actionId,
    user_id: input.userId,
    character_id: input.characterId,
    tool: input.tool,
    trigger_kind: input.triggerKind,
    ...ids(input),
    request: { ...input.request, summary: input.summary.slice(0, 500) },
  };
  let seq = 0;
  let opening: ToolLogRow | null = null;
  let confirmation: ConfirmationRow | null = null;
  const log = async (
    event: ToolEventName,
    extra: Partial<Pick<ToolLogRow, "reason" | "confirmation_id" | "result" | "target_host" | "resolved_ip">> = {},
  ) => {
    const row = await store.appendEvent({ ...base, seq: ++seq, event, ...extra });
    if (!opening) opening = row;
    const frame = toFrame(row, { opening, confirmation });
    input.onFrame?.(frame);
    return frame;
  };
  const deny = async (reason: string) => ({ actionId, frame: await log("denied", { reason }) });

  const kill = await killState(store, input.userId, env);
  if (kill.killed) return deny("killed");

  const perms = await store.getPermissions(input.userId, input.characterId);
  const perm = perms.find((p) => p.tool === input.tool);
  if (!perm?.allowed) return deny("not_allowed");

  // Not atomic: two starts at the same instant can both pass. Acceptable for a
  // per-user limit on user-typed commands; a DB-side reservation would close it.
  const used = await store.countStarted(input.userId, input.characterId, input.tool, startOfUtcDay(now()));
  if (used >= effectiveLimit(perm, input.tool)) return deny("limit");

  const needsConfirm = CONFIRM_ALWAYS.has(input.tool) || perm.confirm_all;
  if (needsConfirm) {
    // GUESS: confirm_all on web_search/web_read cannot be honoured yet, because
    // tool_pending_confirmations.tool only allows webhook/browser. Deny rather
    // than run without the confirmation the user asked for.
    if (!CONFIRM_ALWAYS.has(input.tool)) return deny("confirmation_unavailable");
    if (!input.confirm || input.triggerKind === "settings_test") return deny("confirmation_missing");
    if (!getToolExecutor(input.tool)) return deny("not_available");
    const c = input.confirm;
    // Hash exactly what is stored and shown, never a tail the user cannot see.
    const target = c.target.slice(0, 300);
    const payloadSummary = c.payloadSummary.slice(0, 4000);
    const amount = c.amount ?? null;
    const currency = amount == null ? null : (c.currency ?? null);
    const hash = requestHash({
      tool: input.tool,
      action_kind: c.actionKind,
      target,
      payload_summary: payloadSummary,
      amount,
      currency,
      request: base.request,
    });
    confirmation = await store.createConfirmation({
      action_id: actionId,
      user_id: input.userId,
      character_id: input.characterId,
      conversation_id: base.conversation_id as string,
      turn_id: base.turn_id as string,
      user_message_id: base.user_message_id as string,
      tool: input.tool as "webhook" | "browser",
      action_kind: c.actionKind,
      target,
      payload_summary: payloadSummary,
      amount,
      currency,
      request_hash: hash,
      expires_at: new Date(now() + CONFIRMATION_TTL_MS).toISOString(),
    });
    return { actionId, frame: await log("confirmation_required", { confirmation_id: confirmation.id }) };
  }

  const executor = getToolExecutor(input.tool);
  if (!executor) return deny("not_available");
  await log("started");
  const execution = await runExecutor(store, executor, {
    actionId,
    userId: input.userId,
    characterId: input.characterId,
    tool: input.tool,
    request: base.request,
    signal: input.signal,
    nextSeq: () => ++seq,
    base,
    onRow: (row) => {
      const frame = toFrame(row, { opening, confirmation });
      input.onFrame?.(frame);
      return frame;
    },
  });
  if (execution.frame) return { actionId, frame: execution.frame, execution: execution.result };
  // A Stop won the race: report the action as it now stands.
  const latest = await store.listEvents(input.userId, actionId, 0);
  const [frame] = await framesFor(store, input.userId, latest.slice(-1));
  return { actionId, frame, execution: execution.result };
}

/** Run an executor and log succeeded/failed. A Stop that won the race keeps its row. */
async function runExecutor(
  store: ToolStore,
  executor: ToolExecutor,
  args: {
    actionId: string;
    userId: string;
    characterId: string;
    tool: ToolName;
    request: Record<string, unknown>;
    signal?: AbortSignal;
    nextSeq: () => number;
    base: Omit<ToolLogRow, "id" | "created_at" | "seq" | "event" | "reason" | "confirmation_id" | "result" | "target_host" | "resolved_ip">;
    onRow: (row: ToolLogRow) => ToolFrame;
  },
): Promise<{ result: ToolExecutionResult; frame: ToolFrame | null }> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  args.signal?.addEventListener("abort", onAbort, { once: true });
  running.set(args.actionId, controller);
  // Stop may land on another isolate or instance, where `running` has no
  // handle. Watch the log too, and abort once a `stopped` row appears.
  const watch = setInterval(() => {
    store
      .listEvents(args.userId, args.actionId, 0)
      .then((rows) => {
        if (rows.some((r) => r.event === "stopped")) controller.abort();
      })
      .catch(() => undefined);
  }, STOP_POLL_MS);
  let result: ToolExecutionResult;
  try {
    result = await executor({
      actionId: args.actionId,
      userId: args.userId,
      characterId: args.characterId,
      tool: args.tool,
      request: args.request,
      signal: controller.signal,
    });
  } catch (err) {
    result = { ok: false, reason: controller.signal.aborted ? "user_stop" : "error" };
    console.warn("[tools] executor threw:", (err as Error)?.message);
  } finally {
    clearInterval(watch);
    running.delete(args.actionId);
    args.signal?.removeEventListener("abort", onAbort);
  }
  try {
    const row = await store.appendEvent({
      ...args.base,
      seq: args.nextSeq(),
      event: result.ok ? "succeeded" : "failed",
      reason: result.ok ? null : result.reason,
      result: { ...(result.ok ? (result.result ?? {}) : {}), ...(result.summary ? { summary: result.summary } : {}) },
      target_host: result.target_host ?? null,
      resolved_ip: result.resolved_ip ?? null,
    });
    return { result, frame: args.onRow(row) };
  } catch (err) {
    if (err instanceof ToolLogConflictError) return { result, frame: null }; // stopped meanwhile
    throw err;
  }
}

// ─── Decisions ──────────────────────────────────────────────────────────────

export type DecisionOutcome =
  | { ok: true; status: string; action: ToolFrame }
  | { ok: false; http: number; error: string; action?: ToolFrame; killed?: boolean };

async function currentFrame(store: ToolStore, userId: string, actionId: string): Promise<{ rows: ToolLogRow[]; frame: ToolFrame } | null> {
  const rows = await store.listEvents(userId, actionId, 0);
  if (!rows.length) return null;
  const [frame] = await framesFor(store, userId, [rows[rows.length - 1]]);
  return { rows, frame };
}

async function appendNext(store: ToolStore, rows: ToolLogRow[], event: ToolEventName, extra: Partial<ToolLogRow> = {}): Promise<ToolLogRow> {
  const first = rows[0];
  const last = rows[rows.length - 1];
  return store.appendEvent({
    action_id: first.action_id,
    seq: last.seq + 1,
    user_id: first.user_id,
    character_id: first.character_id,
    conversation_id: first.conversation_id,
    turn_id: first.turn_id,
    user_message_id: first.user_message_id,
    tool: first.tool,
    trigger_kind: first.trigger_kind,
    request: {},
    event,
    reason: extra.reason ?? null,
    confirmation_id: extra.confirmation_id ?? null,
    result: extra.result ?? {},
    target_host: extra.target_host ?? null,
    resolved_ip: extra.resolved_ip ?? null,
  });
}

/**
 * POST /actions/:id/confirm. Confirm needs no kill switch, an open
 * confirmation, the exact request_hash the user saw and an unexpired row.
 * Deny always works (it only stops something).
 */
export async function decideAction(
  deps: RunnerDeps & { background?: (p: Promise<unknown>) => void },
  args: { userId: string; actionId: string; confirmationId: string; decision: "confirm" | "deny"; requestHash: string },
): Promise<DecisionOutcome> {
  const { store } = deps;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const cur = await currentFrame(store, args.userId, args.actionId);
  if (!cur) return { ok: false, http: 404, error: "not_found" };
  const { rows } = cur;
  const ask = [...rows].reverse().find((r) => r.event === "confirmation_required");
  if (!ask || ask.confirmation_id !== args.confirmationId) return { ok: false, http: 404, error: "not_found", action: cur.frame };
  const [conf] = await store.getConfirmations(args.userId, [args.confirmationId]);
  if (!conf) return { ok: false, http: 404, error: "not_found", action: cur.frame };
  const last = rows[rows.length - 1];
  if (conf.status !== "pending" || TERMINAL_TOOL_EVENTS.has(last.event)) {
    return { ok: false, http: 409, error: "already_decided", action: cur.frame };
  }

  if (args.decision === "confirm") {
    if (Date.parse(conf.expires_at) <= now()) {
      await expireAction(store, args.userId, rows, conf).catch(() => undefined);
      const after = await currentFrame(store, args.userId, args.actionId);
      return { ok: false, http: 410, error: "expired", action: after?.frame };
    }
    if (args.requestHash !== conf.request_hash) return { ok: false, http: 412, error: "changed", action: cur.frame };
    const kill = await killState(store, args.userId, env);
    if (kill.killed) return { ok: false, http: 423, error: "killed", killed: true, action: cur.frame };
    // Permission and the daily limit may have changed while the card was open.
    const perm = (await store.getPermissions(args.userId, conf.character_id)).find((p) => p.tool === last.tool);
    let refusal: string | null = null;
    if (!perm?.allowed) refusal = "not_allowed";
    else {
      const used = await store.countStarted(args.userId, conf.character_id, last.tool, startOfUtcDay(now()));
      if (used >= effectiveLimit(perm, last.tool)) refusal = "limit";
    }
    if (refusal) {
      const denied = await store.decideConfirmation(args.userId, conf.id, "denied");
      if (denied) {
        try {
          const row = await appendNext(store, rows, "denied", { reason: refusal, confirmation_id: conf.id });
          const [frame] = await framesFor(store, args.userId, [row]);
          return { ok: true, status: "denied", action: frame };
        } catch (err) {
          if (!(err instanceof ToolLogConflictError)) throw err;
        }
      }
      const after = await currentFrame(store, args.userId, args.actionId);
      return { ok: false, http: 409, error: "already_decided", action: after?.frame };
    }
    const executor = getToolExecutor(last.tool);
    if (!executor) return { ok: false, http: 501, error: "not_available", action: cur.frame };
    const decided = await store.decideConfirmation(args.userId, conf.id, "confirmed");
    if (!decided) {
      const after = await currentFrame(store, args.userId, args.actionId);
      return { ok: false, http: 409, error: "already_decided", action: after?.frame };
    }
    let startedRow: ToolLogRow;
    try {
      startedRow = await appendNext(store, rows, "started");
    } catch (err) {
      if (err instanceof ToolLogConflictError) {
        const after = await currentFrame(store, args.userId, args.actionId);
        return { ok: false, http: 409, error: "already_decided", action: after?.frame };
      }
      // Confirmed but never started: close the action so it does not hang open.
      await appendNext(store, rows, "failed", { reason: "error", confirmation_id: conf.id }).catch(() => undefined);
      throw err;
    }
    const all = [...rows, startedRow];
    let seq = startedRow.seq;
    const first = rows[0];
    const work = runExecutor(store, executor, {
      actionId: args.actionId,
      userId: args.userId,
      characterId: first.character_id,
      tool: first.tool,
      request: first.request,
      nextSeq: () => ++seq,
      base: {
        action_id: first.action_id,
        user_id: first.user_id,
        character_id: first.character_id,
        conversation_id: first.conversation_id,
        turn_id: first.turn_id,
        user_message_id: first.user_message_id,
        tool: first.tool,
        trigger_kind: first.trigger_kind,
        request: {},
      },
      onRow: (row) => toFrame(row, { opening: first, confirmation: decided }),
    }).catch((err) => console.warn("[tools] confirmed run failed:", (err as Error)?.message));
    // The client follows the run on /actions/:id/events; keep the work alive on Workers.
    deps.background?.(work);
    const [frame] = await framesFor(store, args.userId, [all[all.length - 1]]);
    return { ok: true, status: "started", action: frame };
  }

  const decided = await store.decideConfirmation(args.userId, conf.id, "denied");
  if (!decided) {
    const after = await currentFrame(store, args.userId, args.actionId);
    return { ok: false, http: 409, error: "already_decided", action: after?.frame };
  }
  try {
    const row = await appendNext(store, rows, "denied", { reason: "user_denied", confirmation_id: conf.id });
    const [frame] = await framesFor(store, args.userId, [row]);
    return { ok: true, status: "denied", action: frame };
  } catch (err) {
    if (!(err instanceof ToolLogConflictError)) throw err;
    const after = await currentFrame(store, args.userId, args.actionId);
    return { ok: false, http: 409, error: "already_decided", action: after?.frame };
  }
}

async function expireAction(store: ToolStore, userId: string, rows: ToolLogRow[], conf: ConfirmationRow): Promise<void> {
  const decided = await store.decideConfirmation(userId, conf.id, "expired");
  if (!decided) return;
  await appendNext(store, rows, "expired", { reason: "expired", confirmation_id: conf.id });
}

/** Stop one action: cancel its open confirmation, log `stopped`, abort a running executor. */
export async function stopAction(deps: RunnerDeps, args: { userId: string; actionId: string }): Promise<DecisionOutcome> {
  const { store } = deps;
  const cur = await currentFrame(store, args.userId, args.actionId);
  if (!cur) return { ok: false, http: 404, error: "not_found" };
  const { rows } = cur;
  const last = rows[rows.length - 1];
  if (TERMINAL_TOOL_EVENTS.has(last.event)) return { ok: false, http: 409, error: "already_decided", action: cur.frame };
  const ask = [...rows].reverse().find((r) => r.event === "confirmation_required");
  if (ask?.confirmation_id) {
    // Pending → cancelled. Already confirmed/denied is fine: the log row decides.
    await store.decideConfirmation(args.userId, ask.confirmation_id, "cancelled");
  }
  try {
    const row = await appendNext(store, rows, "stopped", { reason: "user_stop" });
    running.get(args.actionId)?.abort();
    const [frame] = await framesFor(store, args.userId, [row]);
    return { ok: true, status: "stopped", action: frame };
  } catch (err) {
    if (!(err instanceof ToolLogConflictError)) throw err;
    const after = await currentFrame(store, args.userId, args.actionId);
    return { ok: false, http: 409, error: "already_decided", action: after?.frame };
  }
}

/** Stop every open action of the user. */
export async function stopAllActions(deps: RunnerDeps, userId: string): Promise<{ stopped: string[] }> {
  const stopped: string[] = [];
  const tried = new Set<string>();
  // Page until no open action is left (or only ones that refused to stop).
  for (let page = 0; page < 50; page++) {
    const open = (await deps.store.latestPerAction(userId, { limit: 200, openOnly: true })).filter((r) => !tried.has(r.action_id));
    if (!open.length) break;
    for (const r of open) {
      tried.add(r.action_id);
      const out = await stopAction(deps, { userId, actionId: r.action_id });
      if (out.ok) stopped.push(r.action_id);
    }
  }
  return { stopped };
}

/** Lazily expire confirmations that ran out, so lists and replays show `expired`. */
export async function expireIfDue(deps: RunnerDeps, userId: string, actionId: string): Promise<void> {
  const now = deps.now ?? Date.now;
  const rows = await deps.store.listEvents(userId, actionId, 0);
  const last = rows[rows.length - 1];
  if (!last || last.event !== "confirmation_required" || !last.confirmation_id) return;
  const [conf] = await deps.store.getConfirmations(userId, [last.confirmation_id]);
  if (!conf || conf.status !== "pending" || Date.parse(conf.expires_at) > now()) return;
  await expireAction(deps.store, userId, rows, conf).catch(() => undefined);
}

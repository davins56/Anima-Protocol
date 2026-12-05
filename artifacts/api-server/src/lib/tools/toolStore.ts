/**
 * Storage seam for companion tools (supabase/migrations/20261111020000_tools_guardrails.sql,
 * docs/tools-guardrails.md). The Postgres store writes through the API's own
 * DB role; the database triggers still enforce seq order, append-only and the
 * one-way confirmation status. `createMemoryToolStore` is for tests only and
 * mirrors the rules the routes rely on.
 */
import { getPool, type SqlQueryable } from "@workspace/db";
import { TOOLS_GUARDRAILS_SQL } from "./toolSchemaSql";

export const TOOL_NAMES = ["web_search", "web_read", "webhook", "browser"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOL_EVENT_NAMES = [
  "started",
  "confirmation_required",
  "progress",
  "succeeded",
  "failed",
  "denied",
  "expired",
  "stopped",
] as const;
export type ToolEventName = (typeof TOOL_EVENT_NAMES)[number];
export const TERMINAL_TOOL_EVENTS: ReadonlySet<string> = new Set(["succeeded", "failed", "denied", "expired", "stopped"]);

export type TriggerKind = "command" | "button" | "settings_test";
export type ActionKind = "submit" | "purchase" | "post" | "send" | "webhook_call";
export type ConfirmationStatus = "pending" | "confirmed" | "denied" | "expired" | "cancelled";

export type ToolPermission = {
  tool: ToolName;
  allowed: boolean;
  confirm_all: boolean;
  daily_limit: number | null;
  updated_at: string | null;
};

export type ToolLogRow = {
  id: string;
  action_id: string;
  seq: number;
  user_id: string;
  character_id: string;
  conversation_id: string | null;
  turn_id: string | null;
  user_message_id: string | null;
  tool: ToolName;
  event: ToolEventName;
  trigger_kind: TriggerKind;
  reason: string | null;
  confirmation_id: string | null;
  request: Record<string, unknown>;
  result: Record<string, unknown>;
  target_host: string | null;
  resolved_ip: string | null;
  created_at: string;
};

export type NewToolLogRow = Omit<ToolLogRow, "id" | "created_at" | "reason" | "confirmation_id" | "target_host" | "resolved_ip" | "result"> & {
  reason?: string | null;
  confirmation_id?: string | null;
  result?: Record<string, unknown>;
  target_host?: string | null;
  resolved_ip?: string | null;
};

export type ConfirmationRow = {
  id: string;
  action_id: string;
  user_id: string;
  character_id: string;
  conversation_id: string;
  turn_id: string;
  user_message_id: string;
  tool: "webhook" | "browser";
  action_kind: ActionKind;
  target: string;
  payload_summary: string;
  amount: number | null;
  currency: string | null;
  request_hash: string;
  status: ConfirmationStatus;
  expires_at: string;
  decided_at: string | null;
  created_at: string;
};

export type NewConfirmationRow = Omit<ConfirmationRow, "id" | "status" | "decided_at" | "created_at">;

/** An insert the DB rejected because the action moved on (seq taken, finished, started twice). */
export class ToolLogConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolLogConflictError";
  }
}

export interface ToolStore {
  readonly kind: "postgres" | "memory";
  /** False until the four tool tables exist (migration not applied). */
  schemaReady(): Promise<boolean>;
  isUserKilled(userId: string): Promise<boolean>;
  setUserKilled(userId: string, killed: boolean): Promise<void>;
  getPermissions(userId: string, characterId: string): Promise<ToolPermission[]>;
  upsertPermission(
    userId: string,
    characterId: string,
    p: { tool: ToolName; allowed: boolean; confirm_all: boolean; daily_limit: number | null },
  ): Promise<void>;
  /** `started` events for this user, companion and tool since `sinceIso`. */
  countStarted(userId: string, characterId: string, tool: ToolName, sinceIso: string): Promise<number>;
  appendEvent(row: NewToolLogRow): Promise<ToolLogRow>;
  /** Events of one action owned by the user with seq > afterSeq, oldest first. */
  listEvents(userId: string, actionId: string, afterSeq?: number): Promise<ToolLogRow[]>;
  /** Latest event per action, newest action first. */
  latestPerAction(userId: string, opts: { characterId?: string | null; limit: number; openOnly?: boolean }): Promise<ToolLogRow[]>;
  createConfirmation(row: NewConfirmationRow): Promise<ConfirmationRow>;
  getConfirmations(userId: string, ids: string[]): Promise<ConfirmationRow[]>;
  /** Confirmations of these actions (one per action at most). */
  confirmationsForActions(userId: string, actionIds: string[]): Promise<ConfirmationRow[]>;
  /** The seq 1 row of each of these actions. */
  openingRows(userId: string, actionIds: string[]): Promise<ToolLogRow[]>;
  /**
   * Move a pending confirmation to `status`. Returns null when it was not
   * pending, or (for confirmed) already expired, so a racing decision loses.
   */
  decideConfirmation(userId: string, id: string, status: Exclude<ConfirmationStatus, "pending">): Promise<ConfirmationRow | null>;
}

// ─── Postgres ───────────────────────────────────────────────────────────────

const LOG_COLS = `id::text, action_id::text, seq, user_id, character_id, conversation_id, turn_id, user_message_id,
  tool, event, trigger_kind, reason, confirmation_id::text, request, result, target_host,
  host(resolved_ip) AS resolved_ip, created_at`;
const CONF_COLS = `id::text, action_id::text, user_id, character_id, conversation_id, turn_id, user_message_id,
  tool, action_kind, target, payload_summary, amount::float8 AS amount, currency, request_hash, status,
  expires_at, decided_at, created_at`;

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v ?? "");
}

function obj(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function mapLog(r: Record<string, unknown>): ToolLogRow {
  return {
    id: String(r.id),
    action_id: String(r.action_id),
    seq: Number(r.seq),
    user_id: String(r.user_id),
    character_id: String(r.character_id),
    conversation_id: (r.conversation_id as string | null) ?? null,
    turn_id: (r.turn_id as string | null) ?? null,
    user_message_id: (r.user_message_id as string | null) ?? null,
    tool: r.tool as ToolName,
    event: r.event as ToolEventName,
    trigger_kind: r.trigger_kind as TriggerKind,
    reason: (r.reason as string | null) ?? null,
    confirmation_id: (r.confirmation_id as string | null) ?? null,
    request: obj(r.request),
    result: obj(r.result),
    target_host: (r.target_host as string | null) ?? null,
    resolved_ip: (r.resolved_ip as string | null) ?? null,
    created_at: iso(r.created_at),
  };
}

function mapConf(r: Record<string, unknown>): ConfirmationRow {
  return {
    id: String(r.id),
    action_id: String(r.action_id),
    user_id: String(r.user_id),
    character_id: String(r.character_id),
    conversation_id: String(r.conversation_id),
    turn_id: String(r.turn_id),
    user_message_id: String(r.user_message_id),
    tool: r.tool as ConfirmationRow["tool"],
    action_kind: r.action_kind as ActionKind,
    target: String(r.target),
    payload_summary: String(r.payload_summary),
    amount: r.amount == null ? null : Number(r.amount),
    currency: (r.currency as string | null) ?? null,
    request_hash: String(r.request_hash),
    status: r.status as ConfirmationStatus,
    expires_at: iso(r.expires_at),
    decided_at: r.decided_at == null ? null : iso(r.decided_at),
    created_at: iso(r.created_at),
  };
}

function pgCode(err: unknown): string {
  let cur: unknown = err;
  for (let i = 0; i < 3 && cur && typeof cur === "object"; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string") return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return "";
}

const TOOL_TABLES_PRESENT_SQL = `SELECT count(*)::int AS n FROM (VALUES ('tool_user_settings'), ('tool_permissions'),
   ('tool_pending_confirmations'), ('tool_action_log')) t(name)
 WHERE to_regclass(t.name) IS NOT NULL`;

/**
 * One DO block, so it is one statement and one transaction: all four tables
 * or none. The advisory lock makes a second isolate wait; once it holds the
 * lock it sees the tables the first one made and returns without rerunning
 * the migration. anima_forbid_mutation comes from
 * 20261022160000_memory_identity_core.sql; it is created here only when
 * missing and never replaced. The migration runs through EXECUTE, which
 * takes several statements when there are no parameters.
 */
export const TOOLS_SCHEMA_BOOTSTRAP_SQL = `DO $anima_boot$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('anima:tools_guardrails_schema'));
  IF (${TOOL_TABLES_PRESENT_SQL}) = 4 THEN
    RETURN;
  END IF;
  IF to_regproc('public.anima_forbid_mutation') IS NULL THEN
    CREATE FUNCTION public.anima_forbid_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $anima_fn$
    BEGIN
      RAISE EXCEPTION 'anima: % on % is forbidden (append-only memory table)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
    END $anima_fn$;
  END IF;
  EXECUTE $anima_mig$${TOOLS_GUARDRAILS_SQL}$anima_mig$;
END $anima_boot$;`;

/** Wait this long after a failed create before trying again. */
const SCHEMA_RETRY_MS = 60_000;

export type PostgresToolStoreOptions = {
  /**
   * Create the tool tables when they are missing. Only the /api/tools routes
   * reach schemaReady, and only after ANIMA_TOOLS is on, so turning the flag
   * on is what applies the migration.
   */
  autoCreateSchema?: boolean;
  now?: () => number;
};

export function createPostgresToolStore(
  pool: () => SqlQueryable = getPool,
  opts: PostgresToolStoreOptions = {},
): ToolStore {
  const autoCreate = opts.autoCreateSchema ?? true;
  const now = opts.now ?? Date.now;
  let ready: boolean | null = null;
  let lastCreateFailure = 0;
  const countTables = async () => {
    const { rows } = await pool().query<{ n: number }>(TOOL_TABLES_PRESENT_SQL);
    return Number(rows[0]?.n);
  };
  return {
    kind: "postgres",
    async schemaReady() {
      if (ready) return true;
      // Cache only the positive answer so applying the migration needs no restart.
      if ((await countTables()) === 4) return (ready = true);
      if (!autoCreate || now() - lastCreateFailure < SCHEMA_RETRY_MS) return false;
      // No promise shared between requests: on Workers a promise begun by
      // one request can hang for another if the first is cancelled. The
      // advisory lock serialises concurrent creates; a second run is a no-op.
      try {
        await pool().query(TOOLS_SCHEMA_BOOTSTRAP_SQL);
        console.info("[tools] created the tool tables (20261111020000_tools_guardrails.sql)");
      } catch (err) {
        lastCreateFailure = now();
        console.warn("[tools] could not create the tool tables:", (err as Error)?.message);
        return false;
      }
      if ((await countTables()) === 4) return (ready = true);
      return false;
    },
    async isUserKilled(userId) {
      const { rows } = await pool().query<{ k: boolean }>(`SELECT tools_killed AS k FROM tool_user_settings WHERE user_id = $1`, [userId]);
      return rows[0]?.k === true;
    },
    async setUserKilled(userId, killed) {
      await pool().query(
        `INSERT INTO tool_user_settings (user_id, tools_killed, killed_at, updated_at)
         VALUES ($1, $2, CASE WHEN $2 THEN now() END, now())
         ON CONFLICT (user_id) DO UPDATE SET tools_killed = EXCLUDED.tools_killed,
           killed_at = CASE WHEN EXCLUDED.tools_killed THEN coalesce(tool_user_settings.killed_at, now()) END,
           updated_at = now()`,
        [userId, killed],
      );
    },
    async getPermissions(userId, characterId) {
      const { rows } = await pool().query(
        `SELECT tool, allowed, confirm_all, daily_limit, updated_at FROM tool_permissions
         WHERE user_id = $1 AND character_id = $2`,
        [userId, characterId],
      );
      return rows.map((r) => ({
        tool: r.tool as ToolName,
        allowed: r.allowed === true,
        confirm_all: r.confirm_all === true,
        daily_limit: r.daily_limit == null ? null : Number(r.daily_limit),
        updated_at: r.updated_at == null ? null : iso(r.updated_at),
      }));
    },
    async upsertPermission(userId, characterId, p) {
      await pool().query(
        `INSERT INTO tool_permissions (user_id, character_id, tool, allowed, confirm_all, daily_limit, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (user_id, character_id, tool) DO UPDATE SET allowed = EXCLUDED.allowed,
           confirm_all = EXCLUDED.confirm_all, daily_limit = EXCLUDED.daily_limit, updated_at = now()`,
        [userId, characterId, p.tool, p.allowed, p.confirm_all, p.daily_limit],
      );
    },
    async countStarted(userId, characterId, tool, sinceIso) {
      const { rows } = await pool().query<{ n: number }>(
        `SELECT count(*)::int AS n FROM tool_action_log
         WHERE user_id = $1 AND character_id = $2 AND tool = $3 AND event = 'started' AND created_at >= $4`,
        [userId, characterId, tool, sinceIso],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async appendEvent(row) {
      try {
        const { rows } = await pool().query(
          `INSERT INTO tool_action_log (action_id, seq, user_id, character_id, conversation_id, turn_id,
             user_message_id, tool, event, trigger_kind, reason, confirmation_id, request, result,
             target_host, resolved_ip)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16::inet)
           RETURNING ${LOG_COLS}`,
          [
            row.action_id, row.seq, row.user_id, row.character_id, row.conversation_id, row.turn_id,
            row.user_message_id, row.tool, row.event, row.trigger_kind, row.reason ?? null,
            row.confirmation_id ?? null, JSON.stringify(row.request ?? {}), JSON.stringify(row.result ?? {}),
            row.target_host ?? null, row.resolved_ip ?? null,
          ],
        );
        return mapLog(rows[0]);
      } catch (err) {
        // 23505: seq or started already taken. 23514/42501 only when raised by the
        // insert guard ("anima: ..."); a table CHECK failure is a bug and must surface.
        const code = pgCode(err);
        const msg = (err as Error)?.message ?? "";
        if (code === "23505" || ((code === "23514" || code === "42501") && msg.includes("anima:"))) {
          throw new ToolLogConflictError(msg);
        }
        throw err;
      }
    },
    async listEvents(userId, actionId, afterSeq = 0) {
      const { rows } = await pool().query(
        `SELECT ${LOG_COLS} FROM tool_action_log WHERE user_id = $1 AND action_id = $2::uuid AND seq > $3 ORDER BY seq`,
        [userId, actionId, afterSeq],
      );
      return rows.map(mapLog);
    },
    async latestPerAction(userId, { characterId = null, limit, openOnly = false }) {
      if (openOnly) {
        // Every open action, however old: no terminal row yet. Rare (stop-all).
        const { rows } = await pool().query(
          `SELECT * FROM (
             SELECT DISTINCT ON (l.action_id) ${LOG_COLS}
             FROM tool_action_log l
             WHERE l.user_id = $1 AND ($2::text IS NULL OR l.character_id = $2)
               AND NOT EXISTS (
                 SELECT 1 FROM tool_action_log t
                 WHERE t.action_id = l.action_id AND t.event IN ('succeeded', 'failed', 'denied', 'expired', 'stopped')
               )
             ORDER BY l.action_id, l.seq DESC
           ) open_actions
           ORDER BY created_at DESC
           LIMIT $3`,
          [userId, characterId, limit],
        );
        return rows.map(mapLog);
      }
      const { rows } = await pool().query(
        // Newest actions first by their opening row (user_time index), then the
        // latest row of each through (action_id, seq).
        `WITH recent AS (
           SELECT action_id, created_at AS opened_at FROM tool_action_log
           WHERE user_id = $1 AND ($2::text IS NULL OR character_id = $2) AND seq = 1
           ORDER BY created_at DESC
           LIMIT $3
         )
         SELECT l.* FROM recent r
         CROSS JOIN LATERAL (
           SELECT ${LOG_COLS} FROM tool_action_log t WHERE t.action_id = r.action_id ORDER BY t.seq DESC LIMIT 1
         ) l
         ORDER BY r.opened_at DESC`,
        [userId, characterId, limit],
      );
      return rows.map(mapLog);
    },
    async createConfirmation(row) {
      const { rows } = await pool().query(
        `INSERT INTO tool_pending_confirmations (action_id, user_id, character_id, conversation_id, turn_id,
           user_message_id, tool, action_kind, target, payload_summary, amount, currency, request_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING ${CONF_COLS}`,
        [
          row.action_id, row.user_id, row.character_id, row.conversation_id, row.turn_id, row.user_message_id,
          row.tool, row.action_kind, row.target, row.payload_summary, row.amount, row.currency, row.request_hash,
          row.expires_at,
        ],
      );
      return mapConf(rows[0]);
    },
    async getConfirmations(userId, ids) {
      if (!ids.length) return [];
      const { rows } = await pool().query(
        `SELECT ${CONF_COLS} FROM tool_pending_confirmations WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        [userId, ids],
      );
      return rows.map(mapConf);
    },
    async confirmationsForActions(userId, actionIds) {
      if (!actionIds.length) return [];
      const { rows } = await pool().query(
        `SELECT ${CONF_COLS} FROM tool_pending_confirmations WHERE user_id = $1 AND action_id = ANY($2::uuid[])`,
        [userId, actionIds],
      );
      return rows.map(mapConf);
    },
    async openingRows(userId, actionIds) {
      if (!actionIds.length) return [];
      const { rows } = await pool().query(
        `SELECT ${LOG_COLS} FROM tool_action_log WHERE user_id = $1 AND action_id = ANY($2::uuid[]) AND seq = 1`,
        [userId, actionIds],
      );
      return rows.map(mapLog);
    },
    async decideConfirmation(userId, id, status) {
      // The trigger re-checks expiry with clock_timestamp(); these guards make a
      // lost race return no row instead of raising.
      const { rows } = await pool().query(
        `UPDATE tool_pending_confirmations SET status = $3
         WHERE user_id = $1 AND id = $2::uuid AND status = 'pending'
           AND CASE $3 WHEN 'confirmed' THEN expires_at > clock_timestamp()
                       WHEN 'expired' THEN expires_at <= clock_timestamp()
                       ELSE true END
         RETURNING ${CONF_COLS}`,
        [userId, id, status],
      );
      return rows[0] ? mapConf(rows[0]) : null;
    },
  };
}

// ─── Memory (tests only) ────────────────────────────────────────────────────

export type MemoryToolStore = ToolStore & {
  log: ToolLogRow[];
  confirmations: ConfirmationRow[];
  permissions: Map<string, ToolPermission>;
  killed: Set<string>;
  ready: boolean;
};

export function createMemoryToolStore(now: () => number = Date.now): MemoryToolStore {
  let n = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const store: MemoryToolStore = {
    kind: "memory",
    log: [],
    confirmations: [],
    permissions: new Map(),
    killed: new Set(),
    ready: true,
    async schemaReady() {
      return store.ready;
    },
    async isUserKilled(userId) {
      return store.killed.has(userId);
    },
    async setUserKilled(userId, killed) {
      if (killed) store.killed.add(userId);
      else store.killed.delete(userId);
    },
    async getPermissions(userId, characterId) {
      return [...store.permissions.entries()]
        .filter(([k]) => k.startsWith(`${userId}|${characterId}|`))
        .map(([, v]) => ({ ...v }));
    },
    async upsertPermission(userId, characterId, p) {
      store.permissions.set(`${userId}|${characterId}|${p.tool}`, { ...p, updated_at: new Date(now()).toISOString() });
    },
    async countStarted(userId, characterId, tool, sinceIso) {
      return store.log.filter(
        (r) => r.user_id === userId && r.character_id === characterId && r.tool === tool && r.event === "started" && r.created_at >= sinceIso,
      ).length;
    },
    async appendEvent(row) {
      const rows = store.log.filter((r) => r.action_id === row.action_id);
      const last = rows.reduce((m, r) => Math.max(m, r.seq), 0);
      if (row.seq !== last + 1) throw new ToolLogConflictError(`expects seq ${last + 1}`);
      if (rows.some((r) => TERMINAL_TOOL_EVENTS.has(r.event))) throw new ToolLogConflictError("already finished");
      if (row.event === "started" && rows.some((r) => r.event === "started")) throw new ToolLogConflictError("started twice");
      if (!rows.length && !["started", "confirmation_required", "denied"].includes(row.event)) {
        throw new ToolLogConflictError("bad opening event");
      }
      const first = rows.find((r) => r.seq === 1);
      if (
        first &&
        (["user_id", "character_id", "conversation_id", "turn_id", "user_message_id", "tool", "trigger_kind"] as const).some(
          (k) => first[k] !== row[k],
        )
      ) {
        throw new ToolLogConflictError("anima: event must keep the opening row's user, turn and tool");
      }
      const needsTurn = row.trigger_kind !== "settings_test";
      if (
        needsTurn
          ? !row.turn_id || !row.conversation_id || row.user_message_id !== `${row.turn_id}:user`
          : row.turn_id || row.conversation_id || row.user_message_id || row.tool !== "webhook"
      ) {
        throw new Error("memory store: tool_action_log_needs_turn");
      }
      if (row.event === "confirmation_required" && !row.confirmation_id) {
        throw new Error("memory store: tool_action_log_confirmation_link");
      }
      if (row.confirmation_id) {
        const c = store.confirmations.find((x) => x.id === row.confirmation_id);
        if (!c || c.action_id !== row.action_id || c.user_id !== row.user_id || c.turn_id !== row.turn_id) {
          throw new ToolLogConflictError("anima: confirmation does not belong to action");
        }
      }
      if (row.event === "started") {
        const ask = [...rows].reverse().find((r) => r.event === "confirmation_required");
        const c = ask && store.confirmations.find((x) => x.id === ask.confirmation_id);
        if (c && c.status !== "confirmed") throw new ToolLogConflictError("confirmation not confirmed");
      }
      const full: ToolLogRow = {
        reason: null,
        confirmation_id: null,
        result: {},
        target_host: null,
        resolved_ip: null,
        ...row,
        id: uuid(),
        created_at: new Date(now()).toISOString(),
      };
      store.log.push(full);
      return { ...full };
    },
    async listEvents(userId, actionId, afterSeq = 0) {
      return store.log
        .filter((r) => r.user_id === userId && r.action_id === actionId && r.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq)
        .map((r) => ({ ...r }));
    },
    async latestPerAction(userId, { characterId = null, limit, openOnly = false }) {
      const order: string[] = [];
      const latest = new Map<string, ToolLogRow>();
      for (const r of store.log) {
        if (r.user_id !== userId || (characterId && r.character_id !== characterId)) continue;
        if (!latest.has(r.action_id)) order.push(r.action_id);
        const prev = latest.get(r.action_id);
        if (!prev || r.seq > prev.seq) latest.set(r.action_id, r);
      }
      return order
        .reverse()
        .map((id) => latest.get(id)!)
        .filter((r) => !openOnly || !TERMINAL_TOOL_EVENTS.has(r.event))
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async createConfirmation(row) {
      const full: ConfirmationRow = {
        ...row,
        id: uuid(),
        status: "pending",
        decided_at: null,
        created_at: new Date(now()).toISOString(),
      };
      store.confirmations.push(full);
      return { ...full };
    },
    async getConfirmations(userId, ids) {
      return store.confirmations.filter((c) => c.user_id === userId && ids.includes(c.id)).map((c) => ({ ...c }));
    },
    async confirmationsForActions(userId, actionIds) {
      return store.confirmations.filter((c) => c.user_id === userId && actionIds.includes(c.action_id)).map((c) => ({ ...c }));
    },
    async openingRows(userId, actionIds) {
      return store.log.filter((r) => r.user_id === userId && actionIds.includes(r.action_id) && r.seq === 1).map((r) => ({ ...r }));
    },
    async decideConfirmation(userId, id, status) {
      const c = store.confirmations.find((x) => x.user_id === userId && x.id === id);
      if (!c || c.status !== "pending") return null;
      const expired = Date.parse(c.expires_at) <= now();
      if (status === "confirmed" && expired) return null;
      if (status === "expired" && !expired) return null;
      c.status = status;
      c.decided_at = new Date(now()).toISOString();
      return { ...c };
    },
  };
  return store;
}

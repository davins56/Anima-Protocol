import { Router } from "express";
import { profileWriteNeedsStewardCheck, sanitizeProfileWrite } from "../lib/safety/stewardGate";
import { userIsAdultAttested } from "../lib/safety/ageGate";
import { callerIsStewardCached } from "../lib/ownModel";
import { getAuth } from "@clerk/express";


import {
  chatTurns,
  db,
  userEntities,
  userProfiles,
  CHAT_MESSAGE,
  CHAT_SESSION,
  makeId,
  asObject,
  sessionIdEq,
  migrateSessionMessages,
  migrateSessionsMessages,
  ensureSchemaOnce,
  withTransientDbRetry,
  type MsgData,
} from "@workspace/db";
import { messageTurnId, turnMetadataReplaced } from "../lib/replyReplacement";
import { forgetDeletedMessage, unforgetDeletedMessage } from "../lib/mind/forgetMessage";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Request, Response, NextFunction } from "express";
import { addClient, removeClient, notifyUser } from "../lib/storeEvents";
import { presentEntityData } from "../lib/entityRecord";
import { logger } from "../lib/logger";
import { scenesEnabled } from "../lib/scenes/sceneState";
import { SceneOwnershipError } from "../lib/scenes/sceneStore";
import { claimsAwareness, keepStoredAwareness, restoredHeardBy, withHeardBy } from "../lib/scenes/awareness";
import {
  loadAwarenessScope,
  saveTombstones,
  stampNewRow,
  stampUnverifiedRow,
  type AwarenessScope,
} from "../lib/scenes/awarenessStore";
import {
  deleteAllPdfDocumentsForUser,
  deleteChatPdfsForSession,
  deleteLorePdfsForCharacter,
} from "../lib/pdf/store";

/**
 * PDF rows are cleaned up before a companion delete, a chat-session delete,
 * or a replace restore. Any failure here — a missing table, a dropped
 * connection, a statement timeout — must be logged and ignored. The entity
 * delete and the restore have already been requested and must still finish.
 * Chunks stay tied to documents by ON DELETE CASCADE; this only keeps the
 * cleanup from blocking that delete.
 */
async function bestEffortPdfCleanup(
  action: "companion_delete" | "chat_session_delete" | "replace_restore",
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    logger.error(
      { err, action },
      "PDF cleanup failed; the delete or restore will continue",
    );
  }
}

const router = Router();

// Every store endpoint is per-user: use modern Clerk Express auth. getAuth(req)
// reads the session populated by the global clerkMiddleware() mounted in app.ts
// (consistent with the chat/openai/storage routers).
function requireUser(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  let userId: string | null = null;
  try {
    userId = getAuth(req).userId;
  } catch (err) {
    logger.warn({ err }, "Clerk getAuth failed in store requireUser");
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  (req as Request & { userId: string }).userId = String(userId);
  next();
}

router.use(requireUser);

// Self-heal a blank / partially migrated Postgres on first authenticated store
// hit. After a successful inspect the isolate skips DDL entirely; the first
// request pays at most one information_schema lookup, not ~50 CREATE round-trips.
async function ensureSchemaMiddleware(
  _req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await withTransientDbRetry(() => ensureSchemaOnce());
    if (!result.ok) {
      logger.error(
        {
          missingBefore: result.missingBefore,
          createdTables: result.createdTables,
          errors: result.errors,
        },
        "Store schema ensure left required tables missing",
      );
    } else if (result.createdTables.length > 0) {
      logger.info(
        { createdTables: result.createdTables },
        "Store schema ensure created missing tables",
      );
    }
    next();
  } catch (err) {
    next(err);
  }
}

router.use(ensureSchemaMiddleware);
// Import and restore are legacy migration paths; never allow them to bypass
// the operator identity gate. Existing Character records remain untouched.
router.use((req, res, next) => {
  if (req.method === "POST" && (req.path === "/import" || req.path === "/restore")
    && req.body?.entities && Object.prototype.hasOwnProperty.call(req.body.entities, "OperatorAnima")) {
    res.status(403).json({ error: "OperatorAnima cannot be imported or restored through the generic store." });
    return;
  }
  next();
});




function getUserId(req: Request): string {
  return (req as Request & { userId: string }).userId;
}

// #763 (ANIMA_SITUATIONAL_SCENES): who heard a chat row is server-owned.
// Chat rows are only written through the /messages routes, which stamp it.
const GENERIC_CHAT_MESSAGE_ERROR = "Chat messages are written through /messages.";

function rejectGenericChatMessageWrite(entity: string, res: Response): boolean {
  if (entity !== CHAT_MESSAGE || !scenesEnabled()) return false;
  res.status(403).json({ error: GENERIC_CHAT_MESSAGE_ERROR });
  return true;
}

/**
 * With scenes on, a generic ChatSession write cannot carry message rows (the
 * legacy `messages` blob migrates into rows without a stamp) or rewrite the
 * session's shared memory (server-written, stamped per fact). Only a new
 * session's empty `shared_memory: []` passes. Flag off: unchanged.
 */
function guardGenericChatSessionWrite(entity: string, data: Record<string, unknown>, creating: boolean): Record<string, unknown> {
  if (entity !== CHAT_SESSION || !scenesEnabled()) return data;
  if (!("messages" in data) && !("shared_memory" in data)) return data;
  const copy = { ...data };
  delete copy.messages;
  const shared = copy.shared_memory;
  if (!(creating && Array.isArray(shared) && shared.length === 0)) delete copy.shared_memory;
  return copy;
}

/**
 * #763: import / backup-restore rows cannot prove who heard them. With
 * scenes on, a ChatMessage that claims a stamp, or that lands in a session
 * that ever had a scene, is heard by nobody; embedded legacy `messages` and
 * shared facts that claim a stamp likewise. Flag off: the record unchanged.
 */
async function guardBackupRecord(
  userId: string,
  entityName: string,
  record: Record<string, unknown>,
  scopes: Map<string, AwarenessScope>,
): Promise<Record<string, unknown>> {
  if (!scenesEnabled()) return record;
  // Another user's session id is rejected (SceneOwnershipError propagates);
  // any other read failure fails closed: the session counts as scened.
  const scopeFor = async (sessionId: string): Promise<AwarenessScope | null> => {
    const cached = scopes.get(sessionId);
    if (cached) return cached;
    try {
      const scope = await loadAwarenessScope(db, userId, sessionId);
      scopes.set(sessionId, scope);
      return scope;
    } catch (error) {
      if (error instanceof SceneOwnershipError) throw error;
      return null;
    }
  };
  const nowIso = new Date().toISOString();
  if (entityName === CHAT_MESSAGE) {
    const sessionId = String(record.session_id ?? "");
    if (!sessionId) return withHeardBy(record, []);
    const scope = await scopeFor(sessionId);
    return scope ? stampUnverifiedRow(scope, record, nowIso) : withHeardBy(record, []);
  }
  if (entityName === CHAT_SESSION) {
    const sessionId = String(record.id ?? "");
    const scope = sessionId ? await scopeFor(sessionId) : null;
    // Same rule as a standalone row: a claimed stamp, or a session that
    // already has a scene (or can't be read), means nobody heard it.
    const scened = !scope || scope.hasStoredScene;
    const guarded = guardBackupSharedMemory(record, scened);
    if (!Array.isArray(guarded.messages)) return guarded;
    return {
      ...guarded,
      messages: guarded.messages.map((m) =>
        m && typeof m === "object" && !Array.isArray(m) && (scened || claimsAwareness(m))
          ? withHeardBy(m as Record<string, unknown>, [], nowIso)
          : m,
      ),
    };
  }
  return record;
}

/**
 * Shared facts from a backup cannot prove who heard them: a claimed stamp,
 * or any fact restored into a scened session, becomes nobody.
 */
function guardBackupSharedMemory(record: Record<string, unknown>, scened: boolean): Record<string, unknown> {
  if (!Array.isArray(record.shared_memory)) return record;
  return {
    ...record,
    shared_memory: record.shared_memory.map((item) =>
      item && typeof item === "object" && !Array.isArray(item) && (scened || "heard_by" in (item as object))
        ? { ...(item as Record<string, unknown>), heard_by: [] }
        : item,
    ),
  };
}

/** Guard every backup record before anything is written; null = another user's session. */
async function guardBackupEntities(
  userId: string,
  entities: Record<string, unknown>,
): Promise<Record<string, unknown[]> | null> {
  const scopes = new Map<string, AwarenessScope>();
  const out: Record<string, unknown[]> = {};
  try {
    for (const [entityName, records] of Object.entries(entities)) {
      if (!Array.isArray(records)) continue;
      const guarded: unknown[] = [];
      for (const record of records) {
        guarded.push(
          record && typeof record === "object" && !Array.isArray(record)
            ? await guardBackupRecord(userId, entityName, record as Record<string, unknown>, scopes)
            : record,
        );
      }
      out[entityName] = guarded;
    }
  } catch (error) {
    if (error instanceof SceneOwnershipError) return null;
    throw error;
  }
  return out;
}

/** Bulk paths must not mint or overwrite an operator identity. */
function rejectOperatorAnimaBulk(entity: string, res: Response): boolean {
  if (entity !== "OperatorAnima") return false;
  res.status(403).json({ error: "Use single Anima creation." });
  return true;
}

// Push notifier: after ANY successful mutating request, signal the user's open
// SSE streams that their store changed. Hooking res "finish" (rather than
// instrumenting each route) means every current and future write path is
// covered automatically. GETs (including the SSE stream and /export) and any
// 4xx/5xx are ignored, so reads and failed writes never emit a signal.
function notifyOnWrite(req: Request, res: Response, next: NextFunction): void {
  const method = req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  res.on("finish", () => {
    if (res.statusCode < 400) {
      notifyUser(getUserId(req));
    }
  });
  next();
}

router.use(notifyOnWrite);

// --- Live push stream (SSE) -------------------------------------------------
// An authenticated Server-Sent Events stream. The client opens it while signed
// in and re-checks /revision whenever a "change" event arrives, making remote
// updates appear near-instantly instead of waiting for the next poll. The
// payload is just a nudge — real change detection / self-write suppression
// still happens client-side against /revision, so this is safe to fan out to
// all of a user's devices (including the one that made the write).
router.get("/events", (req: Request, res: Response) => {
  const userId = getUserId(req);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // Defeat proxy/buffering layers that would otherwise hold the stream.
    "X-Accel-Buffering": "no",
  });
  // Initial comment flushes headers and confirms the stream is live.
  res.write(": connected\n\n");

  addClient(userId, res);

  // Heartbeat keeps idle connections alive through proxy/idle timeouts and lets
  // the client detect a dead stream so it can fall back to polling.
  const heartbeat = setInterval(() => {
    try {
      res.write(": hb\n\n");
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    removeClient(userId, res);
  });
});

// The client relies on SDK-style querying: optional equality filters, a sort
// string ("field" ascending, "-field" descending) and a numeric limit. These
// are pushed all the way down into the SQL query (filter -> WHERE, sort ->
// ORDER BY, limit -> LIMIT) so reads stay fast and memory-light as a user's
// history grows, instead of loading every row and filtering/sorting in JS.

// JSONB field names come from the request (filter keys / the sort string). When
// the name is a plain identifier we inline it as a SQL literal so the planner
// can match the expression indexes on user_entities (a bind parameter would
// defeat them). Anything else falls back to a bound parameter — still correct,
// just not index-accelerated. The strict pattern keeps inlining injection-safe.
const SAFE_FIELD = /^[A-Za-z0-9_]+$/;
function fieldKey(field: string): SQL {
  return SAFE_FIELD.test(field) ? sql.raw(`'${field}'`) : sql`${field}::text`;
}

// Equality condition for one filter entry. Mirrors the client's JS
// `item[key] === value` exactly:
//  - scalars / null: compare the JSON sub-value by type AND value (jsonb `=`),
//    so `5` never matches `"5"` and a filter of `null` only matches a present
//    JSON null (an absent key yields SQL NULL, i.e. no match).
//  - objects/arrays: JS `===` is reference equality, which never matches a
//    freshly parsed filter value, so this is an impossible condition.
function filterCondition(key: string, value: unknown): SQL {
  if (value !== null && typeof value === "object") {
    return sql`false`;
  }
  return sql`${userEntities.data} -> ${fieldKey(key)} = ${JSON.stringify(value)}::jsonb`;
}

// Case-insensitive substring match on a JSON text field, mirroring the client's
// old in-memory `item[field]?.toLowerCase().includes(term.toLowerCase())`: an
// absent/non-string value never matches, and the term is matched literally
// (its LIKE wildcards are escaped) anywhere within the value. Pushed into SQL so
// search applies across the WHOLE history, not just the page already loaded.
function searchCondition(field: string, term: string): SQL {
  const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`);
  return sql`(${userEntities.data} ->> ${fieldKey(field)}) ilike ${`%${escaped}%`}`;
}

function parseSort(sort: string): { field: string; desc: boolean } {
  const desc = sort.startsWith("-");
  return { field: desc ? sort.slice(1) : sort, desc };
}

// ORDER BY parts for a "field" / "-field" sort string. Mirrors the client's JS
// comparator for a HOMOGENEOUS column: numeric compare when the JSON value is a
// number, otherwise a lexical compare ("C" collation = byte order, matching JS
// string `<`), with null/absent values always sorted last regardless of
// direction. (Mixed number/non-number columns can't be expressed as a single
// ORDER BY — see listEntities' fallback.)
function orderByParts(sort: string): SQL[] {
  const { field, desc } = parseSort(sort);
  const key = fieldKey(field);
  const tail = desc ? "desc nulls last" : "asc nulls last";
  // Numeric detection uses a regex on the TEXT projection, NOT
  // jsonb_typeof(data -> key): a bare jsonb `->` in the matching expression
  // index breaks the publish-time migration (see lib/db schema comment). The
  // regex `^-?[0-9]+([.][0-9]+)?$` matches the canonical decimal text a JSON
  // number serializes to via `->>`, so the `::numeric` cast is always safe.
  // This expression MUST stay byte-for-byte identical to the created/updated
  // sort indexes (lib/db/src/schema/index.ts) or the planner stops using them.
  return [
    sql`(case when (${userEntities.data} ->> ${key}) ~ '^-?[0-9]+([.][0-9]+)?$' then (${userEntities.data} ->> ${key})::numeric end) ${sql.raw(tail)}`,
    sql`(${userEntities.data} ->> ${key}) collate "C" ${sql.raw(tail)}`,
  ];
}

// Exact replica of the client's old in-memory comparator. Used ONLY as a
// fallback for mixed-type sort columns (see sortFieldIsMixed): that comparator
// decides numeric-vs-lexical per PAIR (numeric only when both values are
// numbers), which a single SQL ORDER BY cannot reproduce, so such columns are
// sorted in JS exactly as before. Null/absent always sort last either way.
function compareByField(field: string, desc: boolean) {
  return (a: Record<string, unknown>, b: Record<string, unknown>): number => {
    const av = a[field];
    const bv = b[field];
    if (av === bv) return 0;
    if (av === undefined || av === null) return 1;
    if (bv === undefined || bv === null) return -1;
    let cmp: number;
    if (typeof av === "number" && typeof bv === "number") {
      cmp = av - bv;
    } else {
      cmp = String(av) < String(bv) ? -1 : 1;
    }
    return desc ? -cmp : cmp;
  };
}

// Single source of truth for the limit guard, shared by the SQL and JS paths so
// they stay identical: only a finite, non-negative number truncates the result.
function withinLimit(limit: number | undefined): number | undefined {
  if (typeof limit === "number" && Number.isFinite(limit) && limit >= 0) {
    return Math.trunc(limit);
  }
  return undefined;
}

// Offset guard, mirroring withinLimit: a finite, positive number skips that many
// leading rows; anything else means "no offset" (0). Pushed into SQL so paging
// to a later page fetches only that page's rows instead of every row up to it.
function withinOffset(offset: number | undefined): number {
  if (typeof offset === "number" && Number.isFinite(offset) && offset > 0) {
    return Math.trunc(offset);
  }
  return 0;
}

// Does the sort field hold BOTH a number and a non-number (non-null) JSON value
// across the matching rows? Only then is the old comparator type-dependent per
// pair and impossible to push into a single ORDER BY. Runs only when sorting;
// returns two booleans (no row data) so it stays cheap.
async function sortFieldIsMixed(
  whereClause: SQL,
  field: string,
): Promise<boolean> {
  const key = fieldKey(field);
  const [row] = await withTransientDbRetry(() =>
    db
      .select({
        hasNumber: sql<boolean>`bool_or(jsonb_typeof(${userEntities.data} -> ${key}) = 'number')`,
        hasOther: sql<boolean>`bool_or(jsonb_typeof(${userEntities.data} -> ${key}) in ('string', 'boolean', 'object', 'array'))`,
      })
      .from(userEntities)
      .where(whereClause),
  );
  return Boolean(row?.hasNumber && row?.hasOther);
}

// Build the WHERE clause shared by list and count: per-user + per-entity scope
// plus the same equality-filter and substring-search semantics, so a count and
// a list of the same query always agree on which rows match.
function buildWhereClause(
  userId: string,
  entityName: string,
  filters: Record<string, unknown> | undefined,
  search: Record<string, unknown> | undefined,
): SQL {
  const conditions: SQL[] = [
    eq(userEntities.userId, userId),
    eq(userEntities.entityName, entityName),
  ];
  if (filters && typeof filters === "object") {
    for (const [k, v] of Object.entries(filters)) {
      conditions.push(filterCondition(k, v));
    }
  }
  if (search && typeof search === "object") {
    for (const [k, v] of Object.entries(search)) {
      // Only non-empty string terms add a constraint; anything else is a no-op
      // so an empty search box returns the full (paged) list unchanged.
      if (typeof v === "string" && v !== "") {
        conditions.push(searchCondition(k, v));
      }
    }
  }
  return and(...conditions) as SQL;
}

// Total number of rows matching a list query (ignoring limit/offset). Backs
// "jump to page N" pagers that need a grand total without loading every row —
// a single COUNT(*) over the same WHERE the list uses, so the two never drift.
async function countEntities(
  userId: string,
  entityName: string,
  filters: Record<string, unknown> | undefined,
  search: Record<string, unknown> | undefined,
): Promise<number> {
  const whereClause = buildWhereClause(userId, entityName, filters, search);
  const [row] = await withTransientDbRetry(() =>
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(userEntities)
      .where(whereClause),
  );
  return row?.count ?? 0;
}

async function listEntities(
  userId: string,
  entityName: string,
  filters: Record<string, unknown> | undefined,
  sort: string | undefined,
  limit: number | undefined,
  offset: number | undefined,
  search: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>[]> {
  const whereClause = buildWhereClause(userId, entityName, filters, search);
  const cap = withinLimit(limit);
  const off = withinOffset(offset);

  if (typeof sort === "string" && sort) {
    const { field, desc } = parseSort(sort);
    // Mixed-type column: reproduce the old JS comparator exactly. Filters are
    // still applied in SQL; only ordering + limit + offset happen in memory.
    // This path is for pathological data only — in practice a field is
    // consistently typed.
    if (await sortFieldIsMixed(whereClause, field)) {
      const mixedRows = await withTransientDbRetry(() =>
        db.select().from(userEntities).where(whereClause),
      );
      const data = mixedRows.map((r) => presentEntityData(r));
      data.sort(compareByField(field, desc));
      const end = cap === undefined ? undefined : off + cap;
      return off > 0 || end !== undefined ? data.slice(off, end) : data;
    }
  }

  let q = db.select().from(userEntities).where(whereClause).$dynamic();
  if (typeof sort === "string" && sort) {
    q = q.orderBy(...orderByParts(sort));
  }
  if (cap !== undefined) {
    q = q.limit(cap);
  }
  if (off > 0) {
    q = q.offset(off);
  }

  const rows = await withTransientDbRetry(() => q);
  return rows.map((r) => presentEntityData(r));
}

async function upsertEntity(
  userId: string,
  entityName: string,
  entityId: string,
  data: Record<string, unknown>,
): Promise<void> {
  await withTransientDbRetry(() =>
    db
      .insert(userEntities)
      .values({ userId, entityName, entityId, data: stripUndefined(data) })
      .onConflictDoUpdate({
        target: [
          userEntities.userId,
          userEntities.entityName,
          userEntities.entityId,
        ],
        set: { data: stripUndefined(data), updatedAt: new Date() },
      }),
  );
}

// node-postgres JSON serialization rejects `undefined` property values; strip
// them so client-provided character blobs cannot 500 the bulk-upsert path.
function stripUndefined(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// --- Bulk import (one-time local -> server migration) -----------------------
// Body: { entities: { [entityName]: record[] }, profile?: object }
// Only imports when the account has no server data yet, so it cannot clobber
// existing progress or run twice.
router.post("/import", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as {
    entities?: Record<string, Record<string, unknown>[]>;
    profile?: Record<string, unknown>;
  };

  // Gate ONLY on entities. The sign-in flow creates a profile row (display_name)
  // before this migration runs, so gating on the profile too would wrongly mark
  // the account "not empty" and skip importing legacy entity data on first login.
  const existing = await db
    .select({ id: userEntities.id })
    .from(userEntities)
    .where(eq(userEntities.userId, userId))
    .limit(1);

  if (existing.length > 0) {
    res.json({ imported: false, reason: "account_not_empty" });
    return;
  }

  let count = 0;
  // #763: guarded before anything is written (another user's session id is a 404).
  const entities = await guardBackupEntities(userId, body.entities || {});
  if (!entities) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  for (const [entityName, records] of Object.entries(entities)) {
    if (!Array.isArray(records)) continue;
    for (const rawRecord of records) {
      if (!rawRecord || typeof rawRecord !== "object") continue;
      const record = rawRecord as Record<string, unknown>;
      const entityId = String(record.id ?? makeId());
      await upsertEntity(userId, entityName, entityId, {
        ...record,
        id: entityId,
      });
      count += 1;
    }
  }

  // Merge the legacy local profile in WITHOUT clobbering values already set on
  // the server (e.g. the display_name written at sign-in takes precedence).
  if (body.profile && typeof body.profile === "object") {
    const [existingProfile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    const merged = {
      ...body.profile,
      ...((existingProfile?.data as Record<string, unknown>) ?? {}),
    };
    await db
      .insert(userProfiles)
      .values({ userId, data: merged })
      .onConflictDoUpdate({
        target: userProfiles.userId,
        set: { data: merged, updatedAt: new Date() },
      });
  }

  res.json({ imported: true, count });
});

// --- Restore (backup restore into a possibly non-empty account) -------------
// Body: { entities: { [entityName]: record[] }, profile?: object, mode }
// Unlike /import (which refuses any non-empty account), /restore is the
// user-driven "Restore From Backup" path and works regardless of existing data:
//   - mode "merge":   upsert every backup record by id over the current data,
//                     leaving records not present in the backup untouched. The
//                     backup profile is overlaid on top of the existing profile
//                     (backup values win, existing-only keys are kept).
//   - mode "replace": wipe ALL of the user's existing entities, then insert the
//                     backup, and overwrite the profile with the backup profile.
// Replace runs in a transaction so a failure never leaves the account half-wiped.
router.post("/restore", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as {
    entities?: Record<string, Record<string, unknown>[]>;
    profile?: Record<string, unknown>;
    mode?: string;
  };

  const mode = body.mode === "replace" ? "replace" : "merge";
  const entities = body.entities;
  if (!entities || typeof entities !== "object" || Array.isArray(entities)) {
    res.status(400).json({ error: "Invalid backup: missing entities" });
    return;
  }

  // #763: scopes are read before the transaction (they live in chat_sessions).
  const guarded = await guardBackupEntities(userId, entities);
  if (!guarded) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  const guardedEntities = guarded as Record<string, Record<string, unknown>[]>;

  const result = await db.transaction(async (tx) => {
    if (mode === "replace") {
      await tx.delete(userEntities).where(eq(userEntities.userId, userId));
    }

    let count = 0;
    for (const [entityName, records] of Object.entries(guardedEntities)) {
      if (!Array.isArray(records)) continue;
      // ChatMessage rows are NOT a plain upsert-by-id (see below): merging a
      // backup whose message ids differ from the local ones would insert them
      // ALONGSIDE the local rows, leaving two interleaved sets that share the
      // same per-session seq values. They are restored separately, per session.
      if (entityName === CHAT_MESSAGE) continue;
      for (const record of records) {
        if (!record || typeof record !== "object") continue;
        const entityId = String(record.id ?? makeId());
        await tx
          .insert(userEntities)
          .values({ userId, entityName, entityId, data: { ...record, id: entityId } })
          .onConflictDoUpdate({
            target: [
              userEntities.userId,
              userEntities.entityName,
              userEntities.entityId,
            ],
            set: { data: { ...record, id: entityId }, updatedAt: new Date() },
          });
        count += 1;
      }
    }

    // Chat messages are keyed by their own message id and ordered by a
    // per-session integer `seq`. Restoring them wholesale per session keeps the
    // history single and gapless:
    //   - merge: for every session the backup contains, delete that session's
    //     existing ChatMessage rows first so the backup REPLACES them rather
    //     than interleaving (which would duplicate seq). Sessions the backup
    //     never mentions are left untouched, preserving merge semantics.
    //   - replace: the whole table was already wiped above, so just insert.
    // Either way the backup's messages are re-seq'd 0..n-1 by their stored seq,
    // guaranteeing a gapless, unambiguous order regardless of the source.
    const chatRecords = guardedEntities[CHAT_MESSAGE];
    if (Array.isArray(chatRecords)) {
      const bySession = new Map<string, MsgData[]>();
      for (const record of chatRecords) {
        if (!record || typeof record !== "object") continue;
        const sessionId = String((record as MsgData).session_id ?? "");
        if (!sessionId) continue;
        const list = bySession.get(sessionId);
        if (list) list.push(record as MsgData);
        else bySession.set(sessionId, [record as MsgData]);
      }
      for (const [sessionId, msgs] of bySession) {
        if (mode === "merge") {
          await tx
            .delete(userEntities)
            .where(
              and(
                eq(userEntities.userId, userId),
                eq(userEntities.entityName, CHAT_MESSAGE),
                sessionIdEq(sessionId),
              ),
            );
        }
        msgs.sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
        let i = 0;
        for (const msg of msgs) {
          const entityId = String(msg.id ?? makeId());
          const data: MsgData = {
            ...msg,
            id: entityId,
            session_id: sessionId,
            seq: i,
          };
          await tx
            .insert(userEntities)
            .values({ userId, entityName: CHAT_MESSAGE, entityId, data })
            .onConflictDoUpdate({
              target: [
                userEntities.userId,
                userEntities.entityName,
                userEntities.entityId,
              ],
              set: { data, updatedAt: new Date() },
            });
          count += 1;
          i += 1;
        }
      }
    }

    if (body.profile && typeof body.profile === "object") {
      const [existingProfile] = await tx
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      // Replace: the backup profile wins outright. Merge: overlay the backup
      // on top of the existing profile so backup values win but existing-only
      // keys (e.g. a display_name the backup lacks) are preserved.
      const merged =
        mode === "replace"
          ? body.profile
          : {
              ...((existingProfile?.data as Record<string, unknown>) ?? {}),
              ...body.profile,
            };
      await tx
        .insert(userProfiles)
        .values({ userId, data: merged })
        .onConflictDoUpdate({
          target: userProfiles.userId,
          set: { data: merged, updatedAt: new Date() },
        });
    }

    return count;
  });

  if (mode === "replace") {
    // PDF chunks are not part of the entity backup. A full replace should
    // not leave the previous account's files attached to the new data.
    // Failure here must not undo the restore that just committed.
    await bestEffortPdfCleanup("replace_restore", () =>
      deleteAllPdfDocumentsForUser(userId),
    );
  }

  res.json({ restored: true, mode, count: result });
});

// --- Bulk export ------------------------------------------------------------
// Returns every entity record for the signed-in user, grouped by entity name,
// plus the profile. The shape is the same one /import consumes so a backup can
// be restored after a factory reset (which leaves the account empty).
router.get("/export", async (req, res) => {
  const userId = getUserId(req);

  const rows = await db
    .select()
    .from(userEntities)
    .where(eq(userEntities.userId, userId));

  const entities: Record<string, Record<string, unknown>[]> = {};
  for (const row of rows) {
    const name = row.entityName;
    if (!entities[name]) entities[name] = [];
    entities[name].push(row.data as Record<string, unknown>);
  }

  const [profileRow] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  res.json({
    version: 1,
    exported_at: new Date().toISOString(),
    entities,
    profile: profileRow ? (profileRow.data as Record<string, unknown>) : null,
  });
});

// --- Revision (cheap change token for cross-device live sync) ----------------
// Returns a small token derived from the account's entity row count plus the
// most recent updatedAt (entities and profile). Any create/update/delete shifts
// the token, so a client can poll this one endpoint to detect that something
// changed on another device without refetching every entity. It is intentionally
// O(1)-ish (a single aggregate query + a profile lookup), unlike /export.
router.get("/revision", async (req, res) => {
  const userId = getUserId(req);

  // extract(epoch ...) keeps sub-millisecond (microsecond) precision as text so
  // two writes in the same millisecond still shift the token. ::text avoids any
  // driver-dependent Date parsing that could truncate precision.
  const [agg] = await db
    .select({
      count: sql<number>`count(*)::int`,
      maxEpoch: sql<string>`coalesce(extract(epoch from max(${userEntities.updatedAt}))::text, '0')`,
    })
    .from(userEntities)
    .where(eq(userEntities.userId, userId));

  const [profile] = await db
    .select({
      epoch: sql<string>`coalesce(extract(epoch from ${userProfiles.updatedAt})::text, '0')`,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  const count = agg?.count ?? 0;
  const entitiesRev = agg?.maxEpoch ?? "0";
  const profileRev = profile?.epoch ?? "0";

  res.json({ revision: `${count}:${entitiesRev}:${profileRev}` });
});

// --- Profile (per-user settings record) -------------------------------------
router.get("/profile", async (req, res) => {
  const userId = getUserId(req);
  const [row] = await withTransientDbRetry(() =>
    db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1),
  );
  res.json(row ? (row.data as Record<string, unknown>) : null);
});

router.put("/profile", async (req, res) => {
  const userId = getUserId(req);
  const raw = (req.body ?? {}) as Record<string, unknown>;
  // Server-side safety gates (P1-6 + adult age gate): the profile is
  // owner-writable JSON, so steward grant flags and adult mode are
  // re-checked here rather than trusted from the client.
  const rawSettings = (raw.settings ?? {}) as Record<string, unknown>;
  const isSteward = profileWriteNeedsStewardCheck(raw)
    ? await callerIsStewardCached({ userId, sessionClaims: getAuth(req).sessionClaims }).catch(() => false)
    : false;
  const adultAttested =
    rawSettings.adult_content_enabled === true ? await userIsAdultAttested(userId) : false;
  const { data, stripped } = sanitizeProfileWrite(raw, { isSteward, adultAttested });
  if (stripped.length) logger.info({ stripped }, "profile write: server-gated fields reset");
  const [row] = await db
    .insert(userProfiles)
    .values({ userId, data })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: { data, updatedAt: new Date() },
    })
    .returning();
  res.json(row.data as Record<string, unknown>);
});

// --- Saved/ongoing sessions in user profile --------------------------------
// Stored inside user_profiles.data under `ongoing_sessions`.
// This list is intended to preserve “conversation continuity” across reloads
// and devices (without resetting the thread).
function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(String).filter(Boolean);
}

router.get("/profile/ongoing-sessions", async (req, res) => {
  const userId = getUserId(req);
  const [row] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  const data = (row?.data ?? {}) as Record<string, unknown>;
  const ids = normalizeIdList((data as Record<string, unknown>).ongoing_sessions);
  res.json({ ongoing_sessions: ids });
});

router.put("/profile/ongoing-sessions", async (req, res) => {
  const userId = getUserId(req);
  const body = (req.body ?? {}) as { session_ids?: string[]; action?: string; session_id?: string };

  // Support both payload styles:
  //  - { session_ids: [...] }
  //  - { action: 'add'|'remove', session_id: '...' }
  const now = new Date();

  const [existingRow] = await db
    .select({ data: userProfiles.data })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  const existingData = ((existingRow?.data ?? {}) as Record<string, unknown>) || {};
  const current = normalizeIdList(existingData.ongoing_sessions);

  let next = current;

  if (Array.isArray(body.session_ids)) {
    next = normalizeIdList(body.session_ids);
  } else if (body.action === "add" && body.session_id) {
    const sid = String(body.session_id);
    next = [sid, ...current.filter((x) => x !== sid)];
  } else if (body.action === "remove" && body.session_id) {
    const sid = String(body.session_id);
    next = current.filter((x) => x !== sid);
  }

  // Cap to a reasonable size to keep profile payload small.
  next = next.slice(0, 20);

  const merged = {
    ...existingData,
    ongoing_sessions: next,
  } as Record<string, unknown>;

  await db
    .insert(userProfiles)
    .values({ userId, data: merged })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: { data: merged, updatedAt: now },
    });

  res.json({ ongoing_sessions: next });
});


// --- Chat messages (stored as individual rows) ------------------------------
// Chat messages used to live as one big JSONB `messages` array on each
// ChatSession record, so every append/edit rewrote the whole history and reads
// loaded all of it. They now live as their own rows (entity_name 'ChatMessage')
// keyed by `session_id` and ordered by a per-session integer `seq`, so an
// append inserts ONE row, reads can page, and the chat UI is otherwise
// unchanged. Existing sessions are migrated transparently on first access.
//
// These routes are registered before the generic /:entity routes so the literal
// "messages" segment wins over the entity wildcard.
//
// The chat-message storage model (entity names, the per-session id predicate,
// id/object helpers and the lazy blob->rows migration) lives in @workspace/db
// as the single source of truth so this router and the one-time backfill share
// identical semantics. `migrateSessionMessages` (imported above) is the lazy,
// transaction-scoped, advisory-locked migration the routes call on first
// access; the backfill applies the exact same function to every user's data.
type Row = typeof userEntities.$inferSelect;

// Read one session's messages ordered by seq. Paging contract:
//   (no limit)            -> the whole history, ascending seq
//   limit=N               -> the most recent N messages, ascending seq
//   limit=N & before_seq  -> the N messages with seq < before_seq, ascending
// "most recent N" is fetched desc+limit then reversed so the client always gets
// chronological order regardless of which page it asked for.
async function readMessages(
  userId: string,
  sessionId: string,
  limit: number | undefined,
  beforeSeq: number | undefined,
): Promise<MsgData[]> {
  const conds: SQL[] = [
    eq(userEntities.userId, userId),
    eq(userEntities.entityName, CHAT_MESSAGE),
    sessionIdEq(sessionId),
  ];
  if (beforeSeq !== undefined) {
    conds.push(sql`(${userEntities.data} ->> 'seq')::numeric < ${beforeSeq}`);
  }
  const cap = withinLimit(limit);
  if (cap === undefined) {
    const rows = await db
      .select()
      .from(userEntities)
      .where(and(...conds))
      .orderBy(sql`(${userEntities.data} ->> 'seq')::numeric asc`);
    return rows.map((r) => r.data as MsgData);
  }
  const rows = await db
    .select()
    .from(userEntities)
    .where(and(...conds))
    .orderBy(sql`(${userEntities.data} ->> 'seq')::numeric desc`)
    .limit(cap);
  return rows.map((r) => r.data as MsgData).reverse();
}

// GET /messages?session_id=&limit=&before_seq= — paged read (migrates on first
// access). Returned messages are always in ascending seq (chronological) order.
router.get("/messages", async (req, res) => {
  const userId = getUserId(req);
  const sessionId =
    typeof req.query.session_id === "string" ? req.query.session_id : "";
  if (!sessionId) {
    res.status(400).json({ error: "session_id is required" });
    return;
  }
  const limit =
    typeof req.query.limit === "string" && req.query.limit !== ""
      ? Number(req.query.limit)
      : undefined;
  const beforeSeq =
    typeof req.query.before_seq === "string" && req.query.before_seq !== ""
      ? Number(req.query.before_seq)
      : undefined;

  await db.transaction((tx) => migrateSessionMessages(tx, userId, sessionId));
  const messages = await readMessages(userId, sessionId, limit, beforeSeq);
  res.json(messages);
});

// POST /messages/by-sessions { ids: [] } — batch hydration for the client's
// transparent ChatSession.list()/get() message attachment. Migrates each
// session then returns { [sessionId]: message[] } in one query.
router.post("/messages/by-sessions", async (req, res) => {
  const userId = getUserId(req);
  const ids = Array.isArray(req.body?.ids)
    ? (req.body.ids as unknown[]).map(String)
    : [];
  const bySession: Record<string, MsgData[]> = {};
  for (const id of ids) bySession[id] = [];
  if (ids.length === 0) {
    res.json(bySession);
    return;
  }

  await db.transaction((tx) => migrateSessionsMessages(tx, userId, ids));

  const rows = await db
    .select()
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_MESSAGE),
        inArray(sql`(${userEntities.data} ->> 'session_id')`, ids),
      ),
    )
    .orderBy(sql`(${userEntities.data} ->> 'seq')::numeric asc`);

  for (const r of rows) {
    const d = r.data as MsgData;
    const sid = String(d.session_id);
    if (!bySession[sid]) bySession[sid] = [];
    bySession[sid].push(d);
  }
  res.json(bySession);
});

// POST /messages/counts { ids: [] } — batch message COUNT per session. Backs
// metadata-only lists (e.g. the Y/n Stories Library cards and Lore Archives'
// XP/rank totals) that need each session's message total without hydrating the
// full history. Migrates each session first (same as by-sessions) so a legacy
// blob session reports an accurate count, then returns { [sessionId]: number }
// from one grouped query.
router.post("/messages/counts", async (req, res) => {
  const userId = getUserId(req);
  const ids = Array.isArray(req.body?.ids)
    ? (req.body.ids as unknown[]).map(String)
    : [];
  const counts: Record<string, number> = {};
  for (const id of ids) counts[id] = 0;
  if (ids.length === 0) {
    res.json(counts);
    return;
  }

  await db.transaction((tx) => migrateSessionsMessages(tx, userId, ids));

  const rows = await db
    .select({
      sid: sql<string>`(${userEntities.data} ->> 'session_id')`,
      count: sql<number>`count(*)::int`,
    })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_MESSAGE),
        inArray(sql`(${userEntities.data} ->> 'session_id')`, ids),
      ),
    )
    .groupBy(sql`(${userEntities.data} ->> 'session_id')`);

  for (const r of rows) {
    counts[String(r.sid)] = Number(r.count) || 0;
  }
  res.json(counts);
});

type StoreTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A late write must not put back a companion reply the user already replaced.
 * His existing line stays: it is the prompt this retry is answering, and
 * dropping it would delete the row because replace only keeps what it writes.
 * A user line that is not already stored is a later turn from the discarded
 * suffix, so `blockNewUser` refuses to insert it again.
 */
async function nonUserTurnIsReplaced(
  tx: StoreTx,
  userId: string,
  message: MsgData,
  opts?: { blockNewUser?: boolean; replaced?: Map<string, boolean> },
): Promise<boolean> {
  const turnId = messageTurnId(message);
  if (!turnId) return false;
  if (message.role === "user" && !opts?.blockNewUser) return false;
  let replaced = opts?.replaced?.get(turnId);
  if (replaced == null) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`chat-turn:${turnId}`}))`);
    const [turn] = await tx
      .select({ metadata: chatTurns.metadata })
      .from(chatTurns)
      .where(and(eq(chatTurns.id, turnId), eq(chatTurns.userId, userId)))
      .limit(1);
    replaced = Boolean(turn && turnMetadataReplaced(turn.metadata));
    opts?.replaced?.set(turnId, replaced);
  }
  return replaced;
}

// POST /messages { session_id, message } — append ONE message. The server
// assigns the next seq atomically (within a transaction) so an append never has
// to send or rewrite the existing history. This is the hot path.
router.post("/messages", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as { session_id?: string; message?: unknown };
  const sessionId = body.session_id;
  if (!sessionId || !body.message) {
    res.status(400).json({ error: "session_id and message are required" });
    return;
  }
  const created = await db.transaction(async (tx) => {
    await migrateSessionMessages(tx, userId, sessionId);
    const [agg] = await tx
      .select({
        maxSeq: sql<string>`coalesce(max((${userEntities.data} ->> 'seq')::numeric), -1)`,
      })
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, CHAT_MESSAGE),
          sessionIdEq(sessionId),
        ),
      );
    const seq = Number(agg?.maxSeq ?? -1) + 1;
    const now = new Date().toISOString();
    const msg = asObject(body.message);
    const id = String(msg.id ?? makeId());
    let data: MsgData = {
      ...msg,
      id,
      session_id: sessionId,
      seq,
      created_date: msg.created_date ?? now,
      updated_date: now,
    };
    if (await nonUserTurnIsReplaced(tx, userId, data)) return null;
    // #763: the server stamps heard_by; the client's value is never read.
    let scope: AwarenessScope | null = null;
    let consumed: string[] = [];
    if (scenesEnabled()) {
      scope = await loadAwarenessScope(tx, userId, sessionId);
      const stamped = await stampNewRow(tx, userId, scope, data, now);
      data = stamped.row;
      consumed = stamped.consumed;
    }
    await tx.insert(userEntities).values({
      userId,
      entityName: CHAT_MESSAGE,
      entityId: id,
      data,
    });
    if (scope && consumed.length) await saveTombstones(tx, userId, scope, { consumed, now: new Date() });
    return data;
  }).catch((error: unknown) => {
    if (error instanceof SceneOwnershipError) return "not_found" as const;
    throw error;
  });
  if (created === "not_found") {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  if (!created) {
    res.status(409).json({ error: "Turn was replaced" });
    return;
  }
  res.status(201).json(created);
});

// POST /messages/batch { session_id, messages[] } — append up to
// MESSAGE_BATCH_MAX rows in order, in one transaction. Used by the story
// importer: a long Y/n chat (thousands of lines) in a single ChatSession
// create outran the client's write budget, so it now goes in pieces.
// Scenes on: refused, because imported rows cannot prove who heard them (#763).
const MESSAGE_BATCH_MAX = 500;
router.post("/messages/batch", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as { session_id?: unknown; messages?: unknown };
  const sessionId = String(body.session_id || "").trim();
  const list = Array.isArray(body.messages) ? body.messages : null;
  if (!sessionId || !list || list.length === 0) {
    res.status(400).json({ error: "session_id and a non-empty messages array are required" });
    return;
  }
  if (list.length > MESSAGE_BATCH_MAX) {
    res.status(400).json({ error: `At most ${MESSAGE_BATCH_MAX} messages per batch` });
    return;
  }
  if (scenesEnabled()) {
    res.status(409).json({ error: "Batch append is unavailable while scenes are on" });
    return;
  }
  const [session] = await db
    .select({ id: userEntities.entityId })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_SESSION),
        eq(userEntities.entityId, sessionId),
      ),
    )
    .limit(1);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    await migrateSessionMessages(tx, userId, sessionId);
    const [agg] = await tx
      .select({
        maxSeq: sql<string>`coalesce(max((${userEntities.data} ->> 'seq')::numeric), -1)`,
      })
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, CHAT_MESSAGE),
          sessionIdEq(sessionId),
        ),
      );
    let seq = Number(agg?.maxSeq ?? -1) + 1;
    const now = new Date().toISOString();
    const rows = list.map((raw) => {
      const msg = { ...asObject(raw) };
      delete msg.is_streaming;
      delete msg.is_typing;
      delete msg.heard_by;
      const id = String(msg.id ?? makeId());
      const data: MsgData = {
        ...msg,
        id,
        session_id: sessionId,
        seq: seq++,
        created_date: msg.created_date ?? now,
        updated_date: now,
      };
      return { userId, entityName: CHAT_MESSAGE, entityId: id, data };
    });
    for (let i = 0; i < rows.length; i += 250) {
      await tx.insert(userEntities).values(rows.slice(i, i + 250));
    }
    return { inserted: rows.length, last_seq: seq - 1 };
  });
  notifyUser(userId);
  res.status(201).json(result);
});

// DELETE /messages/:id?session_id= — delete ONE message row. The trash can
// used to rewrite the whole history through /messages/replace (one upsert and
// one replaced-turn check per message), which on a 100+ message chat outran
// the client's 8s write budget and was cancelled, so nothing was deleted.
// Rows are scoped by user_id, so a caller can only delete their own messages.
// What the mind learned from the message is forgotten best effort (see
// lib/mind/forgetMessage); a missing memory table never fails the delete.
router.delete("/messages/:messageId", async (req, res) => {
  const userId = getUserId(req);
  const messageId = String(req.params.messageId || "").trim();
  const sessionId = String(req.query.session_id || "").trim();
  if (!messageId || !sessionId) {
    res.status(400).json({ error: "session_id and message id are required" });
    return;
  }
  const deleted = await withTransientDbRetry(() =>
    db.transaction(async (tx) => {
      await migrateSessionMessages(tx, userId, sessionId);
      const removed = await tx
        .delete(userEntities)
        .where(
          and(
            eq(userEntities.userId, userId),
            eq(userEntities.entityName, CHAT_MESSAGE),
            eq(userEntities.entityId, messageId),
            sessionIdEq(sessionId),
          ),
        )
        .returning({ data: userEntities.data });
      const row = removed[0] ? (removed[0].data as MsgData) : null;
      // #763 R1: the tombstone is written in the delete's own transaction.
      if (row && scenesEnabled()) {
        const scope = await loadAwarenessScope(tx, userId, sessionId);
        await saveTombstones(tx, userId, scope, { added: [row], now: new Date() });
      }
      return row;
    }),
  );
  if (!deleted) {
    // Already gone (a second tap, or another device) is still "deleted".
    res.status(404).json({ error: "Message not found" });
    return;
  }
  let forgotten = 0;
  try {
    forgotten = await forgetDeletedMessage({
      userId,
      sessionId,
      message: {
        id: messageId,
        role: deleted.role,
        seq: deleted.seq,
        turnId: messageTurnId(deleted) || null,
      },
    });
  } catch (error) {
    logger.warn({ error, sessionId }, "Deleted message; could not retract what the mind learned from it");
  }
  res.json({ deleted: true, id: messageId, seq: deleted.seq ?? null, forgotten });
});

// POST /messages/restore { session_id, message } — Undo for the delete above.
// Puts the row back with its original id and seq (the gap it left is still
// free), and re-appends what the mind forgot.
router.post("/messages/restore", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as { session_id?: string; message?: unknown };
  const sessionId = String(body.session_id || "").trim();
  const msg = asObject(body.message);
  const messageId = msg.id != null ? String(msg.id) : "";
  if (!sessionId || !messageId) {
    res.status(400).json({ error: "session_id and message.id are required" });
    return;
  }
  // Client-only view flags never belong on a stored row.
  const stored: Record<string, unknown> = { ...msg };
  delete stored.is_streaming;
  delete stored.is_typing;
  let data: MsgData = { ...stored, id: messageId, session_id: sessionId, updated_date: new Date().toISOString() };
  if (scenesEnabled()) {
    // #763 R1: heard_by comes only from the tombstone the delete wrote, and
    // only while the content is unchanged; otherwise nobody hears it. Under
    // the session lock, so a concurrent delete / replace / restore serializes.
    const outcome = await withTransientDbRetry(() =>
      db.transaction(async (tx) => {
        await migrateSessionMessages(tx, userId, sessionId);
        const [present] = await tx
          .select({ data: userEntities.data })
          .from(userEntities)
          .where(
            and(
              eq(userEntities.userId, userId),
              eq(userEntities.entityName, CHAT_MESSAGE),
              eq(userEntities.entityId, messageId),
            ),
          )
          .limit(1);
        if (present) return { row: present.data as MsgData };
        const scope = await loadAwarenessScope(tx, userId, sessionId);
        const nowIso = new Date().toISOString();
        const row = withHeardBy(data, restoredHeardBy(data, scope.tombstones[messageId]), nowIso);
        await tx.insert(userEntities).values({ userId, entityName: CHAT_MESSAGE, entityId: messageId, data: row });
        if (scope.tombstones[messageId]) {
          await saveTombstones(tx, userId, scope, { consumed: [messageId], now: new Date() });
        }
        return { row };
      }),
    ).catch((error: unknown) => {
      if (error instanceof SceneOwnershipError) return null;
      throw error;
    });
    if (!outcome) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    data = outcome.row;
  } else {
  await withTransientDbRetry(() =>
    db
      .insert(userEntities)
      .values({ userId, entityName: CHAT_MESSAGE, entityId: messageId, data })
      .onConflictDoNothing(),
  );
  }
  try {
    await unforgetDeletedMessage(userId, messageId);
  } catch (error) {
    logger.warn({ error, sessionId }, "Restored message; could not restore what the mind had forgotten");
  }
  res.status(201).json(data);
});

/** Snapshot first, then stored rows whose ids are not in it, in seq order. */
function messagesKeepingArrivals(snapshot: unknown[], current: Row[]): unknown[] {
  const base = snapshot.map((raw) => asObject(raw));
  const ids = new Set(
    base
      .map((message) => (message.id != null ? String(message.id) : ""))
      .filter(Boolean),
  );
  const extras = current
    .map((row) => row.data as MsgData)
    .filter((message) => message.id != null && !ids.has(String(message.id)))
    .sort((a, b) => {
      const aSeq = Number(a.seq);
      const bSeq = Number(b.seq);
      const aNum = Number.isFinite(aSeq) ? aSeq : Number.MAX_SAFE_INTEGER;
      const bNum = Number.isFinite(bSeq) ? bSeq : Number.MAX_SAFE_INTEGER;
      return aNum - bNum;
    });
  return extras.length > 0 ? [...base, ...extras] : snapshot;
}

// POST /messages/replace { session_id, messages } — reconcile a full message
// array against the stored rows. Backs the client's ChatSession.update({messages})
// compatibility shim so the existing edit/delete/rewind flows keep working
// unchanged. It diffs by message id so an edit updates ONE row, a rewind deletes
// only the trimmed tail, etc. (rather than rewriting every row), and reassigns
// seq by array position so order always follows the array.
// `keep_arrivals` unions that array with rows already stored, inside this
// transaction, after the session lock. An append waits on that lock, so it
// cannot land between a read and this write and then be deleted.
router.post("/messages/replace", async (req, res) => {
  const userId = getUserId(req);
  const body = req.body as {
    session_id?: string;
    messages?: unknown;
    keep_arrivals?: unknown;
  };
  const sessionId = body.session_id;
  if (!sessionId || !Array.isArray(body.messages)) {
    res.status(400).json({ error: "session_id and messages[] are required" });
    return;
  }
  const requested = body.messages as unknown[];
  const keepArrivals = body.keep_arrivals === true;
  const out = await db.transaction(async (tx) => {
    await migrateSessionMessages(tx, userId, sessionId);
    const current: Row[] = await tx
      .select()
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, CHAT_MESSAGE),
          sessionIdEq(sessionId),
        ),
      );
    const incoming = keepArrivals
      ? messagesKeepingArrivals(requested, current)
      : requested;
    const currentById = new Map<string, Row>();
    for (const r of current) currentById.set(String((r.data as MsgData).id), r);

    const turnIds: string[] = [];
    for (const raw of incoming) {
      const turnId = messageTurnId(asObject(raw));
      if (turnId && !turnIds.includes(turnId)) turnIds.push(turnId);
    }
    turnIds.sort();
    for (const turnId of turnIds) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`chat-turn:${turnId}`}))`);
    }

    const now = new Date().toISOString();
    const kept = new Set<string>();
    const result: MsgData[] = [];
    const replacedTurns = new Map<string, boolean>();
    // #763 R1: existing ids keep their stored heard_by byte-for-byte; new ids
    // are stamped (tombstone > turn stamp > current scene); rows this replace
    // deletes leave tombstones, all in this transaction.
    const scope: AwarenessScope | null = scenesEnabled()
      ? await loadAwarenessScope(tx, userId, sessionId)
      : null;
    const consumed: string[] = [];
    let i = 0;
    for (const raw of incoming) {
      const msg = asObject(raw);
      const existingId =
        msg.id != null && currentById.has(String(msg.id))
          ? String(msg.id)
          : null;
      const id = existingId ?? String(msg.id ?? makeId());
      const prev = existingId
        ? (currentById.get(existingId)!.data as MsgData)
        : null;
      let data: MsgData = {
        ...msg,
        id,
        session_id: sessionId,
        seq: i,
        created_date: prev?.created_date ?? msg.created_date ?? now,
        updated_date: now,
      };
      let consumes: string[] = [];
      if (scope) {
        if (prev) data = keepStoredAwareness(data, prev);
        else {
          const stamped = await stampNewRow(tx, userId, scope, data, now);
          data = stamped.row;
          consumes = stamped.consumed;
        }
      }
      if (
        await nonUserTurnIsReplaced(tx, userId, data, {
          blockNewUser: data.role === "user" && !existingId,
          replaced: replacedTurns,
        })
      ) {
        continue;
      }
      // A row that is not written keeps its tombstone for a later restore.
      consumed.push(...consumes);
      await tx
        .insert(userEntities)
        .values({ userId, entityName: CHAT_MESSAGE, entityId: id, data })
        .onConflictDoUpdate({
          target: [
            userEntities.userId,
            userEntities.entityName,
            userEntities.entityId,
          ],
          set: { data, updatedAt: new Date() },
        });
      kept.add(id);
      result.push(data);
      i += 1;
    }
    const removedRows: MsgData[] = [];
    for (const r of current) {
      const rid = String((r.data as MsgData).id);
      if (!kept.has(rid)) {
        removedRows.push(r.data as MsgData);
        await tx
          .delete(userEntities)
          .where(
            and(
              eq(userEntities.userId, userId),
              eq(userEntities.entityName, CHAT_MESSAGE),
              eq(userEntities.entityId, rid),
            ),
          );
      }
    }
    if (scope && (removedRows.length || consumed.length)) {
      await saveTombstones(tx, userId, scope, {
        added: removedRows.filter((row) => !consumed.includes(String(row.id))),
        consumed: consumed.filter((id) => !removedRows.some((row) => String(row.id) === id)),
        now: new Date(),
      });
    }
    return result;
  }).catch((error: unknown) => {
    if (error instanceof SceneOwnershipError) return null;
    throw error;
  });
  if (!out) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(out);
});

// OperatorAnima is the unique operator-bound identity, distinct from story Characters.
// Serialise writes so two devices cannot mint a second Anima concurrently.
async function createOperatorAnima(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = getUserId(req);
    const steward = await callerIsStewardCached({ userId });
    const data = (req.body ?? {}) as Record<string, unknown>;
    const record = await withTransientDbRetry(() => db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext('operator-anima'))`);
      if (!steward) {
        const existing = await tx.select({ id: userEntities.entityId }).from(userEntities)
          .where(and(eq(userEntities.userId, userId), eq(userEntities.entityName, "OperatorAnima"))).limit(1);
        if (existing.length) return null;
      }
      const id = makeId();
      const now = new Date().toISOString();
      const result = { ...data, id, created_date: now, updated_date: now };
      await tx.insert(userEntities).values({ userId, entityName: "OperatorAnima", entityId: id, data: result });
      return result;
    }));
    if (!record) { res.status(409).json({ error: "Each operator may own only one Anima." }); return; }
    res.status(201).json(record);
  } catch (err) { next(err); }
}
router.post("/OperatorAnima", createOperatorAnima);
// Block generic bulk and upsert endpoints from bypassing the ownership gate.
router.post("/OperatorAnima/bulk", (_req, res) => res.status(403).json({ error: "Use single Anima creation." }));
router.post("/OperatorAnima/bulk-upsert", (_req, res) => res.status(403).json({ error: "Use single Anima creation." }));
router.put("/OperatorAnima/:id", async (req, res, next) => {
  try {
    const userId = getUserId(req);
    const id = req.params.id;
    const [existing] = await db.select().from(userEntities).where(and(
      eq(userEntities.userId,userId), eq(userEntities.entityName,"OperatorAnima"), eq(userEntities.entityId,id)
    )).limit(1);
    if (!existing) { res.status(404).json({ error: "Anima not found." }); return; }
    const data = { ...(existing.data as Record<string,unknown>), ...(req.body ?? {}), id, updated_date: new Date().toISOString() };
    await upsertEntity(userId,"OperatorAnima",id,data);
    res.json(data);
  } catch (err) { next(err); }
});

// --- Bulk upsert (client-provided ids) --------------------------------------
// Like PUT /:entity/:id but for many records in one request. Used by starter
// character seed/repair so ~30 upserts don't each round-trip separately.
router.post("/:entity/bulk-upsert", async (req, res) => {
  const userId = getUserId(req);
  const { entity } = req.params;
  if (rejectOperatorAnimaBulk(entity, res)) return;
  if (rejectGenericChatMessageWrite(entity, res)) return;
  const rawItems = req.body?.items;
  if (!Array.isArray(rawItems)) {
    res.status(400).json({ error: "items must be an array" });
    return;
  }
  const items = rawItems as Record<string, unknown>[];
  if (items.length === 0) {
    res.json({ count: 0, items: [] });
    return;
  }
  if (items.length > 250) {
    res.status(400).json({ error: "Too many items (max 250 per request)" });
    return;
  }

  const now = new Date().toISOString();
  const ids = items.map((data) =>
    typeof data.id === "string" && data.id.trim() ? data.id.trim() : makeId(),
  );

  try {
    const upserted = await withTransientDbRetry(() =>
      db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(userEntities)
        .where(
          and(
            eq(userEntities.userId, userId),
            eq(userEntities.entityName, entity),
            inArray(userEntities.entityId, ids),
          ),
        );
      const existingById = new Map(
        existingRows.map((row) => [
          row.entityId,
          row.data as Record<string, unknown>,
        ]),
      );

      const records: Record<string, unknown>[] = [];
      for (let i = 0; i < items.length; i++) {
        const data = items[i];
        const id = ids[i];
        const prev = existingById.get(id);
        const guarded = guardGenericChatSessionWrite(entity, data, !prev);
        const record = stripUndefined(
          prev
            ? { ...prev, ...guarded, id, updated_date: now }
            : { id, created_date: now, updated_date: now, ...guarded },
        );
        await tx
          .insert(userEntities)
          .values({
            userId,
            entityName: entity,
            entityId: id,
            data: record,
          })
          .onConflictDoUpdate({
            target: [
              userEntities.userId,
              userEntities.entityName,
              userEntities.entityId,
            ],
            set: { data: record, updatedAt: new Date() },
          });
        records.push(record);
      }
      return records;
    }),
    );

    res.json({ count: upserted.length, items: upserted });
  } catch (err) {
    logger.error(
      { err, entity, userId, itemCount: items.length },
      "bulk-upsert failed",
    );
    if (!res.headersSent) {
      res.status(500).json({ error: "bulk-upsert failed" });
    }
  }
});

// --- Bulk create ------------------------------------------------------------
router.post("/:entity/bulk", async (req, res) => {
  const userId = getUserId(req);
  const { entity } = req.params;
  if (rejectOperatorAnimaBulk(entity, res)) return;
  if (rejectGenericChatMessageWrite(entity, res)) return;
  const items = (req.body?.items ?? []) as Record<string, unknown>[];
  const now = new Date().toISOString();
  const created: Record<string, unknown>[] = [];
  for (const data of items) {
    const id = makeId();
    const record = {
      id,
      created_date: now,
      updated_date: now,
      ...guardGenericChatSessionWrite(entity, data, true),
    };
    await upsertEntity(userId, entity, id, record);
    created.push(record);
  }
  res.status(201).json(created);
});

// --- List / filter ----------------------------------------------------------
router.get("/:entity", async (req, res) => {
  const userId = getUserId(req);
  const { entity } = req.params;
  const sort =
    typeof req.query.sort === "string" ? req.query.sort : undefined;
  const limit =
    typeof req.query.limit === "string" && req.query.limit !== ""
      ? Number(req.query.limit)
      : undefined;
  const offset =
    typeof req.query.offset === "string" && req.query.offset !== ""
      ? Number(req.query.offset)
      : undefined;
  let filters: Record<string, unknown> | undefined;
  if (typeof req.query.filters === "string" && req.query.filters) {
    try {
      filters = JSON.parse(req.query.filters);
    } catch {
      filters = undefined;
    }
  }
  let search: Record<string, unknown> | undefined;
  if (typeof req.query.search === "string" && req.query.search) {
    try {
      search = JSON.parse(req.query.search);
    } catch {
      search = undefined;
    }
  }
  // count=1 returns just the grand total ({ count }) for the same filters/search
  // (sort/limit/offset are irrelevant to a total), so a "jump to page N" pager
  // can size itself without fetching every row.
  if (req.query.count === "1" || req.query.count === "true") {
    const total = await countEntities(userId, entity, filters, search);
    res.json({ count: total });
    return;
  }
  const items = await listEntities(
    userId,
    entity,
    filters,
    sort,
    limit,
    offset,
    search,
  );
  res.json(items);
});

// --- Get one ----------------------------------------------------------------
router.get("/:entity/:id", async (req, res) => {
  const userId = getUserId(req);
  const { entity, id } = req.params;
  const [row] = await withTransientDbRetry(() =>
    db
      .select()
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, entity),
          eq(userEntities.entityId, id),
        ),
      )
      .limit(1),
  );
  res.json(row ? presentEntityData(row) : null);
});

// --- Create -----------------------------------------------------------------
router.post("/:entity", async (req, res, next) => {
  const userId = getUserId(req);
  const { entity } = req.params;
  if (entity === "OperatorAnima") {
    await createOperatorAnima(req, res, next);
    return;
  }
  if (rejectGenericChatMessageWrite(entity, res)) return;
  const data = guardGenericChatSessionWrite(entity, (req.body ?? {}) as Record<string, unknown>, true);

  // Memory crystals must be unique per (user, session). The Lore Archives screen
  // auto-generates them from a load effect with no concurrency guard, so a
  // StrictMode double-invoke or two tabs/devices opening at once can issue
  // concurrent creates for the SAME session. The client-side lock only covers a
  // single runtime; this is the cross-process source of truth: serialize on a
  // per-(user, session) advisory lock and return the existing crystal instead of
  // minting a duplicate. The second writer blocks until the first commits, then
  // sees the row and is a no-op. Mirrors the per-session lock used for chat
  // message migration/append.
  if (
    entity === "MemoryCrystal" &&
    typeof data.session_id === "string" &&
    data.session_id
  ) {
    const sessionId = data.session_id;
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${userId}), hashtext(${sessionId}))`,
      );
      const [existing] = await tx
        .select()
        .from(userEntities)
        .where(
          and(
            eq(userEntities.userId, userId),
            eq(userEntities.entityName, entity),
            sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
          ),
        )
        .limit(1);
      if (existing) {
        return {
          record: existing.data as Record<string, unknown>,
          created: false,
        };
      }
      const id = makeId();
      const now = new Date().toISOString();
      const record = { id, created_date: now, updated_date: now, ...data };
      await tx
        .insert(userEntities)
        .values({ userId, entityName: entity, entityId: id, data: record });
      return { record, created: true };
    });
    // 200 (not 201) when an existing crystal is returned so the existing-row case
    // is observable; the client treats either as success.
    res.status(result.created ? 201 : 200).json(result.record);
    return;
  }

  const id = makeId();
  const now = new Date().toISOString();
  // `id` must win over a client body. Spreading `data` after `id` used to
  // store entityId=generated while data.id was null/undefined — POST returned
  // no id, and ChatSession.filter({ id }) could not find the row.
  const record = {
    created_date: now,
    updated_date: now,
    ...data,
    id,
  };
  await upsertEntity(userId, entity, id, record);
  res.status(201).json(record);
});

// --- Update (upsert) --------------------------------------------------------
router.put("/:entity/:id", async (req, res) => {
  const userId = getUserId(req);
  const { entity, id } = req.params;
  if (rejectGenericChatMessageWrite(entity, res)) return;
  const rawData = (req.body ?? {}) as Record<string, unknown>;

  const [existing] = await withTransientDbRetry(() =>
    db
      .select()
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, entity),
          eq(userEntities.entityId, id),
        ),
      )
      .limit(1),
  );

  const data = guardGenericChatSessionWrite(entity, rawData, !existing);
  const now = new Date().toISOString();
  let record: Record<string, unknown>;
  if (existing) {
    const prev = existing.data as Record<string, unknown>;
    record = { ...prev, ...data, id, updated_date: now };
  } else if (entity === "OperatorAnima") {
    // Never mint an operator identity through the generic upsert path.
    res.status(404).json({ error: "Anima not found." });
    return;
  } else {
    record = {
      id,
      created_date: now,
      updated_date: now,
      ...data,
    };
  }
  await upsertEntity(userId, entity, id, record);
  res.json(record);
});

// --- Delete -----------------------------------------------------------------
router.delete("/:entity/:id", async (req, res) => {
  const userId = getUserId(req);
  const { entity, id } = req.params;
  if (entity === "Character" || entity === "Anima") {
    await bestEffortPdfCleanup("companion_delete", () =>
      deleteLorePdfsForCharacter(userId, id),
    );
  } else if (entity === CHAT_SESSION) {
    await bestEffortPdfCleanup("chat_session_delete", () =>
      deleteChatPdfsForSession(userId, id),
    );
  }
  await db
    .delete(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, entity),
        eq(userEntities.entityId, id),
      ),
    );
  res.status(204).send();
});

export default router;

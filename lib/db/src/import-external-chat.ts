/**
 * import-external-chat.ts
 *
 * Federation-grade utility for ingesting external chat transcripts
 * (Claude-extracted screen recordings, Y/n roleplay logs, etc.) into
 * the correct Anima Protocol ChatSession so the messages appear in the
 * live chat window.
 *
 * Works against the current user_entities storage model:
 *   - ChatSession rows (entity_name = 'ChatSession')
 *   - ChatMessage rows (entity_name = 'ChatMessage') keyed by session_id + seq
 *
 * Also keeps the structured chat_sessions / chat_messages tables in sync
 * when they are present.
 */

import { and, eq, sql, desc } from "drizzle-orm";
import { db } from "./client";
import { userEntities, chatSessions, chatMessages } from "./schema";
import {
  CHAT_MESSAGE,
  CHAT_SESSION,
  makeId,
  type MsgData,
  migrateSessionMessages,
} from "./chat-messages";

export interface ExternalMessage {
  /** "user" | "assistant" | "system" or any free-form speaker label */
  role: string;
  content: string;
  /** ISO string, unix ms, or Date. Falls back to sequential timestamps. */
  timestamp?: string | number | Date;
  /** Optional speaker name extracted by Claude (e.g. "Tony", "Gamora") */
  characterName?: string;
  /** Optional character id if already known inside Anima */
  characterId?: string;
  /** Any extra metadata Claude or the source provided */
  metadata?: Record<string, unknown>;
}

export interface ImportExternalChatPayload {
  /**
   * Lookup key for the target session.
   * Matches against title, id, or any string field that contains this value
   * (e.g. "Avengers-GOTG", "avengers gotg", session id, etc.)
   */
  targetChatKey: string;
  /** Ordered list of messages (oldest first preferred). */
  messages: ExternalMessage[];
  /** Clerk / Anima user id. Required. */
  userId: string;
  /**
   * When true, delete every existing ChatMessage for the session before
   * inserting the new ones. Default false = append.
   */
  replaceExisting?: boolean;
  /**
   * Optional override for the session title that will be written if a new
   * session has to be created.
   */
  titleOverride?: string;
}

export interface ImportExternalChatResult {
  sessionId: string;
  sessionTitle: string;
  insertedCount: number;
  replaced: boolean;
  messages: MsgData[];
}

/**
 * Locate an existing ChatSession by fuzzy key match on title or id.
 * Returns null when nothing matches.
 */
async function resolveSession(
  userId: string,
  targetChatKey: string,
): Promise<{ entityId: string; data: MsgData } | null> {
  const key = targetChatKey.trim().toLowerCase();
  if (!key) return null;

  // Prefer exact id match first
  const exact = await db
    .select()
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_SESSION),
        eq(userEntities.entityId, targetChatKey),
      ),
    )
    .limit(1);

  if (exact[0]) {
    return { entityId: exact[0].entityId, data: exact[0].data as MsgData };
  }

  // Fuzzy title / data match
  const candidates = await db
    .select()
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_SESSION),
        sql`(
          lower(coalesce(data ->> 'title', '')) like ${'%' + key + '%'}
          or lower(entity_id) like ${'%' + key + '%'}
          or lower(coalesce(data ->> 'name', '')) like ${'%' + key + '%'}
          or lower(coalesce(data ->> 'scenario_key', '')) like ${'%' + key + '%'}
        )`,
      ),
    )
    .orderBy(desc(userEntities.updatedAt))
    .limit(5);

  if (candidates.length === 0) return null;

  // Prefer the most recently updated match
  const best = candidates[0];
  return { entityId: best.entityId, data: best.data as MsgData };
}

/**
 * Core import entry-point.
 *
 * 1. Resolve (or create) the target ChatSession.
 * 2. Optionally wipe existing ChatMessage rows.
 * 3. Normalize every external message into the ChatMessage shape
 *    (session_id + sequential seq + created_date).
 * 4. Batch-insert the new rows.
 * 5. Touch the parent session so the UI refreshes.
 * 6. Mirror into the structured chat_sessions / chat_messages tables
 *    when they exist (best-effort, non-fatal).
 */
export async function importExternalChat(
  payload: ImportExternalChatPayload,
): Promise<ImportExternalChatResult> {
  const {
    targetChatKey,
    messages,
    userId,
    replaceExisting = false,
    titleOverride,
  } = payload;

  if (!userId) {
    throw new Error("importExternalChat: userId is required");
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("importExternalChat: messages array must be non-empty");
  }

  // ------------------------------------------------------------------
  // 1. Resolve or create the ChatSession
  // ------------------------------------------------------------------
  let session = await resolveSession(userId, targetChatKey);
  let sessionId: string;
  let sessionTitle: string;

  if (session) {
    sessionId = session.entityId;
    sessionTitle =
      (session.data.title as string) ||
      (session.data.name as string) ||
      targetChatKey;
  } else {
    // Create a fresh session so the import never fails silently
    sessionId = makeId();
    sessionTitle = titleOverride?.trim() || targetChatKey;
    const now = new Date().toISOString();

    await db.insert(userEntities).values({
      userId,
      entityName: CHAT_SESSION,
      entityId: sessionId,
      data: {
        id: sessionId,
        title: sessionTitle,
        name: sessionTitle,
        messages: [],
        messages_migrated: true,
        created_date: now,
        updated_date: now,
        imported: true,
        source: "external-screen-recording",
      },
    });

    // Best-effort structured table
    try {
      await db.insert(chatSessions).values({
        id: sessionId,
        userId,
        title: sessionTitle,
        mode: "solo",
        characterIds: [],
        isCrossover: false,
        metadata: {
          imported: true,
          source: "external-screen-recording",
          originalKey: targetChatKey,
        },
      });
    } catch {
      // structured table may not be fully migrated yet — ignore
    }
  }

  // Ensure any legacy blob has already been split (idempotent)
  await db.transaction(async (tx) => {
    await migrateSessionMessages(tx, userId, sessionId);
  });

  // ------------------------------------------------------------------
  // 2. Optional replace
  // ------------------------------------------------------------------
  if (replaceExisting) {
    await db
      .delete(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, CHAT_MESSAGE),
          sql`(data ->> 'session_id') = ${sessionId}`,
        ),
      );

    try {
      await db
        .delete(chatMessages)
        .where(
          and(
            eq(chatMessages.userId, userId),
            eq(chatMessages.sessionId, sessionId),
          ),
        );
    } catch {
      // ignore if structured table is absent
    }
  }

  // ------------------------------------------------------------------
  // 3. Determine next seq value
  // ------------------------------------------------------------------
  const maxSeqRow = await db
    .select({
      maxSeq: sql<string | null>`max((data ->> 'seq')::numeric)`,
    })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_MESSAGE),
        sql`(data ->> 'session_id') = ${sessionId}`,
      ),
    );

  let nextSeq =
    maxSeqRow[0]?.maxSeq != null && Number.isFinite(Number(maxSeqRow[0].maxSeq))
      ? Number(maxSeqRow[0].maxSeq) + 1
      : 0;

  // ------------------------------------------------------------------
  // 4. Normalize + insert
  // ------------------------------------------------------------------
  const now = new Date().toISOString();
  const toInsert: Array<{
    userId: string;
    entityName: string;
    entityId: string;
    data: MsgData;
  }> = [];

  const structuredRows: Array<typeof chatMessages.$inferInsert> = [];

  for (let i = 0; i < messages.length; i++) {
    const raw = messages[i];
    const content = (raw.content ?? "").trim();
    if (!content) continue;

    const id = makeId();
    const ts =
      raw.timestamp != null
        ? new Date(raw.timestamp).toISOString()
        : new Date(Date.now() - (messages.length - i) * 800).toISOString();

    const role =
      raw.role === "user" || raw.role === "assistant" || raw.role === "system"
        ? raw.role
        : "assistant";

    const data: MsgData = {
      id,
      session_id: sessionId,
      seq: nextSeq,
      role,
      content,
      character_name: raw.characterName ?? null,
      character_id: raw.characterId ?? null,
      created_date: ts,
      updated_date: now,
      metadata: {
        ...(raw.metadata ?? {}),
        imported: true,
        source: "external-screen-recording",
        original_role: raw.role,
      },
    };

    toInsert.push({
      userId,
      entityName: CHAT_MESSAGE,
      entityId: id,
      data,
    });

    structuredRows.push({
      id,
      sessionId,
      userId,
      role,
      content,
      characterId: raw.characterId ?? null,
      characterName: raw.characterName ?? null,
      isCrossover: false,
      metadata: data.metadata as Record<string, unknown>,
      createdAt: new Date(ts),
    });

    nextSeq += 1;
  }

  if (toInsert.length === 0) {
    throw new Error("importExternalChat: no valid messages after normalization");
  }

  // Chunked insert (same pattern used by the migration code)
  const CHUNK = 400;
  for (let i = 0; i < toInsert.length; i += CHUNK) {
    await db.insert(userEntities).values(toInsert.slice(i, i + CHUNK));
  }

  // Best-effort structured mirror
  try {
    for (let i = 0; i < structuredRows.length; i += CHUNK) {
      await db.insert(chatMessages).values(structuredRows.slice(i, i + CHUNK));
    }
  } catch {
    // non-fatal
  }

  // ------------------------------------------------------------------
  // 5. Touch the parent session so realtime / UI refreshes
  // ------------------------------------------------------------------
  await db
    .update(userEntities)
    .set({
      data: sql`jsonb_set(
        coalesce(data, '{}'::jsonb),
        '{updated_date}',
        to_jsonb(${now}::text),
        true
      )`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_SESSION),
        eq(userEntities.entityId, sessionId),
      ),
    );

  try {
    await db
      .update(chatSessions)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(chatSessions.userId, userId),
          eq(chatSessions.id, sessionId),
        ),
      );
  } catch {
    // ignore
  }

  return {
    sessionId,
    sessionTitle,
    insertedCount: toInsert.length,
    replaced: replaceExisting,
    messages: toInsert.map((r) => r.data),
  };
}

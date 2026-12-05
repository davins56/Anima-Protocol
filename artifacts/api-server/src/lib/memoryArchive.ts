/**
 * The Memory Archive page (/memories) reads `characterMemory` → get.
 *
 * Chat's live memory is `companion_memories.facts`, written by the memory
 * policy pipeline after every meaningful turn. The archive used to show only
 * the older `CharacterMemory` store rows, which the client writes at most
 * every 6 messages in solo chats, so it looked frozen. The archive now shows
 * both, newest first, without duplicates.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { companionMemories, db, userEntities } from "@workspace/db";
import { CHAT_CALENDAR } from "./mind/chronicle";
import { loadConversationSummaries } from "./mind/rollingSummary";

export type ArchiveMemory = {
  id: string;
  character_id: string;
  category: string;
  fact: string;
  created_date: string;
  session_id?: string;
  about?: string;
  source: "live" | "archive" | "conversation";
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function normaliseArchiveFact(fact: unknown): string {
  return String(fact ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Live policy facts → archive rows. Forgotten facts and pending proposals are left out. */
export function liveFactsToArchive(
  characterId: string,
  facts: unknown,
): ArchiveMemory[] {
  if (!Array.isArray(facts)) return [];
  const out: ArchiveMemory[] = [];
  for (const raw of facts) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, unknown>;
    if (f.forgotten === true || f.proposal === true) continue;
    const text = str(f.text);
    if (!text) continue;
    const memoryClass = str(f.memory_class);
    const category =
      memoryClass === "core"
        ? "core"
        : str(f.type) === "emotional"
          ? "emotion"
          : memoryClass || "fact";
    out.push({
      id: str(f.fact_id) || `live:${normaliseArchiveFact(text).slice(0, 60)}`,
      character_id: characterId,
      category,
      fact: text,
      created_date: str(f.updated_at) || str(f.created_at),
      session_id: str(f.session_id) || undefined,
      about: str(f.about) || undefined,
      source: "live",
    });
  }
  return out;
}

/** Both stores, newest first; the live copy wins a duplicate sentence. */
export function mergeArchiveMemories(
  live: ArchiveMemory[],
  legacy: Record<string, unknown>[],
): Record<string, unknown>[] {
  const seen = new Set<string>();
  const rows: Record<string, unknown>[] = [];
  for (const m of live) {
    const key = normaliseArchiveFact(m.fact);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push(m);
  }
  for (const m of legacy) {
    const key = normaliseArchiveFact(m?.fact);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({ ...m, source: "archive" });
  }
  return rows.sort((a, b) =>
    String(b.created_date ?? "").localeCompare(String(a.created_date ?? "")),
  );
}

export async function loadLiveCompanionFacts(
  userId: string,
  characterId: string,
): Promise<ArchiveMemory[]> {
  const [row] = await db
    .select({ facts: companionMemories.facts })
    .from(companionMemories)
    .where(
      and(
        eq(companionMemories.userId, userId),
        eq(companionMemories.characterId, characterId),
      ),
    )
    .limit(1);
  return liveFactsToArchive(characterId, row?.facts);
}

/**
 * What past conversations with one companion were about: the server's
 * recaps of each stretch of chat, plus each chat's rolling summary.
 */
export async function loadConversationMemories(
  userId: string,
  characterId: string,
): Promise<ArchiveMemory[]> {
  const [summaries, recaps] = await Promise.all([
    loadConversationSummaries(userId, characterId).catch(() => []),
    db
      .select({ entityId: userEntities.entityId, data: userEntities.data })
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, CHAT_CALENDAR),
          sql`${userEntities.data} ->> 'character_id' = ${characterId}`,
          sql`${userEntities.data} ->> 'kind' = 'recap'`,
        ),
      )
      .orderBy(desc(userEntities.createdAt))
      .limit(60)
      .catch(() => []),
  ]);
  const out: ArchiveMemory[] = summaries.map((s) => ({
    id: `summary:${s.id}`,
    character_id: characterId,
    category: "conversation_summary",
    fact: s.text,
    created_date: s.occurredAt,
    session_id: s.sessionId,
    source: "conversation" as const,
  }));
  for (const r of recaps) {
    const d = (r.data ?? {}) as Record<string, unknown>;
    const fact = str(d.summary);
    if (!fact) continue;
    out.push({
      id: `recap:${r.entityId}`,
      character_id: characterId,
      category: "conversation",
      fact,
      created_date: str(d.occurred_at) || str(d.created_date),
      session_id: str(d.session_id) || undefined,
      about: Array.isArray(d.topics) ? d.topics.map(String).join(" · ") : undefined,
      source: "conversation",
    });
  }
  return out;
}

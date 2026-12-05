/**
 * Mood readings for Personal Insights (`MoodReading` entities, read by the
 * client's /insights page next to manual CheckIns).
 *
 * Insights used to count only manual check-ins and `Reflection` rows, which
 * nothing creates, and the chat's emotional-climate analysis is a sidecar
 * call production skips. So the page stayed at one point and zeros. Here,
 * in the chat mind's post-turn block, the background model reads the
 * user's mood once per stretch of conversation (any companion, therapy
 * included: the reading is only ever shown to the user).
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, makeId, userEntities } from "@workspace/db";
import { notifyUser } from "../storeEvents";
import { planEchoEntry, type EchoPlan } from "./echoJournal";
import type { SummaryMessage } from "./rollingSummary";
import { extractJsonPayload } from "./userFacts";

export const MOOD_READING = "MoodReading";
/** The page's palette; anything else is read as neutral. */
export const READING_MOODS = ["joyful", "calm", "sad", "anxious", "angry", "peaceful", "hopeful", "conflicted", "neutral"] as const;
export type ReadingMood = (typeof READING_MOODS)[number];
export const READING_TAGS = ["breakthrough", "shadow-work"] as const;

export type MoodReadingDraft = { mood: ReadingMood; intensity: number; tags: string[]; note: string };

/** Same cadence as the Book of Echoes: 6 messages, then every 10 new ones. */
export function planMoodReading(messages: SummaryMessage[], lastThroughSeq: number | null): EchoPlan | null {
  return planEchoEntry(messages, lastThroughSeq);
}

export function buildMoodMessages(args: { userName?: string; messages: SummaryMessage[] }): Array<{ role: "system" | "user"; content: string }> {
  const user = String(args.userName || "").trim() || "The user";
  const transcript = args.messages
    .map((m) => `${m.role === "user" ? "User" : "Companion"}: ${m.content.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim().slice(0, 400)}`)
    .join("\n");
  return [
    {
      role: "system",
      content:
        `Read how ${user} (the "User" lines) feels in this stretch of conversation. Judge only the user, not the companion. ` +
        `mood: one of ${READING_MOODS.join(", ")}. intensity: 1 (barely felt) to 10 (overwhelming). ` +
        'tags: include "breakthrough" only if the user reached a real new insight or decision about themselves; ' +
        'include "shadow-work" only if the user explored a painful, hidden or disowned part of themselves. Usually tags is empty. ' +
        "note: under 12 words, second person, what the moment was about (no quotes, nothing explicit). " +
        'Reply with JSON only: {"mood":"calm","intensity":5,"tags":[],"note":"..."}',
    },
    { role: "user", content: transcript },
  ];
}

export function parseMoodReading(raw: string): MoodReadingDraft | null {
  const p = extractJsonPayload(raw) as { mood?: unknown; intensity?: unknown; tags?: unknown; note?: unknown } | null;
  if (!p || typeof p !== "object") return null;
  const moodRaw = typeof p.mood === "string" ? p.mood.trim().toLowerCase() : "";
  if (!moodRaw) return null;
  const mood = (READING_MOODS as readonly string[]).includes(moodRaw) ? (moodRaw as ReadingMood) : "neutral";
  const n = Number(p.intensity);
  if (!Number.isFinite(n)) return null;
  const intensity = Math.min(10, Math.max(1, Math.round(n)));
  const tags = Array.isArray(p.tags)
    ? [...new Set(p.tags.map((t) => String(t).trim().toLowerCase()).filter((t) => (READING_TAGS as readonly string[]).includes(t)))]
    : [];
  const note = typeof p.note === "string" ? p.note.replace(/\s+/g, " ").trim().slice(0, 160) : "";
  return { mood, intensity, tags, note };
}

export async function loadLastMoodReading(userId: string, sessionId: string): Promise<number | null | undefined> {
  const [row] = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, MOOD_READING),
        sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
      ),
    )
    .orderBy(desc(userEntities.createdAt))
    .limit(1);
  if (!row) return undefined;
  const seq = Number((row.data as Record<string, unknown>)?.through_seq);
  return Number.isFinite(seq) ? seq : null;
}

export async function storeMoodReading(args: {
  userId: string;
  characterId: string;
  companionName: string;
  sessionId: string;
  reading: MoodReadingDraft;
  throughSeq: number;
}): Promise<string> {
  const id = makeId();
  const now = new Date().toISOString();
  await db.insert(userEntities).values({
    userId: args.userId,
    entityName: MOOD_READING,
    entityId: id,
    data: {
      id,
      character_id: args.characterId,
      companion_name: args.companionName,
      session_id: args.sessionId,
      mood: args.reading.mood,
      mood_intensity: args.reading.intensity,
      tags: args.reading.tags,
      note: args.reading.note,
      through_seq: args.throughSeq,
      source: "chat",
      timestamp: now,
      created_date: now,
      updated_date: now,
    },
  });
  notifyUser(args.userId);
  return id;
}

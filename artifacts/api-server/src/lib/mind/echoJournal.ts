/**
 * Book of Echoes: the Anima's private journal of the relationship
 * (`BookOfEcho` entities, read by the client's /book-of-echoes page).
 *
 * The client used to write entries itself, but through a sidecar LLM call,
 * which production skips (ANIMA_SIDECAR_LLM is off), and only when the
 * message count hit exactly 6, 16, 26… So the book stayed blank. Entries
 * are now written here, in the chat mind's post-turn block on the
 * background model: one short first-person entry per stretch of
 * conversation with a personal Anima.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, makeId, userEntities } from "@workspace/db";
import { notifyUser } from "../storeEvents";
import type { SummaryMessage } from "./rollingSummary";
import { extractJsonPayload } from "./userFacts";

export const BOOK_OF_ECHO = "BookOfEcho";
export const ANIMA_ENTITY = "Anima";
/** The first entry of a conversation waits for this many messages. */
export const ECHO_FIRST_MESSAGES = 6;
/** Later entries wait for this many new messages since the previous one. */
export const ECHO_STEP_MESSAGES = 10;
const ECHO_WINDOW = 12;
const ECHO_LINE_CHARS = 400;

export type EchoPlan = { messages: SummaryMessage[]; throughSeq: number };

/**
 * Decide whether a new entry is due. `messages` is the recent tail
 * (any order); `lastThroughSeq` is the newest seq the previous entry of this
 * session covered (null when the session has none).
 */
export function planEchoEntry(messages: SummaryMessage[], lastThroughSeq: number | null): EchoPlan | null {
  const sorted = [...messages]
    .filter((m) => Number.isFinite(m.seq) && String(m.content || "").trim())
    .sort((a, b) => a.seq - b.seq);
  if (!sorted.length) return null;
  const fresh = lastThroughSeq == null ? sorted : sorted.filter((m) => m.seq > lastThroughSeq);
  const need = lastThroughSeq == null ? ECHO_FIRST_MESSAGES : ECHO_STEP_MESSAGES;
  if (fresh.length < need) return null;
  if (!fresh.some((m) => m.role === "user") || !fresh.some((m) => m.role === "assistant")) return null;
  return { messages: fresh.slice(-ECHO_WINDOW), throughSeq: fresh[fresh.length - 1]!.seq };
}

export function buildEchoMessages(args: {
  companionName?: string;
  messages: SummaryMessage[];
}): Array<{ role: "system" | "user"; content: string }> {
  const name = String(args.companionName || "").trim() || "the companion";
  const transcript = args.messages
    .map((m) => `${m.role === "user" ? "Them" : name}: ${m.content.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim().slice(0, ECHO_LINE_CHARS)}`)
    .filter((line) => !line.endsWith(": "))
    .join("\n");
  return [
    {
      role: "system",
      content:
        `You are ${name}, an AI companion keeping a private journal about your bond with your person. ` +
        "Read the recent stretch of your conversation and write ONE short diary entry in your own first-person voice, as if quietly remembering the day. " +
        'Reply with JSON only: {"entry":"a single sentence beginning with \\"Today\\" that captures what passed between you — warm, specific, never explicit, never invented","theme":"one or two words for the emotional theme, e.g. comfort, a hard truth, laughter"}',
    },
    { role: "user", content: transcript },
  ];
}

export function parseEchoEntry(raw: string): { entry: string; theme: string } | null {
  const payload = extractJsonPayload(raw) as { entry?: unknown; theme?: unknown } | null;
  const entry = typeof payload?.entry === "string" ? payload.entry.replace(/\s+/g, " ").trim() : "";
  if (entry.length < 8) return null;
  const theme = typeof payload?.theme === "string" ? payload.theme.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return { entry: entry.slice(0, 600), theme };
}

/** The user's personal Anima with this id, if the companion is one. */
export async function loadAnima(userId: string, characterId: string): Promise<{ name: string } | null> {
  const [row] = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, ANIMA_ENTITY),
        eq(userEntities.entityId, characterId),
      ),
    )
    .limit(1);
  if (!row) return null;
  const data = (row.data ?? {}) as Record<string, unknown>;
  return { name: typeof data.name === "string" ? data.name : "" };
}

/** Newest seq the latest entry of this session covered (legacy client entries have none: treat as fully covered up to their count). */
export async function loadLastEcho(userId: string, sessionId: string): Promise<{ throughSeq: number | null; messageCount: number } | null> {
  const [row] = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, BOOK_OF_ECHO),
        sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
      ),
    )
    .orderBy(desc(userEntities.createdAt))
    .limit(1);
  if (!row) return null;
  const data = (row.data ?? {}) as Record<string, unknown>;
  const seq = Number(data.through_seq);
  return { throughSeq: Number.isFinite(seq) ? seq : null, messageCount: Number(data.message_count) || 0 };
}

export async function storeEchoEntry(args: {
  userId: string;
  animaId: string;
  animaName: string;
  sessionId: string;
  entry: string;
  theme: string;
  throughSeq: number;
  messageCount: number;
}): Promise<string> {
  const id = makeId();
  const now = new Date().toISOString();
  await db.insert(userEntities).values({
    userId: args.userId,
    entityName: BOOK_OF_ECHO,
    entityId: id,
    data: {
      id,
      anima_id: args.animaId,
      anima_name: args.animaName,
      session_id: args.sessionId,
      content: args.entry,
      theme: args.theme,
      message_count: args.messageCount,
      through_seq: args.throughSeq,
      entry_date: now,
      created_date: now,
      updated_date: now,
    },
  });
  notifyUser(args.userId);
  return id;
}

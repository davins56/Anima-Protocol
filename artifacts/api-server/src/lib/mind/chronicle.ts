/**
 * Chat chronicle: one background-model pass per stretch of conversation
 * (same cadence as the Book of Echoes) that keeps the world pages filled:
 *
 * - `WorldState` lore (Lore Book, Global Wiki / World Codex): characters,
 *   items, locations, events, bonds, secrets and rules that came up.
 * - `ChatCalendarEntry` (Calendar): a `recap` of what was talked about,
 *   stamped with when it happened, and `upcoming` plans with a date.
 *
 * Those pages used to depend on client sidecar calls that production
 * skips, so they stayed empty.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, makeId, userEntities } from "@workspace/db";
import { notifyUser } from "../storeEvents";
import { planEchoEntry, type EchoPlan } from "./echoJournal";
import type { SummaryMessage } from "./rollingSummary";
import { extractJsonPayload } from "./userFacts";

export const WORLD_STATE = "WorldState";
export const CHAT_CALENDAR = "ChatCalendarEntry";
// Same names the Lore Book / Global Wiki already use.
export const LORE_CATEGORIES = ["character_fact", "item", "location", "event", "relationship", "secret", "rule"] as const;
export type LoreCategory = (typeof LORE_CATEGORIES)[number];
const IMPORTANCE = ["low", "medium", "high", "critical"] as const;
type Importance = (typeof IMPORTANCE)[number];

export type ChronicleLore = { category: LoreCategory; subject: string; fact: string; importance: Importance };
export type ChronicleUpcoming = { date: string | null; whenText: string; title: string; detail: string };
export type ChronicleDraft = { recap: string; topics: string[]; lore: ChronicleLore[]; upcoming: ChronicleUpcoming[] };

export function planChronicle(messages: SummaryMessage[], lastThroughSeq: number | null): EchoPlan | null {
  return planEchoEntry(messages, lastThroughSeq);
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

export function buildChronicleMessages(args: {
  userName?: string;
  companionName?: string;
  messages: SummaryMessage[];
  knownSubjects?: string[];
  now?: Date;
}): Array<{ role: "system" | "user"; content: string }> {
  const user = String(args.userName || "").trim() || "User";
  const comp = String(args.companionName || "").trim() || "Companion";
  const now = args.now ?? new Date();
  const weekday = now.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const transcript = args.messages
    .map((m) => `${m.role === "user" ? user : comp}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 600)}`)
    .join("\n");
  const known = (args.knownSubjects ?? []).slice(0, 40);
  return [
    {
      role: "system",
      content:
        `You keep the chronicle of a story/conversation between ${user} and ${comp}. Today is ${weekday} ${ymd(now)}.\n` +
        "From the new messages, return JSON only:\n" +
        '{"recap":"1-2 sentences, past tense, what was talked about or what happened",' +
        '"topics":["2-5 short topic labels"],' +
        `"lore":[{"category":"one of ${LORE_CATEGORIES.join("|")}","subject":"name of the person/place/thing","fact":"one sentence of what is now known","importance":"low|medium|high|critical"}],` +
        '"upcoming":[{"date":"YYYY-MM-DD or null","when":"the time as said, e.g. next Friday","title":"short","detail":"one sentence"}]}\n' +
        "lore: only concrete, lasting facts about the world, characters, places, items, relationships, hidden truths (secret) or rules of the world; 0-6 entries; never invent. " +
        "upcoming: only plans, promises or events said to happen later (resolve relative dates against today); usually empty. " +
        "Nothing explicit." +
        (known.length ? `\nAlready in the lore book (update these by reusing the exact subject): ${known.join("; ")}` : ""),
    },
    { role: "user", content: transcript },
  ];
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const ALIASES: Record<string, string> = { character: "character_fact", person: "character_fact", bond: "relationship", place: "location" };
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => {
  const raw = clean(v, 20).toLowerCase();
  const s = ALIASES[raw] ?? raw;
  return (allowed as readonly string[]).includes(s) ? (s as T) : d;
};

export function parseChronicle(raw: string, now = new Date()): ChronicleDraft | null {
  const p = extractJsonPayload(raw) as Record<string, unknown> | null;
  if (!p || typeof p !== "object") return null;
  const recap = clean(p.recap, 400);
  const topics = (Array.isArray(p.topics) ? p.topics : []).map((t) => clean(t, 40)).filter(Boolean).slice(0, 5);
  const lore: ChronicleLore[] = [];
  for (const l of Array.isArray(p.lore) ? p.lore.slice(0, 8) : []) {
    const o = (l ?? {}) as Record<string, unknown>;
    const subject = clean(o.subject, 80);
    const fact = clean(o.fact, 400);
    if (!subject || fact.length < 6) continue;
    lore.push({ category: pick(o.category, LORE_CATEGORIES, "event"), subject, fact, importance: pick(o.importance, IMPORTANCE, "medium") });
  }
  const today = ymd(now);
  const upcoming: ChronicleUpcoming[] = [];
  for (const u of Array.isArray(p.upcoming) ? p.upcoming.slice(0, 4) : []) {
    const o = (u ?? {}) as Record<string, unknown>;
    const title = clean(o.title, 80);
    if (!title) continue;
    const d = clean(o.date, 10);
    // Only real calendar dates from today on; anything else keeps its words.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && d >= today ? d : null;
    upcoming.push({ date, whenText: clean(o.when, 60), title, detail: clean(o.detail, 240) });
  }
  if (!recap && !lore.length && !upcoming.length) return null;
  return { recap, topics, lore, upcoming };
}

const subjectKey = (category: string, subject: string) => `${category}:${subject.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;

export async function loadLastChronicleSeq(userId: string, sessionId: string): Promise<number | null> {
  const [row] = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_CALENDAR),
        sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
        sql`${userEntities.data} ->> 'kind' = 'recap'`,
      ),
    )
    .orderBy(desc(userEntities.createdAt))
    .limit(1);
  const seq = Number((row?.data as Record<string, unknown> | undefined)?.through_seq);
  return row && Number.isFinite(seq) ? seq : null;
}

async function sessionLore(userId: string, sessionId: string) {
  return db
    .select({ entityId: userEntities.entityId, data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, WORLD_STATE),
        sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
      ),
    )
    .limit(300);
}

export async function knownLoreSubjects(userId: string, sessionId: string): Promise<string[]> {
  const rows = await sessionLore(userId, sessionId);
  return rows.map((r) => clean((r.data as Record<string, unknown>)?.subject, 80)).filter(Boolean);
}

export async function storeChronicle(args: {
  userId: string;
  sessionId: string;
  characterId: string;
  companionName: string;
  draft: ChronicleDraft;
  throughSeq: number;
}): Promise<{ lore: number; upcoming: number }> {
  const now = new Date().toISOString();
  const base = { session_id: args.sessionId, character_id: args.characterId, companion_name: args.companionName, source: "chat" };
  const existing = await sessionLore(args.userId, args.sessionId);
  const byKey = new Map(
    existing.map((r) => {
      const d = (r.data ?? {}) as Record<string, unknown>;
      return [subjectKey(String(d.category ?? ""), String(d.subject ?? "")), r] as const;
    }),
  );
  let lore = 0;
  for (const l of args.draft.lore) {
    const hit = byKey.get(subjectKey(l.category, l.subject));
    if (hit) {
      const d = (hit.data ?? {}) as Record<string, unknown>;
      if (d.source !== "chat" || String(d.fact ?? "") === l.fact) continue; // never overwrite hand-written lore
      await db
        .update(userEntities)
        .set({ data: { ...d, fact: l.fact, importance: l.importance, updated_date: now }, updatedAt: new Date() })
        .where(and(eq(userEntities.userId, args.userId), eq(userEntities.entityName, WORLD_STATE), eq(userEntities.entityId, hit.entityId)));
    } else {
      const id = makeId();
      await db.insert(userEntities).values({
        userId: args.userId,
        entityName: WORLD_STATE,
        entityId: id,
        data: { id, ...base, ...l, is_active: true, created_date: now, updated_date: now },
      });
    }
    lore++;
  }
  const rows: Record<string, unknown>[] = [];
  if (args.draft.recap) {
    rows.push({ ...base, kind: "recap", summary: args.draft.recap, topics: args.draft.topics, occurred_at: now, through_seq: args.throughSeq });
  }
  for (const u of args.draft.upcoming) {
    rows.push({ ...base, kind: "upcoming", date: u.date, when_text: u.whenText, title: u.title, detail: u.detail, occurred_at: now });
  }
  for (const r of rows) {
    const id = makeId();
    await db.insert(userEntities).values({
      userId: args.userId,
      entityName: CHAT_CALENDAR,
      entityId: id,
      data: { id, ...r, created_date: now, updated_date: now },
    });
  }
  // A stretch with no recap still has to move the cursor on.
  if (!args.draft.recap) {
    const id = makeId();
    await db.insert(userEntities).values({
      userId: args.userId,
      entityName: CHAT_CALENDAR,
      entityId: id,
      data: { id, ...base, kind: "recap", summary: "", topics: [], occurred_at: now, through_seq: args.throughSeq, created_date: now, updated_date: now },
    });
  }
  notifyUser(args.userId);
  return { lore, upcoming: args.draft.upcoming.length };
}

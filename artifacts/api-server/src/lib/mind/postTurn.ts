/**
 * After the reply has streamed: learn from the turn without touching
 * time-to-first-token. Runs inside the existing post-stream background block
 * (ctx.waitUntil on the Worker) on the background model.
 *
 * 1. Extract durable user facts → memory_events notes (kind user_fact).
 * 2. Roll the conversation summary forward when enough history aged out.
 * 3. Book of Echoes: a short journal entry when the companion is the
 *    user's Anima and enough new conversation has built up.
 * 4. Mood reading for Personal Insights on the same cadence.
 * 5. Chronicle: lore (Lore Book / Global Wiki) and calendar recaps / plans.
 */
import { createChatCompletionWithFailover, localOnlyProviderChain } from "../llmFailover";
import type { MindProfile } from "./profile";
import {
  buildSummaryMessages,
  loadSessionSummary,
  parseSummary,
  planSummaryRollover,
  storeSessionSummary,
  type SummaryMessage,
} from "./rollingSummary";
import {
  buildEchoMessages,
  loadAnima,
  loadLastEcho,
  parseEchoEntry,
  planEchoEntry,
  storeEchoEntry,
} from "./echoJournal";
import {
  buildChronicleMessages,
  knownLoreSubjects,
  loadLastChronicleSeq,
  parseChronicle,
  planChronicle,
  storeChronicle,
} from "./chronicle";
import {
  buildMoodMessages,
  loadLastMoodReading,
  parseMoodReading,
  planMoodReading,
  storeMoodReading,
} from "./moodReading";
import {
  buildFactExtractionMessages,
  loadUserFacts,
  parseExtractedFacts,
  storeUserFacts,
  type FactScope,
} from "./userFacts";

export type MindPostTurnInput = {
  userId: string;
  characterId: string;
  sessionId: string;
  turnId?: string | null;
  userMessage: string;
  companionReply: string;
  userName?: string;
  companionName?: string;
  profile: MindProfile;
  /**
   * `user` (default): learned facts are shared with all of this user's
   * companions. `companion`: kept private to this one (therapy / adult).
   */
  factScope?: FactScope;
  /** Loads the recent tail of this session (ascending). */
  loadRecentMessages: (limit: number) => Promise<Array<{ seq?: unknown; role?: unknown; content?: unknown }>>;
};

/** Small user lines ("ok", "haha") carry no facts; skip the model call. */
export function worthExtracting(userMessage: string): boolean {
  const words = String(userMessage || "").trim().split(/\s+/).filter(Boolean);
  return words.length >= 4;
}

async function backgroundComplete(messages: Array<{ role: "system" | "user"; content: string }>, maxTokens: number) {
  const result = await createChatCompletionWithFailover({
    tier: "light",
    maxTokens,
    temperature: 0.2,
    messages,
    localOnly: true,
  });
  return String(result.content || "");
}

export async function extractAndStoreFacts(input: MindPostTurnInput): Promise<number> {
  if (!worthExtracting(input.userMessage)) return 0;
  const known = await loadUserFacts(input.userId, input.characterId, 60);
  const raw = await backgroundComplete(
    buildFactExtractionMessages({
      userName: input.userName,
      companionName: input.companionName,
      userMessage: input.userMessage,
      companionReply: input.companionReply,
      knownFacts: known.slice(0, 30).map((f) => f.fact),
    }),
    320,
  );
  const facts = parseExtractedFacts(raw);
  if (!facts.length) return 0;
  return storeUserFacts({
    userId: input.userId,
    characterId: input.characterId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    facts,
    known,
    scope: input.factScope ?? "user",
  });
}

export function toSummaryMessages(rows: Array<{ seq?: unknown; role?: unknown; content?: unknown }>): SummaryMessage[] {
  const out: SummaryMessage[] = [];
  for (const r of rows) {
    const seq = r.seq == null || r.seq === "" ? Number.NaN : Number(r.seq);
    const role = r.role === "user" ? "user" : r.role === "assistant" ? "assistant" : null;
    const content = String(r.content ?? "").trim();
    if (!Number.isFinite(seq) || !role || !content) continue;
    out.push({ seq, role, content });
  }
  return out;
}

export async function rollSummaryForward(input: MindPostTurnInput): Promise<boolean> {
  const windowMessages = input.profile.historyExchanges * 2;
  const [rows, previous] = await Promise.all([
    input.loadRecentMessages(windowMessages + 60),
    loadSessionSummary(input.userId, input.characterId, input.sessionId),
  ]);
  const plan = planSummaryRollover({ messages: toSummaryMessages(rows), previous, windowMessages });
  if (!plan) return false;
  const raw = await backgroundComplete(
    buildSummaryMessages({
      previous: previous?.text || "",
      messages: plan.messages,
      userName: input.userName,
      companionName: input.companionName,
    }),
    420,
  );
  const summary = parseSummary(raw);
  if (!summary) return false;
  const id = await storeSessionSummary({
    userId: input.userId,
    characterId: input.characterId,
    sessionId: input.sessionId,
    summary,
    throughSeq: plan.throughSeq,
  });
  return Boolean(id);
}

/**
 * Book of Echoes entry for this stretch of conversation. Only for the user's
 * own Animas, and never for therapy / adult / out-of-earshot turns
 * (`factScope: "companion"` marks those as private).
 */
export async function writeEchoEntry(input: MindPostTurnInput): Promise<boolean> {
  if ((input.factScope ?? "user") !== "user") return false;
  const anima = await loadAnima(input.userId, input.characterId);
  if (!anima) return false;
  const [rows, last] = await Promise.all([input.loadRecentMessages(40), loadLastEcho(input.userId, input.sessionId)]);
  const messages = toSummaryMessages(rows);
  // Entries the old client wrote carry a message count, not a seq: start after the newest of them.
  const lastSeq = last ? (last.throughSeq ?? (messages.length ? Math.max(...messages.map((m) => m.seq)) - 1 : null)) : null;
  const plan = planEchoEntry(messages, lastSeq);
  if (!plan) return false;
  const raw = await backgroundComplete(
    buildEchoMessages({ companionName: anima.name || input.companionName, messages: plan.messages }),
    200,
  );
  const parsed = parseEchoEntry(raw);
  if (!parsed) return false;
  // Re-check: a parallel turn may have written this stretch meanwhile.
  const again = await loadLastEcho(input.userId, input.sessionId);
  if (again?.throughSeq != null && again.throughSeq >= plan.throughSeq) return false;
  await storeEchoEntry({
    userId: input.userId,
    animaId: input.characterId,
    animaName: anima.name || input.companionName || "",
    sessionId: input.sessionId,
    entry: parsed.entry,
    theme: parsed.theme,
    throughSeq: plan.throughSeq,
    messageCount: messages.length,
  });
  return true;
}

/** Personal Insights: how the user felt over the last stretch of this session. */
export async function writeMoodReading(input: MindPostTurnInput): Promise<boolean> {
  const [rows, last] = await Promise.all([input.loadRecentMessages(40), loadLastMoodReading(input.userId, input.sessionId)]);
  const messages = toSummaryMessages(rows);
  if (last === null) return false; // a reading without a seq: never guess
  const plan = planMoodReading(messages, last ?? null);
  if (!plan) return false;
  const raw = await backgroundComplete(buildMoodMessages({ userName: input.userName, messages: plan.messages }), 120);
  const reading = parseMoodReading(raw);
  if (!reading) return false;
  const again = await loadLastMoodReading(input.userId, input.sessionId);
  if (typeof again === "number" && again >= plan.throughSeq) return false;
  await storeMoodReading({
    userId: input.userId,
    characterId: input.characterId,
    companionName: input.companionName || "",
    sessionId: input.sessionId,
    reading,
    throughSeq: plan.throughSeq,
  });
  return true;
}

/** Lore and calendar for this stretch of the session. */
export async function writeChronicle(input: MindPostTurnInput): Promise<boolean> {
  const [rows, last] = await Promise.all([input.loadRecentMessages(40), loadLastChronicleSeq(input.userId, input.sessionId)]);
  const plan = planChronicle(toSummaryMessages(rows), last);
  if (!plan) return false;
  const known = await knownLoreSubjects(input.userId, input.sessionId).catch(() => []);
  const raw = await backgroundComplete(
    buildChronicleMessages({ userName: input.userName, companionName: input.companionName, messages: plan.messages, knownSubjects: known }),
    700,
  );
  const draft = parseChronicle(raw);
  if (!draft) return false;
  const again = await loadLastChronicleSeq(input.userId, input.sessionId);
  if (again != null && again >= plan.throughSeq) return false;
  await storeChronicle({
    userId: input.userId,
    sessionId: input.sessionId,
    characterId: input.characterId,
    companionName: input.companionName || "",
    draft,
    throughSeq: plan.throughSeq,
  });
  return true;
}

/** True when a background model exists to do this work. */
export function mindPostTurnAvailable(): boolean {
  return localOnlyProviderChain().length > 0;
}

export async function runMindPostTurn(
  input: MindPostTurnInput,
  log: (msg: string, meta: Record<string, unknown>) => void = () => {},
): Promise<void> {
  if (!mindPostTurnAvailable()) return;
  const [facts, summary, echo, mood, chronicle] = await Promise.allSettled([
    extractAndStoreFacts(input),
    rollSummaryForward(input),
    writeEchoEntry(input),
    writeMoodReading(input),
    writeChronicle(input),
  ]);
  log("chat mind post-turn", {
    turnId: input.turnId,
    factsStored: facts.status === "fulfilled" ? facts.value : `error: ${String((facts as PromiseRejectedResult).reason)}`,
    summaryRolled: summary.status === "fulfilled" ? summary.value : `error: ${String((summary as PromiseRejectedResult).reason)}`,
    chronicled: chronicle.status === "fulfilled" ? chronicle.value : `error: ${String((chronicle as PromiseRejectedResult).reason)}`,
    moodRead: mood.status === "fulfilled" ? mood.value : `error: ${String((mood as PromiseRejectedResult).reason)}`,
    echoWritten: echo.status === "fulfilled" ? echo.value : `error: ${String((echo as PromiseRejectedResult).reason)}`,
  });
}

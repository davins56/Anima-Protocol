/**
 * Fills the Lore Book (and chat calendar) from chats the live post-turn step
 * never reached.
 *
 * `writeChronicle` only runs inside a chat request, after a reply, on the
 * background model. If that call is skipped (background model busy or out of
 * neurons, request ended early) or the chat happened before lore existed, the
 * Lore Book stays empty forever. This sweep runs from the chronicles cron: it
 * walks recently active sessions and runs the same chronicle step on any that
 * has unchronicled messages. Cheap when there is nothing to do: the plan check
 * is pure and only calls the model when a stretch is due.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { CHAT_MESSAGE, db, userEntities } from "@workspace/db";
import { logger } from "../logger";
import { mindPostTurnAvailable, toSummaryMessages, writeChronicle, type MindPostTurnInput } from "./postTurn";
import { scenesEnabled } from "../scenes/sceneState";
import { loadLastChronicleSeq, planChronicle } from "./chronicle";

export const CHRONICLE_SWEEP_LOOKBACK_DAYS = 14;
/** Model calls per cycle: keeps a Workers Free cron and neuron budget safe. */
export const CHRONICLE_SWEEP_MAX_SESSIONS = 4;
const CANDIDATE_LIMIT = 40;

export type SweepStats = { candidates: number; chronicled: number; failed: number };

type Candidate = { userId: string; sessionId: string };

async function recentSessions(since: Date): Promise<Candidate[]> {
  const rows = await db
    .select({
      userId: userEntities.userId,
      sessionId: sql<string>`${userEntities.data} ->> 'session_id'`,
      last: sql<Date>`max(${userEntities.updatedAt})`,
    })
    .from(userEntities)
    .where(and(eq(userEntities.entityName, CHAT_MESSAGE), gte(userEntities.updatedAt, since)))
    .groupBy(userEntities.userId, sql`${userEntities.data} ->> 'session_id'`)
    .orderBy(desc(sql`max(${userEntities.updatedAt})`))
    .limit(CANDIDATE_LIMIT);
  return rows.filter((r) => r.sessionId).map((r) => ({ userId: r.userId, sessionId: r.sessionId }));
}

async function tail(userId: string, sessionId: string, limit: number) {
  const rows = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_MESSAGE),
        sql`${userEntities.data} ->> 'session_id' = ${sessionId}`,
      ),
    )
    .orderBy(sql`(${userEntities.data} ->> 'seq')::numeric desc`)
    .limit(limit);
  return rows.map((r) => (r.data ?? {}) as Record<string, unknown>);
}

async function companionName(userId: string, characterId: string): Promise<string> {
  if (!characterId) return "";
  const [row] = await db
    .select({ data: userEntities.data })
    .from(userEntities)
    .where(and(eq(userEntities.userId, userId), eq(userEntities.entityName, "Character"), eq(userEntities.entityId, characterId)))
    .limit(1);
  const name = (row?.data as Record<string, unknown> | undefined)?.name;
  return typeof name === "string" ? name : "";
}

export async function runChronicleSweep(now = new Date()): Promise<SweepStats> {
  const stats: SweepStats = { candidates: 0, chronicled: 0, failed: 0 };
  if (!mindPostTurnAvailable()) return stats;
  const since = new Date(now.getTime() - CHRONICLE_SWEEP_LOOKBACK_DAYS * 86_400_000);
  const candidates = await recentSessions(since);
  stats.candidates = candidates.length;
  let modelCalls = 0;
  for (const c of candidates) {
    if (modelCalls >= CHRONICLE_SWEEP_MAX_SESSIONS) break;
    try {
      const recent = await tail(c.userId, c.sessionId, 40);
      // Scene chats stamp who heard each line; the live path filters by listener.
      // The sweep has no single listener, so it leaves those chats to the live path
      // rather than risk writing out-of-earshot lines into lore.
      if (scenesEnabled() && recent.some((m) => Object.prototype.hasOwnProperty.call((m.metadata ?? {}) as object, "heard_by"))) continue;
      // Nothing due: no model call, so it does not count against the budget.
      const due = planChronicle(toSummaryMessages(recent), await loadLastChronicleSeq(c.userId, c.sessionId));
      if (!due) continue;
      const characterId = String(recent.find((m) => m.role === "assistant" && m.character_id)?.character_id ?? recent[0]?.character_id ?? "");
      const input: MindPostTurnInput = {
        userId: c.userId,
        characterId,
        sessionId: c.sessionId,
        userMessage: "",
        companionReply: "",
        companionName:
          String(recent.find((m) => m.role === "assistant" && m.character_name)?.character_name ?? "") ||
          (await companionName(c.userId, characterId)),
        profile: undefined as never, // the chronicle step does not read it
        loadRecentMessages: async (limit) => (limit >= recent.length ? recent : recent.slice(0, limit)).slice().reverse(),
      };
      // A due stretch makes a model call even if the draft later fails to parse.
      modelCalls++;
      if (await writeChronicle(input)) stats.chronicled++;
    } catch (err) {
      stats.failed++;
      logger.warn({ err: (err as Error)?.message, sessionId: c.sessionId }, "chronicle sweep: session failed");
    }
  }
  return stats;
}

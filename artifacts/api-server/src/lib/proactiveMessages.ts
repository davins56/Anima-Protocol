import { sendWebPush, type PushTarget, type VapidKeys } from "./webPush";
import { dueThread, extractOpenThreads, threadFollowUpInstruction } from "./agencyThreads";
import { isKernelFeatureEnabled } from "./kernelFeatures";
import { recordAgencyOutcome, runAgencyTick } from "./kernel/agencyRuntime";
import { maybeOutreachMedia, type OutreachMedia } from "./media/outreachMedia";
import { pushTitleFor, type OutreachMediaKind } from "./media/outreachMediaCore";
import { dreamConfig, dreamOpenerInstruction, shouldSurfaceDream } from "./dreams/dreamCore";
import { pickDreamFragment, recordDreamSurfacing } from "./dreams/dreamLayer";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  CHAT_MESSAGE,
  CHAT_SESSION,
  asObject,
  chatMessages,
  chatSessions,
  companionMemories,
  db,
  getPool,
  makeId,
  migrateSessionMessages,
  proactiveMessagePreferences,
  pushSubscriptions,
  sessionIdEq,
  userEntities,
  userProfiles,
  type MsgData,
} from "@workspace/db";
import {
  formatDateOnlyKnowledge,
  regionHintsFromProfile,
  resolveUserRegion,
} from "./regionalWorldKnowledge";
import { createChatCompletionWithFailover } from "./llmFailover";
import { localChatActivityActive } from "./localLlmPriority";
import { acquireLocalLlmBackground } from "./localLlmSlot";
import { routeModel } from "./modelRouter";
import { scenesEnabled } from "./scenes/sceneState";
import { heardByCharacter } from "./scenes/awareness";
import { stampServerRow } from "./scenes/awarenessStore";
import { buildCompanionPrompt, type CharacterData } from "./promptBuilder";
import { loadOperatorModel } from "./operatorModel";
import { notifyUser } from "./storeEvents";
import { logger } from "./logger";
import { generateAutonomousReflection } from "./animaJournal";
import { addSharedArtifact } from "./homeWorld";

async function todayForUser(userId: string): Promise<string> {
  try {
    const [row] = await db
      .select({ data: userProfiles.data })
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    const region = resolveUserRegion({ profile: regionHintsFromProfile(row?.data) });
    return formatDateOnlyKnowledge(new Date(), region.timezone, region.locale);
  } catch {
    return formatDateOnlyKnowledge(new Date(), null, null);
  }
}

export const PROACTIVE_FREQUENCIES = [24, 72, 168] as const;
export type ProactiveFrequency = (typeof PROACTIVE_FREQUENCIES)[number];

const DEFAULT_BATCH_SIZE = 2;
const DEFAULT_MIN_INACTIVE_HOURS = 8;
const MAX_MESSAGE_LENGTH = 320;

type ClaimedPreference = {
  userId: string;
  frequencyHours: number;
  lastSessionId: string | null;
};

export type Candidate = {
  sessionId: string;
  character: CharacterData;
  recentMessages: MsgData[];
};

export type ProactiveRunResult =
  | {
      status: "sent";
      userId: string;
      sessionId: string;
      characterName: string;
      delivered: number;
    }
  | {
      status: "skipped" | "failed";
      userId: string;
      reason: string;
    };

export function normalizeProactiveFrequency(value: unknown): ProactiveFrequency {
  const parsed = Number(value);
  return PROACTIVE_FREQUENCIES.includes(parsed as ProactiveFrequency)
    ? (parsed as ProactiveFrequency)
    : 24;
}

function boundedInteger(raw: string | undefined, fallback: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(max, Math.trunc(parsed)));
}

function truncate(value: unknown, max = 800): string {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function sanitizeProactiveMessage(value: unknown): string {
  let text = String(value ?? "")
    .trim()
    .replace(/^```(?:text)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .replace(/^["“]|["”]$/g, "")
    .trim();
  if (text.length > MAX_MESSAGE_LENGTH) {
    const shortened = text.slice(0, MAX_MESSAGE_LENGTH + 1);
    const sentenceEnd = Math.max(
      shortened.lastIndexOf("."),
      shortened.lastIndexOf("!"),
      shortened.lastIndexOf("?"),
    );
    text =
      sentenceEnd >= 80
        ? shortened.slice(0, sentenceEnd + 1)
        : `${text.slice(0, MAX_MESSAGE_LENGTH - 1).trimEnd()}…`;
  }
  return text;
}

export function vapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

function vapidKeys(): VapidKeys | null {
  const publicKey = vapidPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return {
    publicKey,
    privateKey,
    subject: process.env.VAPID_SUBJECT?.trim() || "mailto:support@anima-protocol.com",
  };
}

export function proactivePushConfigured(): boolean {
  return Boolean(vapidPublicKey() && process.env.VAPID_PRIVATE_KEY?.trim());
}

async function claimDuePreferences(limit: number): Promise<ClaimedPreference[]> {
  const { rows } = await getPool().query<{
    user_id: string;
    frequency_hours: number;
    last_session_id: string | null;
  }>(
    `WITH due AS (
       SELECT p.user_id
       FROM proactive_message_preferences p
       WHERE p.enabled = true
         AND p.next_message_at IS NOT NULL
         AND p.next_message_at <= now()
         AND EXISTS (
           SELECT 1 FROM push_subscriptions s WHERE s.user_id = p.user_id
         )
       ORDER BY p.next_message_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE proactive_message_preferences p
     SET next_message_at = now() + make_interval(hours => p.frequency_hours),
         updated_at = now()
     FROM due
     WHERE p.user_id = due.user_id
     RETURNING p.user_id, p.frequency_hours, p.last_session_id`,
    [limit],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    frequencyHours: row.frequency_hours,
    lastSessionId: row.last_session_id,
  }));
}

async function deferPreference(userId: string, hours: number): Promise<void> {
  await db
    .update(proactiveMessagePreferences)
    .set({
      nextMessageAt: new Date(Date.now() + hours * 60 * 60 * 1000),
      updatedAt: new Date(),
    })
    .where(eq(proactiveMessagePreferences.userId, userId));
}

async function completePreference(userId: string, sessionId: string): Promise<void> {
  await db
    .update(proactiveMessagePreferences)
    .set({
      lastSentAt: new Date(),
      lastSessionId: sessionId,
      updatedAt: new Date(),
    })
    .where(eq(proactiveMessagePreferences.userId, userId));
}

function isProactiveMessage(message: {
  metadata?: unknown;
  role?: string | null;
}): boolean {
  const metadata =
    message.metadata && typeof message.metadata === "object"
      ? (message.metadata as Record<string, unknown>)
      : {};
  return message.role === "assistant" && metadata.source === "proactive_push";
}

async function loadCandidate(
  userId: string,
  lastSessionId: string | null,
): Promise<Candidate | null> {
  const sessions = await db
    .select()
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.userId, userId),
        eq(chatSessions.mode, "solo"),
        sql`jsonb_array_length(${chatSessions.characterIds}) > 0`,
      ),
    )
    .orderBy(desc(chatSessions.updatedAt))
    .limit(12);

  const ordered = lastSessionId
    ? [
        ...sessions.filter((session) => session.id !== lastSessionId),
        ...sessions.filter((session) => session.id === lastSessionId),
      ]
    : sessions;
  const inactiveBefore = new Date(
    Date.now() -
      boundedInteger(
        process.env.PROACTIVE_MESSAGE_MIN_INACTIVE_HOURS,
        DEFAULT_MIN_INACTIVE_HOURS,
        168,
      ) *
        60 *
        60 *
        1000,
  );

  for (const session of ordered) {
    const newestFirst = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.userId, userId),
          eq(chatMessages.sessionId, session.id),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      // #763: read further back so unheard lines don't crowd out heard ones.
      .limit(scenesEnabled() ? 96 : 24);
    if (newestFirst.length === 0) continue;
    if (!newestFirst.some((message) => message.role === "user")) continue;
    if (newestFirst[0]!.createdAt > inactiveBefore) continue;
    // Never stack check-ins when the user has not answered the previous one.
    if (isProactiveMessage(newestFirst[0]!)) continue;

    const characterId = String(session.characterIds[0] || "");
    if (!characterId) continue;
    const [characterRow] = await db
      .select()
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          inArray(userEntities.entityName, ["Character", "Anima"]),
          eq(userEntities.entityId, characterId),
        ),
      )
      .limit(1);
    if (!characterRow) continue;
    const characterData = asObject(characterRow.data);
    const name = String(characterData.name || "").trim();
    if (!name) continue;

    return {
      sessionId: session.id,
      character: {
        ...characterData,
        id: String(characterData.id || characterId),
        name,
        ...(characterRow.entityName === "Anima"
          ? { _isAnima: true, universe: characterData.universe || "Anima" }
          : {}),
      } as CharacterData,
      recentMessages: newestFirst
        .reverse()
        // #763: she only recalls lines she heard (typed copies carry the stamp).
        .filter((message) => !scenesEnabled() || heardByCharacter(message, characterId, session.characterIds))
        .slice(-24)
        .map((message) => ({
          role: message.role,
          content: message.content,
          character_name: message.characterName || undefined,
          timestamp: message.createdAt.toISOString(),
        })),
    };
  }
  return null;
}

/** Hours since the newest message in the candidate session. */
export function gapHoursSince(recent: MsgData[], now = Date.now()): number {
  const last = recent[recent.length - 1]?.timestamp;
  const t = last ? Date.parse(String(last)) : NaN;
  return Number.isFinite(t) ? Math.max(0, (now - t) / 3_600_000) : 0;
}

async function maybeDreamOpener(userId: string, candidate: Candidate): Promise<{ id: string; fragment: string } | null> {
  try {
    const cfg = dreamConfig();
    const gapHours = gapHoursSince(candidate.recentMessages);
    if (!shouldSurfaceDream({ gapHours, config: cfg, roll: Math.random(), hasDream: true })) return null;
    const characterId = String(candidate.character.id);
    const dream = await pickDreamFragment(userId, characterId);
    if (!dream) return null;
    await recordDreamSurfacing({ dreamId: dream.id, userId, characterId, surface: "proactive", sessionId: candidate.sessionId });
    logger.info({ gapHours: Math.round(gapHours) }, "proactive: dream opener");
    return dream;
  } catch (err) {
    logger.info({ err: (err as Error)?.message }, "proactive: dream opener skipped");
    return null;
  }
}

async function generateMessage(
  userId: string,
  candidate: Candidate,
  signal: AbortSignal,
  maxTokens: number,
): Promise<string> {
  const [memory] = await db
    .select()
    .from(companionMemories)
    .where(
      and(
        eq(companionMemories.userId, userId),
        eq(companionMemories.characterId, String(candidate.character.id)),
      ),
    )
    .limit(1);
  const memories = memory
    ? [
        {
          characterId: memory.characterId,
          summary: memory.summary,
          facts: memory.facts,
          emotionalState: memory.emotionalState,
          resonanceNotes: memory.resonanceNotes,
          updatedAt: memory.updatedAt,
        },
      ]
    : [];
  // Agency Engine (ANIMA_KERNEL_AGENCY): follow up on an open thread when one is due.
  const thread = isKernelFeatureEnabled("agency")
    ? dueThread(extractOpenThreads(candidate.recentMessages))
    : null;
  if (thread) logger.info({ eventWord: thread.eventWord }, "proactive: thread follow-up");
  // Dream layer: after a long gap, occasionally open with a dream fragment.
  const dream = thread ? null : await maybeDreamOpener(userId, candidate);
  const instruction = thread
    ? threadFollowUpInstruction(thread)
    : dream
      ? dreamOpenerInstruction(dream.fragment)
      : "Send one warm, natural check-in as this character after some time apart. " +
    "Continue the relationship or conversation without claiming the user said something new. " +
    "Do not mention apps, notifications, inactivity, schedules, or being an AI. " +
    "Do not guilt, pressure, alarm, sexualize, or manipulate the user. " +
    "Keep it safe for a lock-screen preview, in character, and at most two short sentences.";
  const { model: operatorModel } = await loadOperatorModel(userId);
  // Calendar awareness: the check-in knows today's date and time of day.
  const worldKnowledge = await todayForUser(userId);
  const prompt = buildCompanionPrompt({
    systemPrompt: instruction,
    characters: [candidate.character],
    activeCharacter: candidate.character,
    memories,
    recentMessages: candidate.recentMessages,
    mode: "solo",
    content: "[Proactive outreach: send the check-in now.]",
    isCrossover: false,
    operatorModel,
    worldKnowledge,
  });
  const routed = routeModel("brief proactive companion check-in", {
    deepMode: false,
    conversationDepth: candidate.recentMessages.length,
  });
  try {
    const completion = await createChatCompletionWithFailover({
      tier: "light",
      model: routed.model,
      maxTokens,
      temperature: 0.8,
      messages: [{ role: "system", content: prompt }],
      signal,
      localOnly: true,
    });
    return sanitizeProactiveMessage(completion.content);
  } finally {
    // The background grant owns the abort. Nothing else to clear.
  }
}

async function appendStoreMessage(
  userId: string,
  sessionId: string,
  message: MsgData,
): Promise<MsgData> {
  return db.transaction(async (tx) => {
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
    const id = String(message.id || makeId());
    // #763: a proactive / outreach line is heard by whoever is in earshot
    // (and its speaker), like any other row. Flag off: unchanged.
    const data = await stampServerRow(tx, userId, sessionId, {
      ...message,
      id,
      session_id: sessionId,
      seq,
      created_date: message.created_date ?? message.timestamp ?? now,
      updated_date: now,
    }, scenesEnabled());
    await tx.insert(userEntities).values({
      userId,
      entityName: CHAT_MESSAGE,
      entityId: id,
      data,
    });
    return data;
  });
}

async function persistMessage(
  userId: string,
  candidate: Candidate,
  content: string,
  media: OutreachMedia | null = null,
): Promise<void> {
  const metadata: Record<string, unknown> = { source: "proactive_push" };
  const extra: Record<string, unknown> = { proactive: true };
  if (media) {
    metadata.media_kind = media.kind;
    metadata.attachments = [media.attachment];
    extra.attachments = [media.attachment];
  }
  await persistCompanionMessage(userId, candidate, content, metadata, extra);
}

/**
 * Append an assistant message to a session in both the store (user_entities)
 * and chat_messages, bump the session, and notify the user. Shared by the
 * proactive check-in and resting-mode delivery.
 */
export async function persistCompanionMessage(
  userId: string,
  candidate: Candidate,
  content: string,
  metadata: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const now = new Date();
  const message = {
    role: "assistant",
    content,
    character_id: candidate.character.id,
    character_name: candidate.character.name,
    timestamp: now.toISOString(),
    ...extra,
    metadata,
  };
  const stored = await appendStoreMessage(userId, candidate.sessionId, message);
  const typedMetadata = scenesEnabled() && stored.metadata && typeof stored.metadata === "object"
    ? (stored.metadata as Record<string, unknown>)
    : metadata;
  await Promise.all([
    db.insert(chatMessages).values({
      id: makeId(),
      sessionId: candidate.sessionId,
      userId,
      role: "assistant",
      content,
      characterId: String(candidate.character.id),
      characterName: candidate.character.name,
      isCrossover: false,
      metadata: typedMetadata,
      createdAt: now,
    }),
    db
      .update(chatSessions)
      .set({ updatedAt: now })
      .where(
        and(
          eq(chatSessions.userId, userId),
          eq(chatSessions.id, candidate.sessionId),
        ),
      ),
  ]);

  const [sessionRow] = await db
    .select()
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, CHAT_SESSION),
        eq(userEntities.entityId, candidate.sessionId),
      ),
    )
    .limit(1);
  if (sessionRow) {
    const sessionData = asObject(sessionRow.data);
    await db
      .update(userEntities)
      .set({
        data: {
          ...sessionData,
          last_message: truncate(content, 80),
          updated_date: now.toISOString(),
        },
        updatedAt: now,
      })
      .where(eq(userEntities.id, sessionRow.id));
  }
  notifyUser(userId);
}

async function deliverPush(
  userId: string,
  candidate: Candidate,
  content: string,
  mediaKind: OutreachMediaKind | null = null,
): Promise<number> {
  const vapid = vapidKeys();
  if (!vapid) return 0;
  const subscriptions = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
  const payload = JSON.stringify({
    title: pushTitleFor(String(candidate.character.name), mediaKind),
    body: content,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: `anima-session-${candidate.sessionId}`,
    data: { url: `/chat/${encodeURIComponent(candidate.sessionId)}` },
  });
  let delivered = 0;
  const expiredIds: number[] = [];
  await Promise.all(
    subscriptions.map(async (subscription) => {
      const target: PushTarget = {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
      };
      try {
        const result = await sendWebPush(target, payload, vapid, { ttl: 60 * 60 * 12 });
        if (result.ok) delivered += 1;
        else if (result.statusCode === 404 || result.statusCode === 410) {
          expiredIds.push(subscription.id);
        } else {
          logger.warn({ statusCode: result.statusCode }, "Character notification push rejected");
        }
      } catch (err) {
        logger.warn({ err: (err as Error)?.message }, "Character notification push failed");
      }
    }),
  );
  if (expiredIds.length > 0) {
    await db
      .delete(pushSubscriptions)
      .where(inArray(pushSubscriptions.id, expiredIds));
  }
  return delivered;
}

/**
 * Relationship OS side-effect after a successful proactive check-in:
 * the Anima writes a private journal reflection and may leave a
 * small artifact in the shared Home world.
 */
async function maybeWriteAutonomousReflection(
  userId: string,
  candidate: Candidate,
  proactiveContent: string,
): Promise<void> {
  try {
    const historySummary = candidate.recentMessages
      .slice(-8)
      .map((m) => `${m.role}: ${truncate(m.content, 160)}`)
      .concat([`assistant (proactive): ${truncate(proactiveContent, 200)}`])
      .join("\n");

    const reflection = await generateAutonomousReflection({
      userId,
      animaId: String(candidate.character.id),
      animaName: String(candidate.character.name),
      historySummary,
      relationshipLevel: 55,
      sourceSessionId: candidate.sessionId,
    });

    if (reflection) {
      // Leave a lasting artifact in Home so the Memory Palace grows.
      await addSharedArtifact({
        userId,
        name: reflection.title.slice(0, 64),
        memory: reflection.content.slice(0, 280),
      }).catch(() => null);
    }
  } catch {
    // Never block proactive delivery on journal / Home failures.
  }
}

async function runClaim(claim: ClaimedPreference): Promise<ProactiveRunResult> {
  try {
    const candidate = await loadCandidate(claim.userId, claim.lastSessionId);
    if (!candidate) {
      await deferPreference(claim.userId, 12);
      return {
        status: "skipped",
        userId: claim.userId,
        reason: "No eligible inactive chat",
      };
    }
    // Agency Engine tick (ANIMA_KERNEL_AGENCY): perceive → relevance → act or
    // stay silent. The clock only says she *may* reach out; the tick decides
    // whether she *should*. A tick failure falls back to today's behaviour.
    const characterId = String(candidate.character.id);
    const decision = isKernelFeatureEnabled("agency")
      ? await runAgencyTick({
          userId: claim.userId,
          characterId,
          recentMessages: candidate.recentMessages,
          frequencyHours: claim.frequencyHours,
        })
      : null;
    if (decision && !decision.act) {
      await deferPreference(claim.userId, decision.retryAfterHours);
      await recordAgencyOutcome(claim.userId, characterId, decision).catch(() => {});
      return {
        status: "skipped",
        userId: claim.userId,
        reason: `Agency silence: ${decision.silenceReason}`,
      };
    }
    if (await localChatActivityActive()) {
      return {
        status: "skipped",
        userId: claim.userId,
        reason: "Companion chat in progress",
      };
    }
    const background = await acquireLocalLlmBackground(`proactive:${claim.userId}`, {
      job: "proactive",
    });
    if (!background) {
      return {
        status: "skipped",
        userId: claim.userId,
        reason: "Companion chat in progress",
      };
    }
    let content = "";
    try {
      content = await generateMessage(
        claim.userId,
        candidate,
        background.signal,
        background.maxTokens(120),
      );
    } finally {
      // Release before media and delivery: a photo render must not hold the
      // local model slot that live chat needs.
      await background.release();
    }
    if (!content) {
      throw new Error("The model returned an empty proactive message");
    }
    // Anima media (ANIMA_KERNEL_MEDIA): sometimes a photo or voice note rides
    // along with the words. Null on any failure → text only.
    const media = await maybeOutreachMedia({
      userId: claim.userId,
      characterId,
      characterName: String(candidate.character.name),
      sessionId: candidate.sessionId,
      content,
      situation: decision?.situation ?? null,
      intent: decision?.act ? decision.intent : null,
    });
    await persistMessage(claim.userId, candidate, content, media);
    const delivered = await deliverPush(claim.userId, candidate, content, media?.kind ?? null);
    await completePreference(claim.userId, candidate.sessionId);
    if (decision?.act) {
      await recordAgencyOutcome(claim.userId, characterId, decision).catch(() => {});
    }

    // Fire-and-forget Relationship OS journal + Home artifact.
    // Released first so a journal call can skip on its own if a chat is waiting.
    void maybeWriteAutonomousReflection(claim.userId, candidate, content);

    return {
      status: "sent",
      userId: claim.userId,
      sessionId: candidate.sessionId,
      characterName: String(candidate.character.name),
      delivered,
    };
  } catch (err) {
    await deferPreference(claim.userId, 1).catch(() => {});
    return {
      status: "failed",
      userId: claim.userId,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runProactiveMessageBatch(): Promise<ProactiveRunResult[]> {
  const { drainDeferredLocalLlmJobs } = await import("./deferredLocalLlm");
  await drainDeferredLocalLlmJobs().catch((error) => {
    logger.warn({ error }, "Deferred local LLM drain failed");
  });
  // Resting mode: answer messages queued while the model was down. Runs even
  // when web push is not configured.
  const { deliverRestingQueue } = await import("./restingMode");
  await deliverRestingQueue()
    .then((summary) => {
      if (summary.attempted) logger.info({ summary }, "Resting queue drained");
    })
    .catch((error) => {
      logger.warn({ error }, "Resting queue drain failed");
    });
  if (!proactivePushConfigured()) {
    throw new Error("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are required");
  }
  const limit = boundedInteger(
    process.env.PROACTIVE_MESSAGE_BATCH_SIZE,
    DEFAULT_BATCH_SIZE,
    10,
  );
  const claims = await claimDuePreferences(limit);
  return Promise.all(claims.map(runClaim));
}

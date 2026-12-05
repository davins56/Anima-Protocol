import {
  createVisibleReplyFilter,
  finalizeAssistantReply,
} from "./visibleAssistantReply";
import {
  stripMachineTags,
  stripMachineTagsStreaming,
  stripStageMarkers,
  stripStageMarkersStreaming,
} from "./machineTags";
import { normalizeAct, stripActTags, stripActTagsStreaming } from "./actTags";

const EMPTY_REPLY_MESSAGE =
  "The companion returned an empty reply. Please try again.";

function rememberChatClientTrace(err, trace) {
  if (!err || typeof err !== "object") return;
  if (Object.prototype.hasOwnProperty.call(err, "chatClientTrace")) return;
  try {
    Object.defineProperty(err, "chatClientTrace", {
      value: trace,
      enumerable: false,
      configurable: true,
    });
  } catch {
    try {
      err.chatClientTrace = trace;
    } catch {
      /* A frozen error still propagates. The report can classify without a trace. */
    }
  }
}

/**
 * Consume a chat SSE async-iterable and surface tokens as they arrive.
 *
 * `/api/chat/messages` streams extras, then a `done` event that carries the
 * full visible reply. iPad Safari can drop the last content frame; `done.visible`
 * is the authoritative paint so an unclosed DeepSeek `<think>` still lands.
 *
 * onDelta receives the accumulated visible text so far.
 * A thrown error gets `chatClientTrace` (timings and flags only, never reply text).
 *
 * With `stripTags` (ANIMA_EMOTIONS on, #765) machine tags (`[EMOTION:…]`,
 * `[[…]]`) are hidden chunk-safely and removed from the final content, so
 * streamed and stored text match. `onAffect` receives the provisional early
 * `{ affect }` frame; it is never part of the returned payload. Both default
 * off, which leaves the stream exactly as before.
 *
 * With `onScene` (ANIMA_SITUATIONAL_SCENES on, #763) the additive
 * `{ scene_plan }` and `{ scene_event }` frames are handed to the caller,
 * `[[…]]` stage markers are hidden from the visible text (`stripStage`),
 * and a turn whose server plan picked nobody (`speakers: []`) resolves with
 * `scene_no_reply: true` instead of failing as an empty reply. A turn that
 * produced only stage-marker event rows (empty visible text after stripping
 * `[[exit]]` / `[[enter:…]]`) resolves with `scene_event_only: true`. A
 * successful `done` with empty visible text and no `scene_event` (every
 * marker was rejected) is a quiet no-op (`scene_quiet_noop: true`): no
 * empty_reply, no blank bubble. Only an explicit `code: "empty_reply"`
 * error frame is a failure. All default off, which leaves the stream
 * exactly as before.
 *
 * @param {AsyncIterable<{ content?: string, done?: boolean, error?: string, status?: string, affect?: unknown, scene_plan?: unknown, scene_event?: unknown }>} events
 * With `onTool` (chat upgrade 4, VITE_ANIMA_TOOLS on) each additive
 * `{ tool }` frame is handed to the caller. Off by default; today's client
 * ignores those frames, as before.
 *
 * With `onAct` each `{ act }` frame (ACT expression tag, ANIMA_ACT_TAGS) is
 * handed over as `{ expression, duration, motion?, at }`, in order with the
 * text, so the caller can change the face on that sentence. `{ act_clear }`
 * (a guard replaced the streamed reply) calls `onAct(null)`.
 *
 * @param {{ onDelta?: (accumulated: string) => void, onFirstToken?: (accumulated: string) => void, onStatus?: (event: object) => void, onAffect?: (frame: unknown) => void, stripTags?: boolean, stripStage?: boolean, onScene?: (frame: { scene_plan?: unknown, scene_event?: unknown }) => void, onTool?: (frame: unknown) => void, onAct?: (act: import("./actTags").Act | null) => void }} [hooks]
 */
export async function streamChatReply(events, { onDelta, onFirstToken, onStatus, onAffect, stripTags = false, stripStage = false, onScene, onTool, onAct } = {}) {
  let content = "";
  let doneEvent = null;
  let crisisResource = null;
  let sawFirst = false;
  let pending = null;
  let rafId = null;
  const replyFilter = createVisibleReplyFilter();
  const hasRaf = typeof requestAnimationFrame === "function";
  const startedAt = Date.now();
  let firstTokenAt = null;
  let sawQueueWait = false;
  let leftQueue = false;
  let serverError = false;

  const currentTrace = () => ({
    startedAt,
    firstTokenAt,
    sawQueueWait,
    leftQueue: leftQueue || firstTokenAt != null,
    sawFirstToken: firstTokenAt != null,
    partialKept: Boolean(String(content || "").trim()),
    serverError,
  });

  const noteStreamStatus = (event) => {
    if (!event || typeof event !== "object") return;
    if (event.status === "waiting") sawQueueWait = true;
    const progressPhase = event.phase;
    if (
      event.status === "thinking" ||
      event.status === "ensemble" ||
      (event.status === "progress" &&
        (progressPhase === "waking" || progressPhase === "generating"))
    ) {
      leftQueue = true;
    }
  };

  const flush = () => {
    rafId = null;
    if (pending == null) return;
    const next = pending;
    pending = null;
    onDelta?.(next);
  };

  const scheduleDelta = (accumulated) => {
    if (!onDelta) return;
    if (!hasRaf) {
      onDelta(accumulated);
      return;
    }
    pending = accumulated;
    if (rafId != null) return;
    rafId = requestAnimationFrame(flush);
  };

  // ACT tags (`<|ACT {…}|>`) are always hidden: the server normally sends
  // `{ act }` frames instead, this catches any that slip through.
  const streamView = (text) => {
    const shown = stripActTagsStreaming(text);
    return stripTags ? stripMachineTagsStreaming(shown) : stripStage ? stripStageMarkersStreaming(shown) : shown;
  };
  const finalView = (text) => {
    const shown = stripActTags(text);
    return stripTags ? stripMachineTags(shown) : stripStage ? stripStageMarkers(shown) : shown;
  };
  // #763: the server plan for this turn picked nobody (natural mode / narrator).
  let sceneNoSpeaker = false;
  let sawSceneEvent = false;

  const paintVisible = (next) => {
    const visible = finalizeAssistantReply(next, content);
    if (!visible) return;
    content = visible;
    if (!sawFirst) {
      sawFirst = true;
      if (firstTokenAt == null) firstTokenAt = Date.now();
      onFirstToken?.(content);
    }
    scheduleDelta(content);
  };

  try {
    for await (const event of events) {
      if (event?.crisis_resource) {
        crisisResource = event.crisis_resource;
      }
      if (event?.error) {
        serverError = true;
        const err = new Error(event.error);
        if (event.code) err.code = event.code;
        if (event.turn_id) err.turnId = event.turn_id;
        if (content) err.partialContent = content;
        if (crisisResource) err.crisisResource = crisisResource;
        if (event.resting === true) {
          err.resting = true;
          err.queued = event.queued === true;
        }
        throw err;
      }
      if (event?.status) {
        noteStreamStatus(event);
        onStatus?.(event);
      }
      if (onAffect && event?.affect && !event?.done) {
        try {
          onAffect(event.affect);
        } catch {
          // A cue is decoration; it never breaks the reply.
        }
      }
      if (onScene && !event?.done && (event?.scene_plan || event?.scene_event)) {
        const plan = event.scene_plan;
        if (event.scene_event) sawSceneEvent = true;
        if (
          plan &&
          typeof plan === "object" &&
          Array.isArray(/** @type {any} */ (plan).speakers) &&
          /** @type {any} */ (plan).speakers.length === 0
        ) {
          sceneNoSpeaker = true;
        }
        try {
          onScene({
            ...(event.scene_plan ? { scene_plan: event.scene_plan } : {}),
            ...(event.scene_event ? { scene_event: event.scene_event } : {}),
          });
        } catch {
          // Scene UI is decoration around the reply; it never breaks it.
        }
      }
      if (onTool && !event?.done && event?.tool) {
        try {
          onTool(event.tool);
        } catch {
          // Tool cards are UI around the reply; they never break it.
        }
      }
      if (onAct && !event?.done && event?.act_clear) {
        try {
          onAct(null);
        } catch {
          // Decoration only.
        }
      }
      if (onAct && !event?.done && event?.act) {
        const act = normalizeAct(event.act);
        if (act) {
          try {
            onAct(act);
          } catch {
            // An expression is decoration; it never breaks the reply.
          }
        }
      }
      if (event?.content && !event?.done) {
        replyFilter.push(event.content);
        paintVisible(streamView(replyFilter.peek()));
      }
      if (event?.done) {
        doneEvent = event;
        const terminal = event.visible || event.content;
        if (terminal) {
          paintVisible(
            finalView(finalizeAssistantReply(terminal, replyFilter.peek(), content)),
          );
        }
        break;
      }
    }
  } catch (err) {
    rememberChatClientTrace(err, currentTrace());
    throw err;
  } finally {
    if (rafId != null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (pending != null) flush();
    else if (content && onDelta) onDelta(content);
  }

  const finished = replyFilter.finish();
  content = finalizeAssistantReply(
    doneEvent?.visible,
    doneEvent?.content,
    finished.visible,
    content,
  );
  content = stripActTags(content);
  if (stripTags) content = stripMachineTags(content).trim();
  else if (stripStage) content = stripStageMarkers(content).trim();
  if (content && onDelta) onDelta(content);

  // #763: nobody speaks this turn by design. Not an error, no blank bubble.
  if (onScene && sceneNoSpeaker && !String(content || "").trim()) {
    return {
      ...(doneEvent || {}),
      content: "",
      scene_no_reply: true,
    };
  }

  // #763: the speaker only left (or brought someone in). Events were already
  // streamed; treating this as empty_reply would toast after a valid turn.
  if (onScene && sawSceneEvent && !String(content || "").trim()) {
    return {
      ...(doneEvent || {}),
      content: "",
      scene_event_only: true,
    };
  }

  // #763: a successful `done` with nothing visible and no events — every
  // marker was rejected, or the server recorded `scene_event_only`. Keep
  // the user line, show no bubble, and do not toast. Only `code:
  // "empty_reply"` on an error frame is a failure.
  const successfulDone =
    Boolean(doneEvent?.done) && !doneEvent.error && doneEvent.code !== "empty_reply";
  if (onScene && successfulDone && !String(content || "").trim()) {
    return {
      ...doneEvent,
      content: "",
      ...(doneEvent.scene_event_only === true ? { scene_event_only: true } : { scene_quiet_noop: true }),
    };
  }

  // A stream that finished (or closed without `done`) with nothing visible
  // must fail loudly so the caller toasts instead of leaving a blank turn.
  if (!String(content || "").trim()) {
    const err = new Error(EMPTY_REPLY_MESSAGE);
    err.code = "empty_reply";
    if (doneEvent?.turn_id) err.turnId = doneEvent.turn_id;
    rememberChatClientTrace(err, currentTrace());
    throw err;
  }

  return {
    ...(doneEvent || {}),
    content,
    ...(crisisResource && !doneEvent?.crisis_resource
      ? { crisis_resource: crisisResource }
      : {}),
  };
}

export function isChatTurnCollisionError(error) {
  if (!error) return false;
  if (error.status === 409) return true;
  if (error.code === "turn_in_flight" || error.code === "turn_id_conflict") {
    return true;
  }
  return /already being processed|already used for a different message/i.test(
    String(error.message || ""),
  );
}

/** 409 / turn_in_flight means the first generate for this turn is still running. */
export function isTurnStillRunningError(error) {
  if (!error) return false;
  if (error.code === "turn_in_flight" || error.status === 409) return true;
  return /already being processed/i.test(String(error.message || ""));
}

function defaultMintTurnId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `turn_${crypto.randomUUID()}`;
  }
  return `turn_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Companion send wrapper: a reused `turn_id` can replay prior text (`replayed`).
 * Mint a fresh id and retry that once so turn-2 never keeps the previous
 * assistant bubble.
 *
 * Do not retry `turn_in_flight` / HTTP 409. That response means the first
 * generate is still running on the single-slot Ollama host. A new turn id
 * would queue a second generate behind it.
 *
 * @param {{
 *   send: (turnId: string) => AsyncIterable<object>,
 *   turnId: string,
 *   mintTurnId?: () => string,
 *   onRetry?: (turnId: string) => void,
 *   onDelta?: (accumulated: string) => void,
 *   onFirstToken?: (accumulated: string) => void,
 *   onStatus?: (event: object) => void,
 *   onAffect?: (frame: unknown) => void,
 *   stripTags?: boolean,
 *   stripStage?: boolean,
 *   onScene?: (frame: { scene_plan?: unknown, scene_event?: unknown }) => void,
 *   onTool?: (frame: unknown) => void,
 *   onAct?: (act: import("./actTags").Act | null) => void,
 * }} args
 */
export async function streamChatReplyWithTurnRetry({
  send,
  turnId,
  mintTurnId = defaultMintTurnId,
  onRetry,
  onDelta,
  onFirstToken,
  onStatus,
  onAffect,
  stripTags = false,
  stripStage = false,
  onScene,
  onTool,
  onAct,
}) {
  let currentTurnId = turnId;
  let retried = false;
  for (;;) {
    try {
      const result = await streamChatReply(send(currentTurnId), {
        onDelta,
        onFirstToken,
        onStatus,
        ...(onAffect ? { onAffect } : {}),
        ...(stripTags ? { stripTags: true } : {}),
        ...(stripStage ? { stripStage: true } : {}),
        ...(onScene ? { onScene } : {}),
        ...(onTool ? { onTool } : {}),
        ...(onAct ? { onAct } : {}),
      });
      if (result?.replayed && !retried) {
        retried = true;
        currentTurnId = mintTurnId();
        // The discarded stream's expression must not linger on the retry.
        onAct?.(null);
        onRetry?.(currentTurnId);
        continue;
      }
      return { ...result, turn_id: result?.turn_id || currentTurnId };
    } catch (error) {
      if (
        !retried &&
        isChatTurnCollisionError(error) &&
        !isTurnStillRunningError(error)
      ) {
        retried = true;
        currentTurnId = mintTurnId();
        // The discarded stream's expression must not linger on the retry.
        onAct?.(null);
        onRetry?.(currentTurnId);
        continue;
      }
      throw error;
    }
  }
}

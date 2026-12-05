// @ts-check
/**
 * Expression / action tags (`<|ACT {"expression":"happy","duration":3}|>`).
 *
 * The server takes them out of the stream and sends `{ act }` frames in their
 * place (api-server lib/actTags.ts, ANIMA_ACT_TAGS). This module is the
 * client's safety net and the frame reader:
 *   - `stripActTags` / `stripActTagsStreaming` hide any tag that still
 *     reaches the browser (an older server, a replay), chunk-safely;
 *   - `normalizeAct` turns a frame into `{ expression, duration, motion, at }`
 *     with an expression the mood portrait knows (moodDetector MOODS keys).
 *
 * Other code listens for the `anima:act` window event (ACT_EVENT) rather than
 * reading this module, so world bodies can react to the same tag.
 */

export const ACT_EVENT = "anima:act";
export const ACT_TAG_MAX = 200;
export const ACT_DEFAULT_DURATION = 4;
export const ACT_MAX_DURATION = 12;

export const ACT_EXPRESSIONS = Object.freeze([
  "happy",
  "playful",
  "romantic",
  "anxious",
  "sad",
  "hostile",
  "fearful",
  "curious",
  "tender",
  "watchful",
  "cold",
  "neutral",
]);
const EXPRESSION_SET = new Set(ACT_EXPRESSIONS);

// Complete tag: "<|" + optional spaces + ACT + word boundary + body + "|>".
const TAG_BODY = `[^\\n]{0,${ACT_TAG_MAX - 7}}?`;
const TAG = String.raw`<\|[ \t]*ACT\b${TAG_BODY}\|>`;
// A tag at a line start keeps the line's indentation, takes the spaces after it.
const LINE_START_TAG_RE = new RegExp(String.raw`(^|\n)([ \t]*)${TAG}[ \t]*`, "gi");
const AFTER_SPACE_TAG_RE = new RegExp(String.raw`([ \t])${TAG}[ \t]*`, "gi");
const INLINE_TAG_RE = new RegExp(TAG, "gi");
const TAG_AT_START_RE = new RegExp(`^${TAG}`, "i");
const TAG_ONLY_RE = new RegExp(TAG, "i");

/**
 * Remove complete ACT tags. Unclosed fragments stay as text.
 * @param {string} text
 */
export function stripActTags(text) {
  const value = String(text ?? "");
  if (!value.includes("<|")) return value;
  // A match longer than the tag limit is plain text, as on the server.
  const fits = (/** @type {string} */ m) => (m.match(TAG_ONLY_RE)?.[0].length ?? Infinity) <= ACT_TAG_MAX;
  return value
    .replace(LINE_START_TAG_RE, (m, a, b) => (fits(m) ? a + b : m))
    .replace(AFTER_SPACE_TAG_RE, (m, a) => (fits(m) ? a : m))
    .replace(INLINE_TAG_RE, (m) => (fits(m) ? "" : m));
}

/**
 * Could `fragment` (starting with "<") still grow into an ACT tag?
 * @param {string} fragment
 */
function couldBecomeActTag(fragment) {
  if (fragment.length >= ACT_TAG_MAX || fragment.includes("\n")) return false;
  if (fragment === "<") return true;
  if (/^<\|[ \t]*(?:A(?:C(?:T)?)?)?$/i.test(fragment)) return true;
  return /^<\|[ \t]*ACT\b/i.test(fragment) && !fragment.includes("|>", 2);
}

/**
 * Mid-stream view: strip complete tags and hold back a trailing fragment
 * that could still become one.
 * @param {string} text accumulated visible text so far
 */
export function stripActTagsStreaming(text) {
  const value = String(text ?? "");
  if (!value.includes("<")) return value;
  const windowStart = Math.max(0, value.length - ACT_TAG_MAX);
  let cut = -1;
  for (let i = value.indexOf("<", windowStart); i !== -1; i = value.indexOf("<", i + 1)) {
    const fragment = value.slice(i);
    if (TAG_AT_START_RE.test(fragment)) continue;
    if (couldBecomeActTag(fragment)) {
      cut = i;
      break;
    }
  }
  const head = cut === -1 ? value : value.slice(0, cut);
  return stripActTags(head);
}

/**
 * @typedef {{ expression: string | null, duration: number, motion?: string, at: number }} Act
 */

/**
 * Validate an `{ act }` frame from the server. Returns null for junk.
 * @param {unknown} frame
 * @returns {Act | null}
 */
export function normalizeAct(frame) {
  if (!frame || typeof frame !== "object") return null;
  const raw = /** @type {Record<string, unknown>} */ (frame);
  const key = String(raw.expression ?? "").trim().toLowerCase();
  const expression = EXPRESSION_SET.has(key) ? key : null;
  const seconds = Number(raw.duration);
  const duration =
    Number.isFinite(seconds) && seconds > 0
      ? Math.min(ACT_MAX_DURATION, Math.max(0.5, seconds))
      : ACT_DEFAULT_DURATION;
  const motion = String(raw.motion ?? "").trim().toLowerCase();
  const at = Number(raw.at);
  if (!expression && !motion) return null;
  /** @type {Act} */
  const act = { expression, duration, at: Number.isFinite(at) && at >= 0 ? Math.floor(at) : 0 };
  if (/^[a-z][a-z_-]{0,23}$/.test(motion)) act.motion = motion;
  else if (!expression) return null;
  return act;
}

/**
 * The short-lived ACT expression for `characterId`, or null.
 * @param {{ characterId: string | null, expression: string } | null | undefined} actExpression
 * @param {string | null | undefined} characterId
 */
export function actMoodFor(actExpression, characterId) {
  if (!actExpression?.expression) return null;
  if (actExpression.characterId && actExpression.characterId !== characterId) return null;
  return actExpression.expression;
}

/**
 * Tell any listener (portrait, world bodies) about an act.
 * @param {Act} act
 * @param {{ characterId?: string | null }} [context]
 */
export function dispatchAct(act, context = {}) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(
      new CustomEvent(ACT_EVENT, { detail: { ...act, characterId: context.characterId ?? null } }),
    );
  } catch {
    // Decoration only; never breaks the reply.
  }
}

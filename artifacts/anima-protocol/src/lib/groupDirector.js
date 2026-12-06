/**
 * Group Director — makes a group scene feel like a room, not a roster.
 *
 * pickNextSpeakers decides who MUST answer (a pin, or someone addressed by
 * name). Everything else used to be a uniform coin flip for one speaker, and
 * nobody else ever reacted unless the user named them. This module fills the
 * gaps, all pure and testable with an injected `rng`:
 *
 *   directGroupSpeaker  — when nobody was addressed, weigh who would
 *                         naturally speak: who the message is about (topic
 *                         overlap with their sheet), who was just talked
 *                         about, and who has been quiet longest. Never the
 *                         same speaker twice in a row unless they are alone.
 *   rankGroupResponders — "you guys", "everyone", "what do you all think":
 *                         two or three characters answer, ordered by the
 *                         same weights (not by cast order).
 *   planReaction        — after a reply lands, decide whether someone else
 *                         speaks before the user: a character who was just
 *                         addressed by another character always answers;
 *                         otherwise a weighted bystander may react, with a
 *                         chance that halves on every extra beat and a hard
 *                         cap so the scene always hands back to the user.
 */
import { findAddressedSpeakers, foldText } from "./pickNextSpeakers";

const STOPWORDS = new Set(
  (
    "about above after again against also among because been before being below between both " +
    "could does doing down during each from further have having here hers herself himself into " +
    "itself just like more most much must myself only other ours ourselves over same should some " +
    "such than that their theirs them themselves then there these they this those through under " +
    "until very want were what when where which while whom will with would your yours yourself " +
    "yourselves really think know going gonna yeah okay well still even back make made time"
  ).split(" "),
);

const GROUP_WIDE =
  /\b(every(one|body)|all of (you|ya|y'all)|you all|y'?all|you guys|you lot|guys|team|squad|both of you|you two|you three|anyone|anybody|somebody|someone)\b/i;

export const DEFAULT_REACTION_CHANCE = 0.45;
export const DEFAULT_MAX_CHAIN = 3;

function normalizeId(value) {
  return value == null ? "" : String(value).trim();
}

function roleOf(message) {
  return String(message?.role || "").toLowerCase();
}

function isIgnorable(message) {
  if (!message || message.is_streaming) return true;
  const role = roleOf(message);
  if (role === "system") return true;
  const name = foldText(message.character_name ?? message.characterName).trim();
  return (
    name === "narrator" ||
    name === "__typing__" ||
    name === "__thinking__" ||
    name === "orchestrator"
  );
}

function conversation(messages) {
  return (Array.isArray(messages) ? messages : []).filter((m) => !isIgnorable(m));
}

function speakerIdOf(message, participants) {
  if (!message || roleOf(message) !== "assistant") return null;
  const byId = normalizeId(message.character_id ?? message.characterId);
  if (byId && participants.some((c) => normalizeId(c.id) === byId)) return byId;
  const needle = foldText(message.character_name ?? message.characterName).trim();
  if (!needle) return null;
  const match = participants.find((c) => foldText(c.name).trim() === needle);
  return match ? normalizeId(match.id) : null;
}

export function tokenize(text) {
  const words = foldText(text).match(/[\p{L}\p{N}']+/gu) || [];
  const out = new Set();
  for (const raw of words) {
    const word = raw.replace(/'s$/, "").replace(/'/g, "");
    if (word.length < 4 || STOPWORDS.has(word)) continue;
    out.add(word);
  }
  return out;
}

function profileTokens(character) {
  return tokenize(
    [
      character?.personality,
      character?.backstory,
      character?.speaking_style,
      character?.universe,
      character?.description,
      character?.occupation,
      Array.isArray(character?.tags) ? character.tags.join(" ") : character?.tags,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

/** True when the line speaks to the whole group rather than one person. */
export function isGroupWideAddress(text) {
  return GROUP_WIDE.test(String(text || ""));
}

/**
 * Relevance weights for every participant. Exposed for tests and for a
 * future debug overlay; callers normally use the pickers below.
 */
export function scoreParticipants({ participants = [], messages = [], latestMessage = "" } = {}) {
  const convo = conversation(messages);
  const latestText =
    String(latestMessage || "").trim() ||
    String([...convo].reverse().find((m) => String(m?.content || "").trim())?.content || "");
  const topic = tokenize(latestText);

  // Turns since each participant last spoke (Infinity = never in window).
  const lastIndex = new Map();
  convo.forEach((message, index) => {
    const id = speakerIdOf(message, participants);
    if (id) lastIndex.set(id, index);
  });

  // Who the most recent character line talked ABOUT (named, not addressed).
  const lastAssistant = [...convo].reverse().find((m) => roleOf(m) === "assistant");
  const lastAuthor = speakerIdOf(lastAssistant, participants);
  const talkedAbout = new Set(
    lastAssistant
      ? findAddressedSpeakers(String(lastAssistant.content || ""), participants)
          .map((c) => normalizeId(c.id))
          .filter((id) => id !== lastAuthor)
      : [],
  );

  return participants.map((character) => {
    const id = normalizeId(character.id);
    const seen = lastIndex.has(id);
    const gap = seen ? convo.length - 1 - lastIndex.get(id) : Infinity;
    const quiet = seen ? Math.min(3, gap) * 0.6 : 1.5;
    const sheet = profileTokens(character);
    let overlap = 0;
    for (const word of topic) if (sheet.has(word)) overlap += 1;
    const relevance = Math.min(3, overlap) * 1.5;
    const mention = talkedAbout.has(id) ? 2 : 0;
    return {
      character,
      id,
      weight: 1 + quiet + relevance + mention,
      parts: { quiet, relevance, mention },
    };
  });
}

function weightedPick(scored, rng) {
  if (!scored.length) return null;
  const total = scored.reduce((sum, s) => sum + Math.max(0, s.weight), 0);
  const roll = typeof rng === "function" ? rng() : Math.random();
  const clamped = Number.isFinite(roll) ? Math.min(0.999999, Math.max(0, roll)) : 0;
  let target = clamped * total;
  for (const entry of scored) {
    target -= Math.max(0, entry.weight);
    if (target < 0) return entry;
  }
  return scored[scored.length - 1];
}

function lastSpeaker(messages, participants) {
  const convo = conversation(messages);
  for (let i = convo.length - 1; i >= 0; i -= 1) {
    const id = speakerIdOf(convo[i], participants);
    if (id) return id;
  }
  return null;
}

/**
 * Weighted pick for an unaddressed turn.
 * @returns {object | null} the chosen participant
 */
export function directGroupSpeaker({
  participants = [],
  messages = [],
  latestMessage = "",
  lastSpeakerId = null,
  excludeIds = [],
  rng = Math.random,
} = {}) {
  const pool = participants.filter((c) => c?.id && c?.name);
  if (!pool.length) return null;
  const last = normalizeId(lastSpeakerId) || lastSpeaker(messages, pool);
  const excluded = new Set([last, ...excludeIds.map(normalizeId)].filter(Boolean));
  const candidates = pool.filter((c) => !excluded.has(normalizeId(c.id)));
  const usable = candidates.length ? candidates : pool;
  const scored = scoreParticipants({ participants: usable, messages, latestMessage });
  return weightedPick(scored, rng)?.character || null;
}

/**
 * Who answers a question put to the whole group, best first. Larger casts
 * get three voices, two-person casts get both, never more than the cast.
 */
export function rankGroupResponders({
  participants = [],
  messages = [],
  latestMessage = "",
  rng = Math.random,
  max,
} = {}) {
  const pool = participants.filter((c) => c?.id && c?.name);
  const limit = Math.min(pool.length, max ?? (pool.length >= 4 ? 3 : pool.length));
  const remaining = scoreParticipants({ participants: pool, messages, latestMessage });
  const ordered = [];
  while (ordered.length < limit && remaining.length) {
    const pick = weightedPick(remaining, rng);
    ordered.push(pick.character);
    remaining.splice(remaining.indexOf(pick), 1);
  }
  return ordered;
}

/** Character replies stacked after the latest user line. */
export function trailingCharacterBeats(messages) {
  let count = 0;
  const convo = conversation(messages);
  for (let i = convo.length - 1; i >= 0; i -= 1) {
    const role = roleOf(convo[i]);
    if (role === "user") break;
    if (role === "assistant") count += 1;
  }
  return count;
}

/**
 * After a character's reply lands: should another character speak before
 * the user does, and who?
 *
 * @returns {{ character: object, reason: "addressed" | "reaction" } | null}
 */
export function planReaction({
  participants = [],
  messages = [],
  rng = Math.random,
  reactionChance = DEFAULT_REACTION_CHANCE,
  maxChain = DEFAULT_MAX_CHAIN,
} = {}) {
  const pool = participants.filter((c) => c?.id && c?.name);
  if (pool.length < 2) return null;
  const convo = conversation(messages);
  const latest = convo[convo.length - 1];
  if (!latest || roleOf(latest) !== "assistant") return null;

  const beats = trailingCharacterBeats(convo);
  if (beats >= maxChain) return null;

  const author = speakerIdOf(latest, pool);
  const text = String(latest.content || "");

  // A character spoke straight to another character: they answer.
  const addressed = findAddressedSpeakers(text, pool).filter(
    (c) => normalizeId(c.id) !== author,
  );
  if (addressed.length) {
    // Skip anyone who already answered in this run of character beats.
    const spoken = new Set();
    for (let i = convo.length - 1; i >= 0 && roleOf(convo[i]) !== "user"; i -= 1) {
      const id = speakerIdOf(convo[i], pool);
      if (id && id !== author) spoken.add(id);
    }
    const next = addressed.find((c) => !spoken.has(normalizeId(c.id)));
    if (next) return { character: next, reason: "addressed" };
  }

  // A question with no named addressee belongs to the user — hand back.
  if (/\?\s*["'”’)*_~]*\s*$/.test(text.trim())) return null;

  const chance = Math.max(0, Math.min(1, reactionChance)) * 0.5 ** Math.max(0, beats - 1);
  const roll = typeof rng === "function" ? rng() : Math.random();
  if (!(roll < chance)) return null;

  const character = directGroupSpeaker({
    participants: pool,
    messages: convo,
    latestMessage: text,
    lastSpeakerId: author,
    rng,
  });
  return character ? { character, reason: "reaction" } : null;
}

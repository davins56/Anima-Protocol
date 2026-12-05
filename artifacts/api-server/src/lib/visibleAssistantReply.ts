/**
 * Reasoning models such as DeepSeek R1 (Workers AI
 * `@cf/deepseek-ai/deepseek-r1-distill-qwen-32b`, the pre-Llama default and
 * still selectable via ANIMA_WORKERS_AI_MODEL) wrap chain-of-thought in `<think>…</think>`. Production often returns
 * unclosed `<think>`-only text with no post-think answer. Waiting for
 * `</think>` hides the only usable tokens and leaves an empty bubble.
 */
import { stripActTags } from "./actTags";

const CLOSED_THINK_RE = /<think(?:ing)?\b[^>]*>[\s\S]*?<\/think(?:ing)?>/gi;
const UNCLOSED_THINK_RE = /<think(?:ing)?\b[^>]*>[\s\S]*$/i;
const INNER_THINK_RE = /<think(?:ing)?\b[^>]*>([\s\S]*?)(?:<\/think(?:ing)?>|$)/gi;
const HAS_THINK_RE = /<think(?:ing)?\b/i;

export function hasThinkMarkup(raw: string): boolean {
  return HAS_THINK_RE.test(String(raw ?? ""));
}

export function visibleAssistantReply(
  raw: string,
  opts: { allowThinkFallback?: boolean } = {},
): string {
  const text = String(raw ?? "");
  if (!HAS_THINK_RE.test(text)) return text;
  const remainder = text.replace(CLOSED_THINK_RE, "").replace(UNCLOSED_THINK_RE, "");
  if (remainder.trim()) {
    return remainder.replace(/^\s+/, "");
  }
  if (opts.allowThinkFallback === false) return "";
  const inners: string[] = [];
  for (const match of text.matchAll(INNER_THINK_RE)) {
    const inner = String(match[1] ?? "").trim();
    if (inner) inners.push(inner);
  }
  return inners.join("\n\n");
}

function finalizeRaw(parts: Array<string | null | undefined>, stripActs: boolean): string {
  for (const part of parts) {
    const text = stripActs ? stripActTags(part || "") : part || "";
    const visible = visibleAssistantReply(text, { allowThinkFallback: true }).trim();
    if (visible) return visible;
  }
  return "";
}

/**
 * Canonical visible text for a finished turn. Never waits for `</think>`.
 * ACT expression tags come off, so every reply guard (repeat, stock line,
 * role swap) judges the words the person will see.
 */
export function finalizeAssistantReply(
  ...parts: Array<string | null | undefined>
): string {
  return finalizeRaw(parts, true);
}

const SENTENCE_END_RE = /[.!?…]["'”’)\]*_~]*(?=\s|$)/g;
const COMPLETE_SENTENCE_RE = /[.!?…]["'”’)\]*_~]*$/;
const NAMED_HONORIFIC_RE =
  /\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|e\.g|i\.e)$/i;
const INITIALISM_RE = /(?:[A-Za-z]\.)+[A-Za-z]$/;

/** Index just after the last real sentence end, or -1 when there is none. */
function lastSentenceEnd(value: string): number {
  let sentenceEnd = -1;
  for (const match of value.matchAll(SENTENCE_END_RE)) {
    const index = match.index ?? 0;
    const before = value.slice(0, index);
    const rest = value.slice(index + match[0].length).trim();
    // "Mr. Smith" and a cut-off "Dr." are not sentence ends.
    if (NAMED_HONORIFIC_RE.test(before)) continue;
    // "the U.S. last year" is not a sentence end. "I live in the U.S." is.
    if (INITIALISM_RE.test(before) && rest) continue;
    sentenceEnd = index + match[0].length;
  }
  return sentenceEnd;
}

/**
 * A dropped stream is saved only through the last finished sentence.
 * A fragment with no sentence end is kept so the turn can still be marked
 * cut off; callers must not mine that fragment for memory or mood.
 */
export function trimToLastFullSentence(text: string): string {
  const value = String(text ?? "").trimEnd();
  if (!value) return value;
  const sentenceEnd = lastSentenceEnd(value);
  if (sentenceEnd > 0) return value.slice(0, sentenceEnd).trimEnd();
  return value;
}

/**
 * A stall always leaves a partial. A token cap does too when the trim
 * shortened the text, or when the text never reached a real sentence end.
 * A reply that already ended on a sentence is left alone.
 */
export function keptPartialNeedsCutOff(
  original: string,
  settled: string,
  meta: { timedOut?: boolean; finishReason?: string | null } = {},
): boolean {
  const kept = settled.trim();
  if (!kept) return false;
  if (meta.timedOut) return true;
  if (meta.finishReason !== "length") return false;
  if (kept !== original.trim()) return true;
  return lastSentenceEnd(kept) !== kept.length;
}

/** True when a saved turn or message was kept after the model stream dropped. */
export function isCutOffReply(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const record = metadata as Record<string, unknown>;
  return record.reply_interrupted === true || record.cut_off === true;
}

/**
 * Lone `*action*` spans. Bold `**labels**` are not action lines.
 * `closeAt` is the index just after the last closed action.
 */
function scanActionMarkers(value: string): { closeAt: number; unclosed: boolean } {
  let i = 0;
  let closeAt = -1;
  let unclosed = false;
  while (i < value.length) {
    if (value[i] !== "*") {
      i += 1;
      continue;
    }
    if (value[i + 1] === "*") {
      i += 2;
      continue;
    }
    let j = i + 1;
    while (j < value.length && value[j] !== "*") j += 1;
    if (j >= value.length || value[j + 1] === "*") {
      unclosed = true;
      break;
    }
    closeAt = j + 1;
    unclosed = false;
    i = j + 1;
  }
  return { closeAt, unclosed };
}

/**
 * A reply cut off by the token cap or a stall ends mid-word
 * ("...the quiet, undist"). Keep the longer of the last finished sentence
 * or the last closed `*action*`. If neither exists, keep the text and close
 * an open action so a lone `*` is not left hanging.
 */
export function trimToLastCompleteSentence(text: string): string {
  const value = String(text ?? "").trimEnd();
  if (!value) return value;
  if (lastSentenceEnd(value) === value.length && COMPLETE_SENTENCE_RE.test(value)) {
    return value;
  }
  const sentenceEnd = lastSentenceEnd(value);
  const action = scanActionMarkers(value);
  const cut = Math.max(sentenceEnd, action.closeAt);
  if (cut > 0) return value.slice(0, cut).trimEnd();
  if (action.unclosed) return `${value}*`;
  return value;
}

/**
 * Token-cap and stall cuts keep the last sentence or closed action.
 * An interrupted stream is cut back to the last full sentence only.
 * A stopped-early fragment is left alone.
 */
export function settleCappedReply(
  text: string,
  meta: {
    timedOut?: boolean;
    finishReason?: string | null;
    stoppedEarly?: boolean;
    interrupted?: boolean;
  } = {},
): string {
  if (meta.stoppedEarly && !meta.interrupted) return text;
  if (meta.interrupted) return trimToLastFullSentence(text);
  if (meta.timedOut || meta.finishReason === "length") {
    return endCappedFragment(trimToLastCompleteSentence(text));
  }
  return text;
}

/**
 * A capped reply with no finished sentence or closed action to fall back on
 * ends on a half-written word ("...within this virt"). Drop that last word
 * and close with an ellipsis so it never stops mid-word.
 */
function endCappedFragment(text: string): string {
  const value = String(text ?? "").trimEnd();
  if (!value) return value;
  if (lastSentenceEnd(value) === value.length) return value;
  if (/[*…"”')\]]$/.test(value)) return value;
  const lastSpace = value.search(/\s+\S*$/);
  if (lastSpace <= 0) return value;
  return `${value.slice(0, lastSpace).replace(/[\s,;:\-–—]+$/, "")}…`;
}

export function createVisibleReplyFilter() {
  let raw = "";
  let emittedVisible = "";

  // Unclosed `<think>` is how DeepSeek R1 often replies. Surface inner text
  // as it arrives — do not wait for a closing tag that never comes.
  const peek = () => visibleAssistantReply(raw, { allowThinkFallback: true });
  const peekAnswer = () =>
    visibleAssistantReply(raw, { allowThinkFallback: false });

  return {
    peek,
    peekAnswer,
    hasPostThinkAnswer: () => peekAnswer().trim().length > 0,
    push(delta: string): string {
      raw += String(delta ?? "");
      const next = peek();
      if (next.startsWith(emittedVisible)) {
        const extra = next.slice(emittedVisible.length);
        emittedVisible = next;
        return extra;
      }
      // Remainder replaced think-fallback once `</think>` + answer arrived.
      // Do not emit a non-prefix extra — SSE clients concatenate chunks.
      // finish() / done.content carry the replacement.
      return "";
    },
    finish(): { visible: string; emitted: string } {
      // Compare like with like: the streamed deltas still carry ACT tags
      // (the route's ActTagFilter removes them), so the tail is computed on
      // the raw text, or a tagged reply would be emitted a second time.
      const next = finalizeRaw([raw], false);
      let extra = "";
      if (next.startsWith(emittedVisible)) {
        extra = next.slice(emittedVisible.length);
      } else if (next && !emittedVisible) {
        extra = next;
      } else if (next !== emittedVisible) {
        extra = next;
      }
      emittedVisible = next;
      return { visible: next, emitted: extra };
    },
  };
}

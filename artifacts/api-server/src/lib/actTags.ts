/**
 * Expression / action tags in the companion reply stream.
 *
 * The model may put `<|ACT {"expression":"happy","duration":3}|>` right before
 * the sentence it belongs to. The tag never reaches the bubble, the stored
 * reply or the voice: `ActTagFilter` takes it out of the stream chunk-safely
 * and hands back an `act` at the exact place it stood, so the client can
 * change the companion's face (and, later, world gestures) on that sentence.
 *
 * Off unless ANIMA_ACT_TAGS is on. With the flag off the prompt never asks for
 * tags, but a stray tag is still removed, so nothing machine-shaped is shown.
 * Pure helpers, no I/O.
 */
import { readRuntimeEnv } from "./cloudflareEnv";

/** Expressions the client knows how to show (moodDetector MOODS keys). */
export const ACT_EXPRESSIONS = [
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
] as const;
export type ActExpression = (typeof ACT_EXPRESSIONS)[number];

/** Common words a model reaches for, mapped onto the expressions above. */
const EXPRESSION_ALIASES: Record<string, ActExpression> = {
  joy: "happy",
  joyful: "happy",
  glad: "happy",
  smile: "happy",
  smiling: "happy",
  excited: "happy",
  laugh: "playful",
  laughing: "playful",
  teasing: "playful",
  mischievous: "playful",
  flirty: "romantic",
  loving: "romantic",
  love: "romantic",
  shy: "tender",
  soft: "tender",
  warm: "tender",
  caring: "tender",
  nervous: "anxious",
  worried: "anxious",
  embarrassed: "anxious",
  unhappy: "sad",
  hurt: "sad",
  crying: "sad",
  angry: "hostile",
  annoyed: "hostile",
  mad: "hostile",
  scared: "fearful",
  afraid: "fearful",
  surprised: "curious",
  thinking: "curious",
  thoughtful: "curious",
  interested: "curious",
  wary: "watchful",
  suspicious: "watchful",
  serious: "watchful",
  distant: "cold",
  calm: "neutral",
};

const EXPRESSION_SET = new Set<string>(ACT_EXPRESSIONS);

/** Seconds an expression holds when the tag gives none, and the clamp. */
export const ACT_DEFAULT_DURATION = 4;
export const ACT_MAX_DURATION = 12;
/** Longest tag we treat as a tag; anything longer is plain text. */
export const ACT_TAG_MAX = 200;
/** Motions are free-form short words for world bodies (e.g. "wave", "nod"). */
const MOTION_RE = /^[a-z][a-z_-]{0,23}$/;

const OPEN = "<|";
const CLOSE = "|>";
const ACT_HEAD_RE = /^<\|[ \t]*ACT\b/i;

/** "<|", "<| A", "<|AC", "<|ACT" (no boundary yet): could still open a tag. */
function couldBecomeActHead(fragment: string): boolean {
  return fragment.length < ACT_TAG_MAX && /^<\|[ \t]*(?:A(?:C(?:T)?)?)?$/i.test(fragment);
}

export type Act = {
  expression: ActExpression | null;
  /** Seconds, clamped to 0.5..ACT_MAX_DURATION. */
  duration: number;
  /** Optional gesture name for world bodies; lower-case word. */
  motion?: string;
  /** Visible characters before the tag, so speech/lip sync can align it. */
  at: number;
};

export function actTagsEnabled(): boolean {
  const raw = readRuntimeEnv("ANIMA_ACT_TAGS");
  return typeof raw === "string" && ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

export function normalizeExpression(value: unknown): ActExpression | null {
  const key = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!key) return null;
  if (EXPRESSION_SET.has(key)) return key as ActExpression;
  return EXPRESSION_ALIASES[key] ?? null;
}

/**
 * Parse one complete tag (`<|ACT …|>`). Returns null when it is not an ACT
 * tag at all; a tag with a bad body still parses (and is still removed), it
 * just carries no expression.
 */
export function parseActTag(tag: string, at = 0): Act | null {
  if (!ACT_HEAD_RE.test(tag) || !tag.endsWith(CLOSE)) return null;
  const body = tag.replace(ACT_HEAD_RE, "").slice(0, -CLOSE.length).trim();
  let data: Record<string, unknown> = {};
  if (body) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // `<|ACT happy|>`: a bare word is the expression.
      data = { expression: body };
    }
  }
  const raw = Number(data.duration);
  const duration = Number.isFinite(raw) && raw > 0
    ? Math.min(ACT_MAX_DURATION, Math.max(0.5, raw))
    : ACT_DEFAULT_DURATION;
  const motionRaw = String(data.motion ?? "").trim().toLowerCase();
  const act: Act = {
    expression: normalizeExpression(data.expression ?? data.emotion),
    duration,
    at,
  };
  if (MOTION_RE.test(motionRaw)) act.motion = motionRaw;
  return act;
}

export type ActSegment = { text: string } | { act: Act };

/**
 * Stream filter. `push` returns text and acts in order; text that could still
 * become a tag (a trailing `<`, `<|`, `<|AC…`) is held until it is decided.
 * Any `<|…|>` special-token-shaped run that opens with ACT is removed.
 */
export class ActTagFilter {
  private held = "";
  private shown = 0;
  private lastChar = "";
  /** Drop horizontal spaces at the start of the next text after a tag. */
  private trimNext = false;
  readonly acts: Act[] = [];

  push(delta: string): ActSegment[] {
    this.held += delta;
    return this.drain(false);
  }

  finish(): ActSegment[] {
    return this.drain(true);
  }

  private drain(final: boolean): ActSegment[] {
    const out: ActSegment[] = [];
    let text = "";
    let buf = this.held;
    const emitText = (value: string) => {
      if (this.trimNext && value) {
        value = value.replace(/^[ \t]+/, "");
        if (value) this.trimNext = false;
      }
      if (!value) return;
      this.lastChar = value.slice(-1);
      text += value;
      this.shown += value.length;
    };
    const flushText = () => {
      if (text) out.push({ text });
      text = "";
    };
    for (;;) {
      const open = buf.indexOf(OPEN);
      if (open < 0) {
        if (!final && buf.endsWith("<")) {
          emitText(buf.slice(0, -1));
          buf = "<";
        } else {
          emitText(buf);
          buf = "";
        }
        break;
      }
      emitText(buf.slice(0, open));
      buf = buf.slice(open);
      if (!ACT_HEAD_RE.test(buf)) {
        // Still too short to tell ("<|", "<|AC")? Wait for more text.
        if (!final && couldBecomeActHead(buf)) break;
        emitText(OPEN);
        buf = buf.slice(OPEN.length);
        continue;
      }
      const close = buf.indexOf(CLOSE, OPEN.length);
      const newline = buf.indexOf("\n");
      if (close >= 0 && close + CLOSE.length <= ACT_TAG_MAX && (newline < 0 || newline > close)) {
        const tag = buf.slice(0, close + CLOSE.length);
        const act = parseActTag(tag, this.shown);
        buf = buf.slice(close + CLOSE.length);
        if (act) {
          // "Hi <|ACT …|> there" -> "Hi there"; a tag at a line start
          // takes the spaces after it too.
          if (/^$|[ \t\n]$/.test(this.lastChar)) this.trimNext = true;
          flushText();
          this.acts.push(act);
          out.push({ act });
        } else {
          emitText(tag);
        }
        continue;
      }
      if (close < 0 && buf.length < ACT_TAG_MAX && !buf.includes("\n") && !final) break; // wait
      // Too long, spans a line, or never closed: plain text.
      emitText(OPEN);
      buf = buf.slice(OPEN.length);
    }
    this.held = buf;
    flushText();
    return out;
  }
}

/** The same filter over a whole reply. */
export function extractActTags(text: string): { visible: string; acts: Act[] } {
  const filter = new ActTagFilter();
  const segments = [...filter.push(String(text ?? "")), ...filter.finish()];
  let visible = "";
  for (const seg of segments) if ("text" in seg) visible += seg.text;
  return { visible, acts: filter.acts };
}

/** Remove ACT tags from stored text. */
export function stripActTags(text: string): string {
  const value = String(text ?? "");
  if (!value.includes(OPEN)) return value;
  return extractActTags(value).visible;
}

/** Prompt line, only when ANIMA_ACT_TAGS is on. Kept short for prefill. */
export const ACT_TAG_GUIDANCE = `EXPRESSION TAGS: When my feeling visibly shifts, I may put <|ACT {"expression":"happy","duration":3}|> right before that sentence (optional "motion":"nod"). Expressions: ${ACT_EXPRESSIONS.join(", ")}. At most two per reply; never mention them.`;

export function actTagGuidance(): string {
  return actTagsEnabled() ? ACT_TAG_GUIDANCE : "";
}

/**
 * Does the final reply still open with what was streamed? False means a
 * guard swapped the reply out after the person saw (and the face showed)
 * the first version.
 */
export function replyKeepsStreamedOpening(finalText: string, streamed: string): boolean {
  const squash = (v: string) => String(v ?? "").replace(/\s+/g, " ").trim();
  const head = squash(streamed).slice(0, 24);
  if (!head) return true;
  return squash(finalText).startsWith(head);
}

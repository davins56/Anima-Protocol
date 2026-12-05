/**
 * "Did they finish talking?" for hands-free voice input.
 *
 * After the person pauses, the browser asks whether the words so far are a
 * finished turn or a mid-thought pause ("so I was thinking that, um"). A cheap
 * word check answers the clear cases; only unclear ones go to a small, fast
 * Workers AI model with a hard timeout. Any failure falls back to the word
 * check, so the answer always comes quickly and the browser decides when to
 * send. Nothing here is stored.
 */
import { aiBinding, type WorkersAiBinding } from "./aiBinding";
import { readRuntimeEnv } from "./cloudflareEnv";
import { extractWorkersAiText } from "./workersAi";

export const TURN_END_DEFAULT_MODEL = "@cf/meta/llama-3.2-3b-instruct";
export const TURN_END_TIMEOUT_MS = 700;
/** Only the tail matters; it also bounds the model's input. */
export const TURN_END_MAX_CHARS = 400;

export type TurnEndSource = "words" | "model" | "fallback";
export type TurnEndVerdict = { finished: boolean; source: TurnEndSource };

/** Words that almost never end a spoken turn. */
const TRAILING_UNFINISHED = new Set([
  "and", "but", "or", "so", "because", "cause", "if", "when", "while", "then",
  "that", "which", "who", "where", "like", "um", "uh", "erm", "er", "hmm",
  "the", "a", "an", "my", "your", "our", "their", "his", "her", "to", "of",
  "for", "with", "about", "from", "in", "on", "at", "is", "was", "are",
  "i", "i'm", "we", "you", "it's", "maybe", "also", "just", "really", "very",
]);

/** Short replies that are a whole turn on their own. */
const COMPLETE_SHORT = /^(yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|hi|hello|hey|bye|goodbye|good night|night|please|sorry|wow|cool|nice|great|maybe|exactly|right|really\?|what\?|why\?|how\?)[.!?]*$/i;

function tail(text: string): string {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > TURN_END_MAX_CHARS ? value.slice(-TURN_END_MAX_CHARS) : value;
}

/**
 * The cheap check. `null` means "can't tell from the words alone".
 * Speech recognisers rarely add punctuation, so a missing full stop proves
 * nothing; a trailing "and" or "um" does.
 */
export function turnEndFromWords(text: string): boolean | null {
  const value = tail(text);
  if (!value) return false;
  if (/(\.\.\.|…|,|-|—)$/.test(value)) return false;
  if (COMPLETE_SHORT.test(value)) return true;
  if (/[?!]$/.test(value)) return true;
  const last = value.toLowerCase().replace(/[^a-z' ]/g, " ").trim().split(/\s+/).pop() || "";
  if (TRAILING_UNFINISHED.has(last)) return false;
  return null;
}

export function turnEndModel(): string | null {
  const raw = String(readRuntimeEnv("ANIMA_TURN_END_MODEL") ?? "").trim();
  if (["off", "false", "0", "no"].includes(raw.toLowerCase())) return null;
  if (raw && /^@(cf|hf)\//.test(raw)) return raw;
  return TURN_END_DEFAULT_MODEL;
}

const SYSTEM = `You judge spoken conversation. The text is what a person has said so far, transcribed live, often without punctuation. Answer YES if it is a complete thought they would now expect a reply to. Answer NO if they most likely paused mid-sentence and will keep talking. Answer with one word: YES or NO.`;

export type TurnEndCompleter = (text: string, timeoutMs: number) => Promise<string>;

export function workersAiTurnEndCompleter(
  binding: WorkersAiBinding | undefined = aiBinding,
  model: string | null = turnEndModel(),
): TurnEndCompleter | null {
  if (!model || typeof binding?.run !== "function") return null;
  return async (text, timeoutMs) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("turn-end timed out")), timeoutMs);
    });
    try {
      const out = await Promise.race([
        binding.run(model, {
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: text },
          ],
          max_tokens: 3,
          temperature: 0,
        }),
        timeout,
      ]);
      return extractWorkersAiText(out);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

/**
 * Words first; the model only for unclear cases. With no model, or when it
 * fails or answers something else, an unclear turn counts as finished (the
 * browser has already waited through a pause).
 */
export async function judgeTurnEnd(
  text: string,
  complete: TurnEndCompleter | null,
  timeoutMs = TURN_END_TIMEOUT_MS,
): Promise<TurnEndVerdict> {
  const value = tail(text);
  const fromWords = turnEndFromWords(value);
  if (fromWords !== null) return { finished: fromWords, source: "words" };
  if (!complete) return { finished: true, source: "fallback" };
  try {
    const answer = (await complete(value, timeoutMs)).trim().toUpperCase();
    if (/^NO[.!?]*$/.test(answer)) return { finished: false, source: "model" };
    if (/^YES[.!?]*$/.test(answer)) return { finished: true, source: "model" };
  } catch {
    // Timeout or Workers AI error: fall through.
  }
  return { finished: true, source: "fallback" };
}

/**
 * Settings → Background documents (novels, essays, journals) the user shares
 * so their companion can talk about them later.
 *
 * The browser extracts the text (PDF / DOCX / EPUB / TXT) and sends it to
 * `processUserContext`. The full text is split into passages and saved as one
 * `UserContextPassages` store row per document (entity id = the UserContext
 * id). Each chat turn ranks those passages against the user's message with
 * plain keyword overlap — no embeddings, no extra model call — and adds the
 * document summaries plus the best passages to the prompt.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, userEntities } from "@workspace/db";
import { pdfSearchTerms, pdfWordCount, pdfWords } from "./pdf/context";

export const USER_CONTEXT_ENTITY = "UserContext";
export const USER_CONTEXT_PASSAGES_ENTITY = "UserContextPassages";

/** About 120k words — a long novel. Anything past this is dropped. */
export const BACKGROUND_DOC_MAX_CHARS = 750_000;
/** Target size of one stored passage. */
export const BACKGROUND_PASSAGE_CHARS = 1_100;
/** Text sent to the analysis model, sampled from the start, middle and end. */
export const BACKGROUND_ANALYSIS_CHARS = 12_000;
/** Words of background context added to one chat turn. */
export const BACKGROUND_CONTEXT_WORD_BUDGET = 280;
const MAX_RECALLED_PASSAGES = 2;
const MAX_DOCS_IN_PROMPT = 6;

export function normaliseDocumentText(text: string): string {
  return String(text || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, BACKGROUND_DOC_MAX_CHARS);
}

export function documentWordCount(text: string): number {
  return pdfWordCount(text);
}

/**
 * Split on paragraph breaks, packing paragraphs into ~BACKGROUND_PASSAGE_CHARS
 * passages. A single very long paragraph is cut on a space.
 */
export function splitIntoPassages(
  text: string,
  target = BACKGROUND_PASSAGE_CHARS,
): string[] {
  const clean = normaliseDocumentText(text);
  if (!clean) return [];
  const paragraphs = clean.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (const para of paragraphs) {
    if (para.length > target) {
      flush();
      let rest = para;
      while (rest.length > target) {
        let cut = rest.lastIndexOf(" ", target);
        if (cut < target / 2) cut = target;
        out.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      current = rest;
      continue;
    }
    if (current && current.length + para.length + 1 > target) flush();
    current = current ? `${current}\n${para}` : para;
  }
  flush();
  return out;
}

/**
 * A novel's first 12k characters are usually front matter. Give the analysis
 * model the opening, the middle and the ending instead.
 */
export function sampleForAnalysis(
  text: string,
  max = BACKGROUND_ANALYSIS_CHARS,
): string {
  const clean = normaliseDocumentText(text);
  if (clean.length <= max) return clean;
  const part = Math.floor(max / 3);
  const midStart = Math.floor(clean.length / 2 - part / 2);
  return [
    clean.slice(0, part),
    "[…]",
    clean.slice(midStart, midStart + part),
    "[…]",
    clean.slice(clean.length - part),
  ].join("\n");
}

export type BackgroundDoc = {
  id: string;
  title: string;
  documentType: string;
  summary: string;
  themes: string[];
  characters: string[];
  wordCount: number;
};

export type BackgroundPassageHit = {
  title: string;
  content: string;
  score: number;
  index: number;
};

function passageScore(passage: string, terms: string[]): number {
  if (!terms.length) return 0;
  const lower = passage.toLowerCase();
  let score = 0;
  let distinct = 0;
  for (const term of terms) {
    const re = new RegExp(`\\b${term}`, "g");
    const hits = lower.match(re)?.length ?? 0;
    if (hits) {
      distinct += 1;
      score += Math.min(hits, 5);
    }
  }
  // Passages that mention several of the asked-about words beat one word repeated.
  return distinct ? score + distinct * distinct * 2 : 0;
}

/** Rank stored passages against the user's message. Pure; unit tested. */
export function rankBackgroundPassages(
  docs: { title: string; passages: string[]; extraTerms?: string[] }[],
  query: string,
  max = MAX_RECALLED_PASSAGES,
): BackgroundPassageHit[] {
  const terms = pdfSearchTerms(query, 10);
  if (!terms.length) return [];
  const hits: BackgroundPassageHit[] = [];
  for (const doc of docs) {
    // Naming the document ("what happens in Seraph Code?") should not by
    // itself make every passage match, so title words are not search terms.
    const titleWords = new Set(pdfSearchTerms(doc.title, 10));
    const docTerms = terms.filter((t) => !titleWords.has(t));
    if (!docTerms.length) continue;
    doc.passages.forEach((content, index) => {
      const score = passageScore(content, docTerms);
      if (score > 0) hits.push({ title: doc.title, content, score, index });
    });
  }
  hits.sort((a, b) => b.score - a.score || a.index - b.index);
  return hits.slice(0, max);
}

function takeWords(text: string, room: number): string {
  const words = pdfWords(text);
  if (room <= 0 || !words.length) return "";
  if (words.length <= room) return text.trim();
  return `${words.slice(0, room).join(" ")}…`;
}

/** Summaries first (always), then recalled passages, inside one word budget. */
export function packBackgroundContext(
  docs: BackgroundDoc[],
  hits: BackgroundPassageHit[],
  budget = BACKGROUND_CONTEXT_WORD_BUDGET,
): string {
  if (!docs.length) return "";
  const pieces: string[] = [];
  let used = 0;
  const add = (text: string) => {
    const taken = takeWords(text, budget - used);
    if (!taken) return false;
    pieces.push(taken);
    used += pdfWords(taken).length;
    return true;
  };
  add(
    "BACKGROUND DOCUMENTS the user wrote or shared with you (Settings → Background). " +
      "You have read them. Speak about them naturally when relevant; quote only the passages given here.",
  );
  for (const doc of docs.slice(0, MAX_DOCS_IN_PROMPT)) {
    const bits = [`"${doc.title}" (${doc.documentType}${doc.wordCount ? `, ${doc.wordCount} words` : ""})`];
    if (doc.summary) bits.push(doc.summary);
    if (doc.characters.length) bits.push(`Characters: ${doc.characters.slice(0, 6).join(", ")}.`);
    if (doc.themes.length) bits.push(`Themes: ${doc.themes.slice(0, 5).join(", ")}.`);
    // Keep each summary short so later documents and passages still fit.
    if (!add(takeWords(bits.join(" "), 60))) break;
  }
  for (const hit of hits) {
    if (used >= budget) break;
    if (!add(`Passage from "${hit.title}":\n${hit.content}`)) break;
  }
  return pieces.join("\n");
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strList(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim())
    : [];
}

function toDoc(id: string, data: Record<string, unknown>): BackgroundDoc {
  return {
    id,
    title: str(data.title) || "Untitled",
    documentType: str(data.document_type) || "document",
    summary: str(data.extracted_summary),
    themes: strList(data.key_themes),
    characters: strList(data.characters_mentioned),
    wordCount: Number(data.word_count) || 0,
  };
}

// Passages are big and rarely change: keep the last few users' sets in the
// isolate, keyed on the row's updatedAt so an edit is picked up at once.
type CachedPassages = { updatedAt: number; passages: string[] };
const passageCache = new Map<string, CachedPassages>();
const PASSAGE_CACHE_MAX = 64;

function cacheSet(key: string, value: CachedPassages) {
  passageCache.delete(key);
  passageCache.set(key, value);
  while (passageCache.size > PASSAGE_CACHE_MAX) {
    const oldest = passageCache.keys().next().value;
    if (oldest === undefined) break;
    passageCache.delete(oldest);
  }
}

async function loadPassages(
  userId: string,
  contextIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!contextIds.length) return out;
  const stamps = await db
    .select({ entityId: userEntities.entityId, updatedAt: userEntities.updatedAt })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, USER_CONTEXT_PASSAGES_ENTITY),
        inArray(userEntities.entityId, contextIds),
      ),
    );
  const stale: string[] = [];
  for (const row of stamps) {
    const key = `${userId}:${row.entityId}`;
    const at = row.updatedAt ? new Date(row.updatedAt).getTime() : 0;
    const hit = passageCache.get(key);
    if (hit && hit.updatedAt === at) out.set(row.entityId, hit.passages);
    else stale.push(row.entityId);
  }
  if (stale.length) {
    const rows = await db
      .select()
      .from(userEntities)
      .where(
        and(
          eq(userEntities.userId, userId),
          eq(userEntities.entityName, USER_CONTEXT_PASSAGES_ENTITY),
          inArray(userEntities.entityId, stale),
        ),
      );
    for (const row of rows) {
      const data = (row.data as Record<string, unknown>) ?? {};
      const passages = strList(data.passages);
      const at = row.updatedAt ? new Date(row.updatedAt).getTime() : 0;
      cacheSet(`${userId}:${row.entityId}`, { updatedAt: at, passages });
      out.set(row.entityId, passages);
    }
  }
  return out;
}

/**
 * Settings → "Let the Anima read my uploaded documents". Uploading a document
 * is itself consent, so an untouched profile keeps reading; only an explicit
 * `false` switches reading off.
 */
export function backgroundDocsAllowed(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return true;
  return (settings as { background_docs_enabled?: unknown }).background_docs_enabled !== false;
}

/** The background block for one chat turn. Empty when nothing is shared. */
export async function loadBackgroundContext(
  userId: string,
  query: string,
): Promise<string> {
  if (!userId) return "";
  const rows = await db
    .select({ entityId: userEntities.entityId, data: userEntities.data })
    .from(userEntities)
    .where(
      and(
        eq(userEntities.userId, userId),
        eq(userEntities.entityName, USER_CONTEXT_ENTITY),
      ),
    );
  const docs = rows
    .filter((r) => {
      const d = r.data as Record<string, unknown> | null;
      return d && d.is_active !== false;
    })
    .map((r) => toDoc(r.entityId, r.data as Record<string, unknown>));
  if (!docs.length) return "";
  const passagesById = await loadPassages(
    userId,
    docs.map((d) => d.id),
  );
  const hits = rankBackgroundPassages(
    docs.map((d) => ({ title: d.title, passages: passagesById.get(d.id) ?? [] })),
    query,
  );
  // A document with neither analysis nor text has nothing to say yet.
  const usable = docs.filter((d) => d.summary || (passagesById.get(d.id)?.length ?? 0) > 0);
  return packBackgroundContext(usable, hits);
}

/** Save (or replace) the full-text passages for one background document. */
export async function saveBackgroundPassages(
  userId: string,
  contextId: string,
  title: string,
  passages: string[],
): Promise<void> {
  const now = new Date();
  const data = {
    id: contextId,
    context_id: contextId,
    title,
    passages,
    passage_count: passages.length,
    updated_date: now.toISOString(),
  };
  await db
    .insert(userEntities)
    .values({
      userId,
      entityName: USER_CONTEXT_PASSAGES_ENTITY,
      entityId: contextId,
      data,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [userEntities.userId, userEntities.entityName, userEntities.entityId],
      set: { data, updatedAt: now },
    });
  passageCache.delete(`${userId}:${contextId}`);
}

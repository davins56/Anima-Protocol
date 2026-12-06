/**
 * Y/n transcript → Anima chat.
 *
 * Y/n (Emittance) has no public export or API, so the importer rebuilds a
 * chat from the conversation text the user brings over: copied messages,
 * a saved .txt/.md, or JSON (from a data request, or any tool that dumps
 * `{ name/role, text/content }` rows). Everything here is pure so the
 * screen, tests, and any future source adapter share one shape:
 *
 *   { title, cast: string[], messages: [{ speaker, content }] }
 *
 * `speaker` is the name as written in the transcript ("Narrator" for scene
 * text, the user's own persona name for their lines). buildImportedSession
 * then maps names to Anima characters and the user's role.
 */

const NARRATOR_NAMES = new Set(["narrator", "narration", "scene", "system", "story"]);
const USER_NAMES = new Set(["you", "user", "me", "y/n", "yn", "reader", "{{user}}"]);

const MAX_NAME = 40;

function clean(value) {
  return String(value ?? "")
    .replace(/ /g, " ")
    .replace(/[​-‍﻿]/g, "")
    .trim();
}

export function isNarratorName(name) {
  return NARRATOR_NAMES.has(clean(name).toLowerCase());
}

export function isDefaultUserName(name) {
  return USER_NAMES.has(clean(name).toLowerCase());
}

/**
 * "Name: text", "**Name**: text", "Name - text", "[Name] text", "Name said: …"
 * Returns { speaker, content } or null when the line is not a speaker line.
 */
const LINE_PATTERNS = [
  /^\s*\*\*([^*\n]{1,40})\*\*\s*[:\-–—]?\s*(.*)$/u, // **Name**: text
  /^\s*\[([^\]\n]{1,40})\]\s*[:\-–—]?\s*(.*)$/u, // [Name] text
  /^\s*([^\s:*][^:\n]{0,39}?)\s*:\s+(.*)$/u, // Name: text
  /^\s*([^\s:*][^:\n]{0,39}?)\s*:\s*$/u, // Name:   (text on next lines)
];

function looksLikeName(name) {
  const n = clean(name);
  if (!n || n.length > MAX_NAME) return false;
  if (/^(https?|www)\b/i.test(n)) return false;
  if (/[.!?,;"“”]/.test(n)) return false;
  // Names rarely have more than four words; sentences that happen to
  // contain a colon ("Note to self: …") usually do.
  if (n.split(/\s+/).length > 4) return false;
  if (/^\d+$/.test(n)) return false;
  return true;
}

export function parseSpeakerLine(line) {
  for (const pattern of LINE_PATTERNS) {
    const m = String(line).match(pattern);
    if (m && looksLikeName(m[1])) {
      return { speaker: clean(m[1]).replace(/^@/, ""), content: clean(m[2] ?? "") };
    }
  }
  return null;
}

function fromJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data?.messages)
      ? data.messages
      : Array.isArray(data?.chat)
        ? data.chat
        : Array.isArray(data?.conversation)
          ? data.conversation
          : null;
  if (!rows) return null;
  const title = clean(data?.title || data?.name || data?.story || "");
  const messages = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const content = clean(row.content ?? row.text ?? row.message ?? row.body ?? "");
    if (!content) continue;
    const role = clean(row.role ?? "").toLowerCase();
    let speaker = clean(
      row.character_name ?? row.characterName ?? row.name ?? row.speaker ?? row.sender ?? row.author ?? "",
    );
    if (!speaker) speaker = role === "user" ? "You" : role === "system" ? "Narrator" : "";
    if (!speaker) continue;
    messages.push({ speaker, content, ...(role === "user" ? { isUser: true } : {}) });
  }
  return messages.length ? { title, messages } : null;
}

function fromText(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const messages = [];
  let current = null;
  let titleLine = "";
  const flush = () => {
    if (current && clean(current.content)) {
      messages.push({ speaker: current.speaker, content: clean(current.content) });
    }
    current = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const hit = parseSpeakerLine(line);
    if (hit) {
      flush();
      current = { speaker: hit.speaker, content: hit.content };
      continue;
    }
    if (!clean(line)) {
      if (current) current.content += "\n";
      continue;
    }
    if (current) {
      current.content += (current.content && !current.content.endsWith("\n") ? "\n" : "") + line;
    } else if (!messages.length && !titleLine && /^#\s+/.test(line)) {
      titleLine = clean(line.replace(/^#+\s*/, ""));
    } else {
      // Text before any speaker line is scene-setting.
      current = { speaker: "Narrator", content: line };
    }
  }
  flush();
  // Collapse runs of blank lines inside a message.
  for (const m of messages) m.content = m.content.replace(/\n{3,}/g, "\n\n");
  return { title: titleLine, messages };
}

/**
 * Parse whatever the user pasted or uploaded.
 * @returns {{ title: string, cast: string[], messages: { speaker: string, content: string, isUser?: boolean }[], format: "json" | "text" }}
 */
export function parseYnTranscript(input) {
  const text = String(input ?? "").trim();
  if (!text) return { title: "", cast: [], messages: [], format: "text" };
  const json = /^[[{]/.test(text) ? fromJson(text) : null;
  const parsed = json || fromText(text);
  const counts = new Map();
  for (const m of parsed.messages) {
    if (isNarratorName(m.speaker)) continue;
    counts.set(m.speaker, (counts.get(m.speaker) || 0) + 1);
  }
  // Most active speakers first — helps the "which one is you?" choice.
  const cast = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return { title: parsed.title || "", cast, messages: parsed.messages, format: json ? "json" : "text" };
}

/** Best guess for which speaker is the user. */
export function guessUserSpeaker(parsed) {
  const fromJsonRole = parsed.messages.find((m) => m.isUser)?.speaker;
  if (fromJsonRole) return fromJsonRole;
  return parsed.cast.find((name) => isDefaultUserName(name)) || "";
}

function slug(value) {
  return (
    clean(value)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "character"
  );
}

/** Match a transcript name to an existing Anima character (case/diacritic-insensitive). */
export function matchCharacter(name, roster = []) {
  const want = slug(name);
  if (!want) return null;
  const exact = roster.find((c) => slug(c?.name) === want);
  if (exact) return exact;
  // "Toph" in the transcript vs "Toph Beifong" in Anima.
  const first = roster.filter((c) => slug(String(c?.name || "").split(/\s+/)[0]) === want);
  return first.length === 1 ? first[0] : null;
}

/**
 * Build the Character rows and ChatSession payload for an import.
 *
 * @param {object} args
 * @param {ReturnType<typeof parseYnTranscript>} args.parsed
 * @param {string} args.userSpeaker   transcript name that is the user ("" = none)
 * @param {Record<string, string | null>} args.mapping  transcript name → existing character id, or null to create
 * @param {object[]} args.roster      the user's existing characters
 * @param {string} [args.title]
 * @param {string} [args.universe]
 * @param {() => string} [args.makeId]
 * @param {() => string} [args.now]
 */
export function buildImportedSession({
  parsed,
  userSpeaker = "",
  mapping = {},
  roster = [],
  title = "",
  universe = "",
  makeId = () => Math.random().toString(36).slice(2, 10),
  now = () => new Date().toISOString(),
}) {
  const byId = new Map(roster.map((c) => [c.id, c]));
  const castNames = parsed.cast.filter((name) => name !== userSpeaker);
  const newCharacters = [];
  const characterFor = new Map();

  for (const name of castNames) {
    const existing = mapping[name] ? byId.get(mapping[name]) : null;
    if (existing) {
      characterFor.set(name, existing);
      continue;
    }
    const sample = parsed.messages
      .filter((m) => m.speaker === name)
      .slice(0, 3)
      .map((m) => m.content.slice(0, 160))
      .join(" / ");
    const created = {
      id: `yn_${slug(name)}_${makeId()}`,
      name,
      universe: clean(universe) || undefined,
      personality: `Imported from a Y/n story. Stay true to how ${name} speaks in the imported conversation.`,
      speaking_style: sample ? `Sample lines: ${sample}` : undefined,
      tags: ["imported", "yn"],
      _imported_from: "yn",
    };
    newCharacters.push(created);
    characterFor.set(name, created);
  }

  const stamp = now();
  const messages = parsed.messages.map((m) => {
    if (m.speaker === userSpeaker || (m.isUser && !userSpeaker)) {
      return { role: "user", content: m.content, timestamp: stamp, _imported: true };
    }
    if (isNarratorName(m.speaker)) {
      return { role: "assistant", character_name: "Narrator", content: m.content, timestamp: stamp, _imported: true };
    }
    const character = characterFor.get(m.speaker);
    return {
      role: "assistant",
      character_id: character?.id,
      character_name: character?.name || m.speaker,
      content: m.content,
      timestamp: stamp,
      _imported: true,
    };
  });

  const characters = castNames.map((name) => characterFor.get(name)).filter(Boolean);
  const sessionTitle = clean(title) || parsed.title || `Y/n · ${characters.map((c) => c.name).slice(0, 3).join(", ")}`;
  const last = messages[messages.length - 1];
  const session =
    characters.length <= 1
      ? {
          mode: "solo",
          character_id: characters[0]?.id,
          title: sessionTitle,
        }
      : {
          mode: "group",
          group_character_ids: characters.map((c) => c.id),
          selected_character_names: characters.map((c) => c.name),
          shared_memory: [],
          title: sessionTitle,
        };

  return {
    newCharacters,
    characters,
    session: {
      ...session,
      messages,
      last_message: String(last?.content || "").slice(0, 60),
      _imported_from: "yn",
    },
  };
}

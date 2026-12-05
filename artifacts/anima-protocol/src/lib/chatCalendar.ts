/**
 * Chat calendar: what was talked about on each day of a chat, and what is
 * planned. Days come from two sources, merged per local date:
 *   - the chat's own messages (exact timestamps; covers every past day),
 *   - `ChatCalendarEntry` rows the server writes every ~10 messages:
 *     `recap` (a summary of that stretch) and `upcoming` (a dated plan).
 */

export type CalendarEntry = {
  id: string;
  kind: "recap" | "upcoming";
  session_id?: string;
  character_id?: string;
  companion_name?: string;
  summary?: string;
  topics?: string[];
  occurred_at?: string;
  created_date?: string;
  date?: string | null;
  when_text?: string;
  title?: string;
  detail?: string;
};

export type ChatMessageLike = { role?: string; content?: string; created_date?: string; timestamp?: string; character_name?: string };

export type CalendarDay = {
  /** Local YYYY-MM-DD. */
  date: string;
  messageCount: number;
  /** A few of the user's own lines that day, for days without a recap. */
  snippets: string[];
  recaps: CalendarEntry[];
  upcoming: CalendarEntry[];
  sessions: Set<string>;
};

/** Local calendar date of an instant (the device's timezone). */
export function localYmd(input: string | number | Date): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function day(map: Map<string, CalendarDay>, date: string): CalendarDay {
  let d = map.get(date);
  if (!d) {
    d = { date, messageCount: 0, snippets: [], recaps: [], upcoming: [], sessions: new Set() };
    map.set(date, d);
  }
  return d;
}

const stripTags = (s: string) => s.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();

export function buildCalendarDays(args: {
  entries: CalendarEntry[];
  messagesBySession?: Record<string, ChatMessageLike[]>;
}): Map<string, CalendarDay> {
  const days = new Map<string, CalendarDay>();
  for (const [sessionId, messages] of Object.entries(args.messagesBySession ?? {})) {
    for (const m of messages) {
      if (m.role !== "user" && m.role !== "assistant") continue;
      if (m.character_name === "__typing__") continue;
      const date = localYmd(m.created_date || m.timestamp || "");
      if (!date) continue;
      const d = day(days, date);
      d.messageCount++;
      d.sessions.add(sessionId);
      if (m.role === "user" && d.snippets.length < 3) {
        const line = stripTags(String(m.content || ""));
        if (line.split(" ").length >= 3) d.snippets.push(line.length > 120 ? `${line.slice(0, 119)}…` : line);
      }
    }
  }
  for (const e of args.entries) {
    if (e.kind === "recap") {
      if (!String(e.summary || "").trim()) continue;
      const date = localYmd(e.occurred_at || e.created_date || "");
      if (!date) continue;
      const d = day(days, date);
      d.recaps.push(e);
      if (e.session_id) d.sessions.add(e.session_id);
    } else if (e.kind === "upcoming") {
      // Undated plans sit on the day they were made.
      const date = e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : localYmd(e.occurred_at || e.created_date || "");
      if (!date) continue;
      const d = day(days, date);
      d.upcoming.push(e);
      if (e.session_id) d.sessions.add(e.session_id);
    }
  }
  return days;
}

/** 6×7 grid of local dates covering `month` (0-based), weeks starting Sunday. */
export function monthGrid(year: number, month: number): { date: string; inMonth: boolean }[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    return { date: localYmd(d), inMonth: d.getMonth() === month };
  });
}

/** Plans from today on, soonest first. */
export function upcomingFrom(entries: CalendarEntry[], today: string): CalendarEntry[] {
  return entries
    .filter((e) => e.kind === "upcoming" && (e.date ? e.date >= today : true))
    .sort((a, b) => String(a.date || "9999").localeCompare(String(b.date || "9999")));
}

/**
 * Calendar attached to the chats: each day shows what was talked about
 * (the server's recaps, or the user's own lines when no recap exists yet)
 * and the plans the conversation set for later days.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, MessageCircle } from "lucide-react";
import { animaClient } from "@/api/animaClient";
import { buildCalendarDays, localYmd, monthGrid, upcomingFrom } from "@/lib/chatCalendar";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Chats hydrated with messages in the all-chats view. */
const ALL_CHATS_HYDRATE = 12;

const sessionLabel = (s) => s?.title || s?.character_name || "Untitled chat";

export default function IntegratedWorldCalendar() {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const today = localYmd(new Date());
  const [sessions, setSessions] = useState([]);
  const [entries, setEntries] = useState([]);
  const [messagesBySession, setMessagesBySession] = useState({});
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [selectedDay, setSelectedDay] = useState(today);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    (async () => {
      const [list, rows] = await Promise.all([
        animaClient.entities.ChatSession.list("-updated_date", 100, { withMessages: false }).catch(() => []),
        animaClient.entities.ChatCalendarEntry.list("-created_date", 1000).catch(() => []),
      ]);
      let bySession = {};
      if (sessionId) {
        const s = await animaClient.entities.ChatSession.get(sessionId).catch(() => null);
        if (s) bySession = { [sessionId]: Array.isArray(s.messages) ? s.messages : [] };
      } else {
        const recent = await animaClient.entities.ChatSession.list("-updated_date", ALL_CHATS_HYDRATE).catch(() => []);
        for (const s of recent || []) bySession[s.id] = Array.isArray(s.messages) ? s.messages : [];
      }
      if (!alive) return;
      setSessions(Array.isArray(list) ? list : []);
      setEntries(Array.isArray(rows) ? rows : []);
      setMessagesBySession(bySession);
      setLoading(false);
    })().catch(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [sessionId]);

  const chatEntries = useMemo(
    () => (sessionId ? entries.filter((e) => e.session_id === sessionId) : entries),
    [entries, sessionId],
  );
  const days = useMemo(() => buildCalendarDays({ entries: chatEntries, messagesBySession }), [chatEntries, messagesBySession]);
  const upcoming = useMemo(() => upcomingFrom(chatEntries, today).slice(0, 8), [chatEntries, today]);
  const grid = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor]);
  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const selected = days.get(selectedDay);
  const monthName = new Date(cursor.year, cursor.month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  const shiftMonth = (delta) =>
    setCursor(({ year, month }) => {
      const d = new Date(year, month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  const pickChat = (id) => navigate(id ? `/integrated-calendar/${id}` : "/integrated-calendar");
  const jumpTo = (date) => {
    const [y, m] = date.split("-").map(Number);
    setCursor({ year: y, month: m - 1 });
    setSelectedDay(date);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-background p-3 sm:p-6 pb-24 sm:pb-6">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-mono text-xl sm:text-2xl text-primary tracking-wider glow-text uppercase flex items-center gap-2">
              <CalendarDays className="w-5 h-5" /> // Calendar
            </h1>
            <p className="font-mono text-[10px] text-primary/40 tracking-widest uppercase mt-1">
              What was talked about, and what is coming up
            </p>
          </div>
          <select
            value={sessionId}
            onChange={(e) => pickChat(e.target.value)}
            aria-label="Chat"
            className="w-full sm:w-72 bg-black/60 border border-primary/20 text-primary/80 font-mono text-xs px-3 py-2 min-h-[40px] focus:outline-none focus:border-primary/50"
          >
            <option value="">All chats</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {sessionLabel(s)}
              </option>
            ))}
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="w-6 h-6 text-primary/60 animate-spin" />
          </div>
        ) : (
          <div className="grid lg:grid-cols-[1fr_320px] gap-4">
            <div className="border border-primary/20 bg-black/40 p-3">
              <div className="flex items-center justify-between mb-3">
                <button type="button" aria-label="Previous month" onClick={() => shiftMonth(-1)} className="p-2 min-w-[40px] min-h-[40px] text-primary/70 hover:text-primary">
                  <ChevronLeft className="w-4 h-4 mx-auto" />
                </button>
                <p className="font-mono text-sm text-primary tracking-widest uppercase">{monthName}</p>
                <button type="button" aria-label="Next month" onClick={() => shiftMonth(1)} className="p-2 min-w-[40px] min-h-[40px] text-primary/70 hover:text-primary">
                  <ChevronRight className="w-4 h-4 mx-auto" />
                </button>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAYS.map((w) => (
                  <p key={w} className="font-mono text-[9px] text-primary/40 text-center uppercase tracking-widest pb-1">
                    {w}
                  </p>
                ))}
                {grid.map(({ date, inMonth }) => {
                  const d = days.get(date);
                  const talked = d && (d.messageCount > 0 || d.recaps.length > 0);
                  const planned = d && d.upcoming.length > 0;
                  const isSel = date === selectedDay;
                  return (
                    <button
                      key={date}
                      type="button"
                      onClick={() => setSelectedDay(date)}
                      aria-label={date}
                      aria-pressed={isSel}
                      aria-current={date === today ? "date" : undefined}
                      className={`relative aspect-square sm:aspect-[4/3] border font-mono text-[11px] flex flex-col items-center justify-center gap-1 transition-colors ${
                        isSel ? "border-primary bg-primary/15 text-primary" : "border-primary/10 hover:border-primary/40"
                      } ${inMonth ? "text-primary/80" : "text-primary/25"}`}
                    >
                      <span className={date === today ? "font-bold text-cyan-200 underline underline-offset-4 decoration-2" : ""}>
                        {Number(date.slice(8))}
                      </span>
                      <span className="flex gap-1 h-1.5">
                        {talked && <span className="w-1.5 h-1.5 rounded-full bg-primary" />}
                        {planned && <span className="w-1.5 h-1.5 rotate-45 bg-amber-300" />}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center justify-center gap-4 mt-3 text-[9px] font-mono text-primary/50 uppercase tracking-wider">
                <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-primary" /> Talked</span>
                <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rotate-45 bg-amber-300" /> Planned</span>
              </div>
            </div>

            <div className="space-y-4">
              <DayPanel date={selectedDay} day={selected} sessionsById={sessionsById} showChat={!sessionId} />
              <div className="border border-amber-300/20 bg-amber-300/5 p-3 space-y-2">
                <p className="font-mono text-[10px] text-amber-200/80 tracking-widest uppercase">Coming up</p>
                {upcoming.length === 0 ? (
                  <p className="font-mono text-[10px] text-primary/40 leading-relaxed">
                    Plans your companions mention (“see you Friday”, “the festival next week”) appear here.
                  </p>
                ) : (
                  upcoming.map((u) => (
                    <button key={u.id} type="button" onClick={() => u.date && jumpTo(u.date)} className="block w-full text-left border-l-2 border-amber-300/40 pl-2 py-1">
                      <p className="font-mono text-[11px] text-primary">{u.title}</p>
                      <p className="font-mono text-[9px] text-amber-200/70 uppercase tracking-wider">
                        {u.date || u.when_text || "Someday"}
                        {u.companion_name ? ` · ${u.companion_name}` : ""}
                      </p>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DayPanel({ date, day, sessionsById, showChat }) {
  const label = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const empty = !day || (!day.messageCount && !day.recaps.length && !day.upcoming.length);
  return (
    <div className="border border-primary/20 bg-black/40 p-3 space-y-3">
      <div>
        <p className="font-mono text-sm text-primary tracking-wider">{label}</p>
        {day?.messageCount ? <p className="font-mono text-[9px] text-primary/40 uppercase tracking-widest">{day.messageCount} messages</p> : null}
      </div>
      {empty && <p className="font-mono text-[10px] text-primary/40">Nothing on this day.</p>}

      {day?.recaps.length ? (
        <Section title="Talked about">
          {day.recaps.map((r) => (
            <div key={r.id} className="border-l-2 border-primary/30 pl-2 space-y-1">
              <p className="font-mono text-[11px] text-primary/80 leading-relaxed">{r.summary}</p>
              {r.topics?.length ? <p className="font-mono text-[9px] text-primary/40">{r.topics.join(" · ")}</p> : null}
              {showChat && <ChatLink id={r.session_id} name={r.companion_name} sessionsById={sessionsById} />}
            </div>
          ))}
        </Section>
      ) : day?.snippets.length ? (
        <Section title="You said">
          {day.snippets.map((s, i) => (
            <p key={i} className="font-mono text-[11px] text-primary/70 border-l-2 border-primary/20 pl-2 leading-relaxed">“{s}”</p>
          ))}
        </Section>
      ) : null}

      {day?.upcoming.length ? (
        <Section title="Planned">
          {day.upcoming.map((u) => (
            <div key={u.id} className="border-l-2 border-amber-300/40 pl-2">
              <p className="font-mono text-[11px] text-primary">{u.title}</p>
              {u.detail && <p className="font-mono text-[10px] text-primary/60 leading-relaxed">{u.detail}</p>}
              {showChat && <ChatLink id={u.session_id} name={u.companion_name} sessionsById={sessionsById} />}
            </div>
          ))}
        </Section>
      ) : null}

      {showChat && day?.sessions.size ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {[...day.sessions].map((id) => (
            <ChatLink key={id} id={id} sessionsById={sessionsById} chip />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Section({ title, children }) {
  return (
    <div className="space-y-2">
      <p className="font-mono text-[9px] text-primary/50 tracking-widest uppercase">{title}</p>
      {children}
    </div>
  );
}

function ChatLink({ id, name, sessionsById, chip = false }) {
  if (!id) return null;
  const label = name || sessionLabel(sessionsById.get(id));
  return (
    <Link
      to={`/chat/${id}`}
      className={
        chip
          ? "inline-flex items-center gap-1 border border-primary/30 px-2 py-1 min-h-[32px] font-mono text-[9px] text-primary/80 uppercase tracking-wider"
          : "inline-flex items-center gap-1 font-mono text-[9px] text-cyan-300/80 uppercase tracking-wider"
      }
    >
      <MessageCircle className="w-3 h-3" /> {label}
    </Link>
  );
}

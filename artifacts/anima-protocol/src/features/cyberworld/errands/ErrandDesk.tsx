/**
 * Errand Desk panel (Cyberworld, at the desk terminal). Two halves:
 *  - "New errand": pick a companion and an errand, and the desk writes the
 *    command into that companion's chat box. The person sends it there; the
 *    desk never starts a tool (docs/tools-guardrails.md).
 *  - "Log": the companion's tool_action_log, newest first, with No / Stop, and
 *    Confirm behind a second review step for anything that changes the world.
 *    Below it, the companion's past web searches (read-only; searches run in
 *    chat and live in search_audit, not the tool log).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import ToolActionCard from "@/components/chat/ToolActionCard";
import { animaClient } from "@/api/animaClient";
import { toolsUiEnabled, TERMINAL_EVENTS, type ToolAction } from "@/lib/tools/toolFrames";
import type { WorldAnima } from "../layout";
import {
  buildErrandCommand,
  confirmReview,
  ERRAND_KIND_BY_ID,
  ERRAND_KINDS,
  errandChatPath,
  sortErrandLog,
  type ErrandFields,
  type ErrandKind,
} from "./errands";
import { useErrandLog } from "./useErrandLog";
import { usePastSearches } from "./usePastSearches";
import { browserRecipeStorage, loadRecipes, removeRecipe, saveRecipe, type ErrandRecipe } from "./recipes";
import type { PastSearch } from "@/lib/search/searchHistory";

type Tab = "new" | "log";

type SessionStore = {
  filter?: (q: Record<string, unknown>, sort?: string, limit?: number) => Promise<Array<{ id?: string; mode?: string; character_id?: string }>>;
  create?: (row: Record<string, unknown>) => Promise<{ id?: string } | null>;
};

/**
 * This companion's latest one-to-one chat, or a new one, so the command
 * always lands in a chat with the Anima the person picked. Null if neither
 * works; the desk then stays put instead of opening some other chat.
 */
export async function errandSessionId(anima: { id: string; name: string }): Promise<string | null> {
  const store = (animaClient.entities as unknown as Record<string, SessionStore>).ChatSession;
  try {
    const rows = (await store?.filter?.({ character_id: anima.id }, "-updated_date", 5)) ?? [];
    const solo = rows.find((r) => r?.id && r.character_id === anima.id && r.mode !== "group");
    if (solo?.id) return solo.id;
  } catch {
    // Fall through to creating one.
  }
  try {
    const made = await store?.create?.({ mode: "solo", character_id: anima.id, title: `Errands · ${anima.name}`, messages: [] });
    return made?.id ?? null;
  } catch {
    return null;
  }
}

function ConfirmReviewBox({
  action,
  killed,
  disabled,
  onConfirm,
  onCancel,
}: {
  action: ToolAction;
  killed: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [ticked, setTicked] = useState(false);
  // Re-check expiry every second while open, so the button locks on time.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const review = confirmReview(action, now);
  if (!review) return null;
  const purchase = review.kind === "purchase";
  const locked = !ticked || !!review.blocked || killed || disabled || !!action.pending;
  return (
    <div
      role="alertdialog"
      aria-label={review.title}
      data-testid="errand-confirm-review"
      className={`mt-2 border p-2 ${purchase ? "border-red-400/60 bg-red-950/30" : "border-amber-300/50 bg-amber-300/5"}`}
    >
      <p className={`text-[10px] uppercase tracking-widest ${purchase ? "text-red-200" : "text-amber-200"}`}>{review.title}</p>
      <ul className="mt-1 space-y-0.5 text-[11px] text-slate-100/90">
        {review.lines.map((l) => (
          <li key={l} className="whitespace-pre-wrap break-words">
            {l}
          </li>
        ))}
      </ul>
      {review.blocked ? (
        <p className="mt-1 text-[11px] text-red-300" data-testid="errand-confirm-blocked">
          {review.blocked}
        </p>
      ) : (
        <label className="mt-2 flex items-start gap-2 text-[11px] text-slate-100">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} data-testid="errand-confirm-tick" />
          <span>{review.approveLabel}</span>
        </label>
      )}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={locked}
          data-testid="errand-confirm-go"
          className="min-h-[36px] border border-emerald-400/50 px-3 text-[10px] uppercase tracking-widest text-emerald-200 disabled:opacity-40"
        >
          {action.pending === "confirm" ? "Confirming…" : purchase ? "Pay and run" : "Run it"}
        </button>
        <button type="button" onClick={onCancel} className="min-h-[36px] border border-slate-400/30 px-3 text-[10px] uppercase tracking-widest text-slate-300">
          Back
        </button>
      </div>
    </div>
  );
}

const SEARCH_STATUS: Record<string, string> = {
  ok: "",
  empty: "no safe results",
  rate_limited: "daily limit reached",
  query_blocked: "blocked",
  disabled: "search off",
  not_configured: "not set up",
};

function when(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function PastSearches({
  name,
  status,
  note,
  searches,
}: {
  name: string;
  status: "idle" | "loading" | "ready" | "error";
  note: string | null;
  searches: PastSearch[];
}) {
  return (
    <section className="mt-3 border-t border-pink-300/20 pt-2" aria-label="Past searches" data-testid="errand-past-searches">
      <h3 className="mb-1 text-[10px] uppercase tracking-widest text-slate-400">Past searches</h3>
      <div role="status" aria-live="polite">
        {status === "loading" && <p className="text-slate-400">Loading…</p>}
        {status === "error" && <p className="text-red-300">{note}</p>}
        {status === "ready" && searches.length === 0 && <p className="text-slate-400">{name} hasn't searched the web yet.</p>}
      </div>
      <ul className="space-y-2">
        {searches.map((s) => {
          const label = s.status in SEARCH_STATUS ? SEARCH_STATUS[s.status] : "didn't go through";
          return (
            <li key={s.id} className="border border-pink-300/20 p-1.5">
              <div className="flex items-baseline gap-2">
                <span className="break-words text-slate-100">“{s.query}”</span>
                <span className="ml-auto shrink-0 text-[10px] text-slate-300">{when(s.created_at)}</span>
              </div>
              <div className="text-[10px] text-slate-400">
                {label || `${s.result_count} result${s.result_count === 1 ? "" : "s"}`}
              </div>
              {s.results.length > 0 && (
                <ul className="mt-1 space-y-0.5">
                  {s.results.map((r, i) => (
                    <li key={`${i}:${r.url}`} className="truncate">
                      <a href={r.url} target="_blank" rel="noopener noreferrer nofollow" className="text-pink-200 underline">
                        {r.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ErrandDesk({
  open,
  animas,
  companionId,
  onClose,
}: {
  open: boolean;
  animas: readonly WorldAnima[];
  /** The companion walking with the player, picked first when set. */
  companionId: string | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const enabled = toolsUiEnabled();
  const real = useMemo(() => animas.filter((a) => !a.mock), [animas]);
  const [who, setWho] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("new");
  const [kind, setKind] = useState<ErrandKind>("read");
  const [fields, setFields] = useState<ErrandFields>({});
  const [handing, setHanding] = useState(false);
  const [handError, setHandError] = useState<string | null>(null);
  // The Anima currently picked; a hand-off that finishes after the pick changed is dropped.
  const whoRef = useRef(who);
  whoRef.current = who;
  useEffect(() => setHandError(null), [who]);
  const [reviewing, setReviewing] = useState<string | null>(null);
  // Saved errands for the picked Anima, on this device only. "Use" fills the form; nothing runs from here.
  // Tagged with their owner, so the render right after switching Anima never shows the previous one's recipes.
  const [saved, setSaved] = useState<{ who: string | null; list: ErrandRecipe[] }>({ who: null, list: [] });
  const recipes = saved.who === who ? saved.list : [];
  const setRecipes = (list: ErrandRecipe[]) => setSaved({ who, list });
  const [recipeNote, setRecipeNote] = useState<string | null>(null);
  useEffect(() => {
    setSaved({ who, list: loadRecipes(browserRecipeStorage(), who) });
    setRecipeNote(null);
  }, [who]);

  useEffect(() => {
    if (who && real.some((a) => a.id === who)) return;
    const first = real.find((a) => a.id === companionId) ?? real[0];
    setWho(first?.id ?? null);
  }, [real, companionId, who]);

  const log = useErrandLog(who, open && enabled);
  const past = usePastSearches(who, open && tab === "log");
  const anima = real.find((a) => a.id === who) ?? null;
  const built = buildErrandCommand(kind, fields);
  const info = ERRAND_KIND_BY_ID[kind];
  const list = useMemo(() => sortErrandLog(Object.values(log.actions), log.order), [log.actions, log.order]);
  const waiting = list.filter((a) => a.event === "confirmation_required").length;
  const running = list.filter((a) => !TERMINAL_EVENTS.has(a.event)).length;

  if (!open) return null;

  const set = (k: keyof ErrandFields) => (e: { target: { value: string } }) => setFields((f) => ({ ...f, [k]: e.target.value }));
  const hand = async () => {
    if (!built.ok || !anima || handing) return;
    setHanding(true);
    setHandError(null);
    const sid = await errandSessionId(anima);
    setHanding(false);
    if (whoRef.current !== anima.id) return;
    if (!sid) {
      setHandError(`Couldn't open a chat with ${anima.name}. Try again in a moment.`);
      return;
    }
    navigate(errandChatPath(built.command, anima.id, sid));
  };

  const keepRecipe = () => {
    if (!built.ok) return;
    const res = saveRecipe(browserRecipeStorage(), who, kind, fields);
    setRecipes(res.recipes);
    setRecipeNote("reason" in res ? res.reason : "Saved. It's under Recipes at the top of this tab.");
  };
  const applyRecipe = (r: ErrandRecipe) => {
    setKind(r.kind);
    setFields({ ...r.fields });
    setRecipeNote(`Filled in "${r.label}". Check it, then hand it to chat.`);
  };
  const dropRecipe = (r: ErrandRecipe) => {
    const storage = browserRecipeStorage();
    // Storage gone since load: keep the list as shown rather than blanking it.
    const next = storage ? removeRecipe(storage, who, r.id) : recipes;
    setRecipes(next);
    setRecipeNote(!storage || next.some((x) => x.id === r.id) ? "Couldn't remove it: this device's storage is full or blocked." : null);
  };

  const input = "w-full border border-pink-300/30 bg-black/60 px-2 py-1 text-[12px] text-slate-100 placeholder:text-slate-500";
  const btn = "border px-2 py-1 text-[10px] uppercase tracking-widest disabled:opacity-40";

  return (
    <div
      className="absolute inset-x-2 bottom-[108px] z-30 sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-20 sm:w-[28rem] sm:-translate-x-1/2"
      role="dialog"
      aria-label="Errand desk"
      data-testid="errand-desk"
      // The page's Escape handler skips typing targets, so close from inside too.
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div data-net-hud-panel className="flex max-h-[60vh] flex-col border border-pink-300/60 bg-black/90 font-mono text-pink-50 sm:max-h-[72vh]">
        <div className="flex items-center gap-1 border-b border-pink-300/30 p-2 text-[10px] uppercase tracking-widest">
          <button type="button" onClick={() => setTab("new")} className={`px-2 py-1 ${tab === "new" ? "bg-pink-400/15 text-pink-200" : "text-muted-foreground"}`}>
            New errand
          </button>
          <button type="button" onClick={() => setTab("log")} className={`px-2 py-1 ${tab === "log" ? "bg-pink-400/15 text-pink-200" : "text-muted-foreground"}`}>
            Log{waiting ? ` · ${waiting} waiting` : ""}
          </button>
          <button type="button" onClick={onClose} className="ml-auto px-2 py-1 text-muted-foreground" aria-label="Close errand desk">
            ✕
          </button>
        </div>

        <div className="overflow-y-auto p-2 text-[11px]">
          {!enabled && (
            <p className="mb-2 border border-slate-500/40 p-2 text-slate-300" data-testid="errand-desk-off">
              Errands aren't switched on in this build yet. You can still write one; it goes to chat, where nothing runs until tools are on.
            </p>
          )}
          {real.length === 0 ? (
            <p className="text-slate-300">Create an Anima first. Errands are run by your own companions.</p>
          ) : (
            <label className="mb-2 flex items-center gap-2">
              <span className="text-slate-400">Anima</span>
              <select value={who ?? ""} onChange={(e) => setWho(e.target.value)} className={input} aria-label="Choose Anima">
                {real.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {tab === "new" && anima && (
            <div className="space-y-2">
              {recipes.length > 0 && (
                <section aria-label="Recipes" data-testid="errand-recipes" className="border-b border-pink-300/20 pb-2">
                  <h3 className="mb-1 text-[10px] uppercase tracking-widest text-slate-400">Recipes</h3>
                  <ul className="space-y-1">
                    {recipes.map((r) => (
                      <li key={r.id} className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => applyRecipe(r)}
                          title={r.command}
                          className={`${btn} min-h-[32px] flex-1 truncate border-pink-300/30 text-left normal-case tracking-normal text-pink-100`}
                          data-testid="errand-recipe-use"
                        >
                          {r.label}
                        </button>
                        <button
                          type="button"
                          onClick={() => dropRecipe(r)}
                          aria-label={`Remove recipe ${r.label}`}
                          className={`${btn} min-h-[32px] border-slate-400/30 text-slate-400`}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Errand">
                {ERRAND_KINDS.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    role="radio"
                    aria-checked={kind === k.id}
                    onClick={() => setKind(k.id)}
                    className={`${btn} ${kind === k.id ? "border-pink-300 text-pink-100" : "border-pink-300/30 text-slate-300"}`}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
              <p className="text-slate-300">{info.hint}</p>
              {info.guess && <p className="text-[10px] text-amber-300/80">Preview: the site errand command isn't served yet, so this may not run.</p>}
              {(kind === "read" || kind === "browse") && <input className={input} placeholder="https://example.com/page" value={fields.url ?? ""} onChange={set("url")} aria-label="Web address" />}
              {kind === "search" && <input className={input} placeholder="What should your Anima look up?" value={fields.query ?? ""} onChange={set("query")} aria-label="Search" />}
              {kind === "webhook" && <input className={input} placeholder="Saved webhook name" value={fields.name ?? ""} onChange={set("name")} aria-label="Webhook name" />}
              {(kind === "webhook" || kind === "browse") && (
                <textarea
                  className={`${input} min-h-[56px]`}
                  placeholder={kind === "browse" ? "What to do there, e.g. book a table for 2 on Friday at 7" : "Optional note to send"}
                  value={fields.note ?? ""}
                  onChange={set("note")}
                  aria-label="Instructions"
                />
              )}
              {info.changes && (
                <p className="text-[10px] text-amber-200/90">
                  This changes something outside Anima. {anima.name} stops and asks you before anything is sent, submitted or paid.
                </p>
              )}
              {built.ok ? (
                <p className="break-all border border-pink-300/20 bg-pink-400/5 px-2 py-1 text-pink-100" data-testid="errand-command">
                  {built.command}
                </p>
              ) : (
                <p className="text-slate-400">{"reason" in built ? built.reason : ""}</p>
              )}
              <button
                type="button"
                onClick={hand}
                disabled={!built.ok || handing}
                className={`${btn} min-h-[40px] w-full border-pink-300/70 text-pink-100`}
                data-testid="errand-hand"
              >
                {handing ? "Opening chat…" : `Hand to ${anima.name} in chat`}
              </button>
              <button
                type="button"
                onClick={keepRecipe}
                disabled={!built.ok}
                className={`${btn} w-full border-pink-300/30 text-slate-300`}
                data-testid="errand-save-recipe"
              >
                Save as recipe
              </button>
              {recipeNote && (
                <p role="status" className="text-[10px] text-slate-300" data-testid="errand-recipe-note">
                  {recipeNote}
                </p>
              )}
              {handError && <p className="text-red-300">{handError}</p>}
              <p className="text-[10px] text-slate-500">The errand waits in the chat box. It only starts when you press send there.</p>
              {kind === "search" && (
                <p className="text-[10px] text-slate-500">Search results appear in the chat. Past searches and their sources are listed under Log.</p>
              )}
            </div>
          )}

          {tab === "log" && anima && (
            <div>
              <div className="mb-1 flex items-center gap-2">
                <span className="text-slate-400">{log.status === "loading" ? "Loading…" : `${list.length} recent`}</span>
                <button
                  type="button"
                  onClick={() => {
                    void log.refresh();
                    void past.refresh();
                  }}
                  className={`${btn} ml-auto border-pink-300/30 text-slate-300`}
                >
                  Refresh
                </button>
                {running > 1 && !log.server.disabled && (
                  <button type="button" onClick={() => void log.stopAll()} className={`${btn} border-red-400/50 text-red-200`} data-testid="errand-stop-all">
                    Stop all ({running})
                  </button>
                )}
              </div>
              {(log.server.disabled || log.server.killed) && (
                <p role="status" className="mb-1 border border-red-400/30 bg-red-950/30 px-2 py-1 text-red-200">
                  {log.server.disabled ? "Tools are off on this server. Nothing will run." : "Tools are switched off (kill switch). Nothing new will run; Stop still works."}
                </p>
              )}
              {log.status === "error" && !log.server.disabled && !log.server.killed && <p className="text-red-300">{log.note}</p>}
              {log.status === "ready" && list.length === 0 && <p className="text-slate-400">No errands yet for {anima.name}.</p>}
              {list.map((a) => (
                <div key={a.action_id} className="[&_[data-testid=tool-action-card]]:ml-0 [&_[data-testid=tool-action-card]]:max-w-full">
                  <ToolActionCard
                    action={a}
                    // Confirm opens the desk's own review step first; it never confirms directly.
                    onConfirm={(id) => setReviewing(id)}
                    onDeny={(id) => {
                      setReviewing(null);
                      void log.decide(id, "deny");
                    }}
                    onStop={(id) => void log.stop(id)}
                    onPreview={a.tool === "browser" ? log.preview : undefined}
                    killed={log.server.killed}
                    disabled={log.server.disabled}
                  />
                  {reviewing === a.action_id && (
                    <ConfirmReviewBox
                      action={a}
                      killed={log.server.killed}
                      disabled={log.server.disabled}
                      onCancel={() => setReviewing(null)}
                      onConfirm={() => {
                        setReviewing(null);
                        void log.decide(a.action_id, "confirm");
                      }}
                    />
                  )}
                </div>
              ))}
              <PastSearches name={anima.name} status={past.status} note={past.note} searches={past.searches} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

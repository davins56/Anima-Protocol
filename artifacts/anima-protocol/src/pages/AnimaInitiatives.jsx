import { useCallback, useEffect, useState } from "react";
import { Activity, Pause, Play, Plus, RefreshCw, Search, ShieldCheck, Trash2, Target, Telescope } from "lucide-react";
import { listPersonalAnimas } from "@/lib/listPersonalAnimas";

const API = "/api/initiatives";
const inputClass = "w-full border border-white/10 bg-[#070d18] px-3 py-2.5 text-sm text-cyan-50 outline-none focus:border-cyan-300/40";
const buttonClass = "inline-flex items-center justify-center gap-2 border border-cyan-300/25 px-3 py-2 font-mono text-[9px] uppercase tracking-wider text-cyan-100 disabled:opacity-40";

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "The initiative service could not complete that request.");
  return payload;
}

export default function AnimaInitiatives() {
  const [animas, setAnimas] = useState([]);
  const [characterId, setCharacterId] = useState("");
  const [data, setData] = useState({ initiatives: [], watches: [], activity: [] });
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [query, setQuery] = useState("");
  const [cadence, setCadence] = useState("24");
  const [initiativeId, setInitiativeId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (id) => {
    if (!id) return;
    setLoading(true); setError("");
    try { setData(await request(`${API}?character_id=${encodeURIComponent(id)}`)); }
    catch (err) { setError(err.message || "Unable to load initiatives."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    let active = true;
    listPersonalAnimas(300).then((rows) => {
      if (!active) return;
      setAnimas(rows || []);
      setCharacterId(rows?.[0]?.id || "");
    }).catch((err) => { if (active) setError(err.message || "Unable to load your Anima roster."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => { if (characterId) load(characterId); }, [characterId, load]);

  async function perform(key, action, success) {
    if (busy) return;
    setBusy(key); setError(""); setNotice("");
    try { await action(); await load(characterId); setNotice(success); }
    catch (err) { setError(err.message || "Action failed."); }
    finally { setBusy(""); }
  }

  async function createInitiative(event) {
    event.preventDefault();
    await perform("create-initiative", () => request(API, {
      method: "POST", body: JSON.stringify({ character_id: characterId, title, objective }),
    }), "Initiative created.");
    setTitle(""); setObjective("");
  }
  async function createWatch(event) {
    event.preventDefault();
    await perform("create-watch", () => request(`${API}/watches`, {
      method: "POST", body: JSON.stringify({
        character_id: characterId, query, cadence_hours: Number(cadence),
        initiative_id: initiativeId || null,
      }),
    }), "Research watch enabled. It will run on the next hourly cycle.");
    setQuery("");
  }
  async function updateInitiative(item, status) {
    await perform(item.id, () => request(`${API}/${item.id}`, {
      method: "PATCH", body: JSON.stringify({ character_id: characterId, status }),
    }), `Initiative marked ${status}.`);
  }
  async function updateWatch(item, enabled) {
    await perform(item.id, () => request(`${API}/watches/${item.id}`, {
      method: "PATCH", body: JSON.stringify({ character_id: characterId, enabled }),
    }), enabled ? "Research watch resumed." : "Research watch paused.");
  }
  async function runWatch(item) {
    await perform(item.id, () => request(`${API}/watches/${item.id}/run`, {
      method: "POST", body: JSON.stringify({ character_id: characterId }),
    }), "Research run completed. See the activity log for its status and sources.");
  }
  async function deleteWatch(item) {
    await perform(item.id, () => request(`${API}/watches/${item.id}?character_id=${encodeURIComponent(characterId)}`, {
      method: "DELETE",
    }), "Research watch deleted.");
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 sm:px-6">
      <header className="border border-cyan-400/20 bg-[#080d19] p-5 sm:p-8">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.25em] text-cyan-300/70"><Telescope className="h-4 w-4" /> Anima Protocol / Agency</div>
        <h1 className="mt-3 text-3xl font-semibold text-cyan-50 sm:text-5xl">Research & Initiatives</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300/75">Give an Anima a defined objective, then authorize recurring research watches. Findings are recorded with source provenance for review. They are never silently written into durable memory.</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className="min-w-0 flex-1 sm:max-w-sm"><span className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-slate-500">Anima workspace</span><select aria-label="Choose Anima" value={characterId} onChange={(e) => setCharacterId(e.target.value)} className={inputClass}>{animas.map((a) => <option key={a.id} value={a.id} className="bg-slate-950">{a.name || "Unnamed Anima"}</option>)}</select></label>
          <button type="button" onClick={() => load(characterId)} disabled={!characterId || loading} className={buttonClass}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
        </div>
      </header>

      {error && <div role="alert" className="mt-4 border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-200">{error}</div>}
      {notice && <div role="status" className="mt-4 border border-emerald-300/20 bg-emerald-300/5 p-3 text-sm text-emerald-100">{notice}</div>}
      {!animas.length && !loading && <div className="mt-6 border border-white/10 p-6 text-sm text-slate-400">Create an Anima before starting an initiative.</div>}

      <section className="mt-6 grid gap-4 lg:grid-cols-2">
        <form onSubmit={createInitiative} className="border border-white/10 bg-[#0a1020] p-5">
          <div className="flex items-center gap-2 text-cyan-100"><Target className="h-4 w-4" /><h2 className="font-medium">New initiative</h2></div>
          <p className="mt-2 text-xs leading-5 text-slate-500">Define a goal. The Anima can track its status and associate research watches with it.</p>
          <label className="mt-4 block text-[10px] uppercase tracking-widest text-slate-500">Title<input required minLength={2} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={`${inputClass} mt-1`} placeholder="e.g. Map the Undernet archive" /></label>
          <label className="mt-3 block text-[10px] uppercase tracking-widest text-slate-500">Objective<textarea required minLength={3} maxLength={2000} rows={3} value={objective} onChange={(e) => setObjective(e.target.value)} className={`${inputClass} mt-1 resize-y`} placeholder="What outcome should this initiative pursue?" /></label>
          <button disabled={!characterId || !!busy} className={`${buttonClass} mt-4`}><Plus className="h-3.5 w-3.5" /> Create initiative</button>
        </form>

        <form onSubmit={createWatch} className="border border-white/10 bg-[#0a1020] p-5">
          <div className="flex items-center gap-2 text-cyan-100"><Search className="h-4 w-4" /><h2 className="font-medium">Authorize a research watch</h2></div>
          <p className="mt-2 text-xs leading-5 text-slate-500">The query is sent to the configured search provider each time. Do not include sensitive details. Runs are opt-in, interval-limited and use the existing search limits.</p>
          <label className="mt-4 block text-[10px] uppercase tracking-widest text-slate-500">Research query<input required minLength={3} maxLength={300} value={query} onChange={(e) => setQuery(e.target.value)} className={`${inputClass} mt-1`} placeholder="What should be monitored?" /></label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-[10px] uppercase tracking-widest text-slate-500">Cadence<select value={cadence} onChange={(e) => setCadence(e.target.value)} className={`${inputClass} mt-1`}><option value="6">Every 6 hours</option><option value="12">Every 12 hours</option><option value="24">Daily</option><option value="72">Every 3 days</option><option value="168">Weekly</option></select></label>
            <label className="block text-[10px] uppercase tracking-widest text-slate-500">Attach to initiative<select value={initiativeId} onChange={(e) => setInitiativeId(e.target.value)} className={`${inputClass} mt-1`}><option value="">No initiative</option>{data.initiatives.filter((i) => i.status === "active").map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
          </div>
          <button disabled={!characterId || !!busy} className={`${buttonClass} mt-4`}><Plus className="h-3.5 w-3.5" /> Enable recurring research</button>
        </form>
      </section>

      <section className="mt-8">
        <div className="mb-3 flex items-center gap-2 text-cyan-100"><Target className="h-4 w-4" /><h2 className="text-lg font-medium">Initiatives</h2><span className="font-mono text-[10px] text-slate-500">{data.initiatives.length}</span></div>
        {loading ? <p className="py-8 text-center font-mono text-xs text-slate-500">Loading initiative ledger…</p> : !data.initiatives.length ? <p className="border border-white/10 p-5 text-sm text-slate-500">No initiatives yet.</p> : <div className="grid gap-3 md:grid-cols-2">{data.initiatives.map((item) => <article key={item.id} className="border border-white/10 bg-[#0a1020] p-4"><div className="flex items-start justify-between gap-3"><div><h3 className="text-base text-slate-100">{item.title}</h3><p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-400">{item.objective}</p></div><span className="border border-white/10 px-2 py-1 font-mono text-[8px] uppercase text-slate-400">{item.status}</span></div><div className="mt-4 flex flex-wrap gap-2 border-t border-white/10 pt-3">{item.status !== "completed" && <button className={buttonClass} disabled={!!busy} onClick={() => updateInitiative(item, item.status === "paused" ? "active" : "paused")}>{item.status === "paused" ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}{item.status === "paused" ? "Resume" : "Pause"}</button>}{item.status !== "completed" && <button className={buttonClass} disabled={!!busy} onClick={() => updateInitiative(item, "completed")}>Complete</button>}</div></article>)}</div>}
      </section>

      <section className="mt-8">
        <div className="mb-3 flex items-center gap-2 text-cyan-100"><Search className="h-4 w-4" /><h2 className="text-lg font-medium">Research watches</h2><span className="font-mono text-[10px] text-slate-500">{data.watches.length}</span></div>
        {!data.watches.length && <p className="border border-white/10 p-5 text-sm text-slate-500">No recurring research watches.</p>}
        <div className="grid gap-3 md:grid-cols-2">{data.watches.map((item) => <article key={item.id} className="border border-white/10 bg-[#0a1020] p-4"><div className="flex items-start justify-between gap-3"><h3 className="text-sm text-slate-100">{item.query}</h3><span className={`border px-2 py-1 font-mono text-[8px] uppercase ${item.enabled ? "border-emerald-300/20 text-emerald-200" : "border-white/10 text-slate-500"}`}>{item.enabled ? "Active" : "Paused"}</span></div><p className="mt-2 text-[10px] text-slate-500">Every {item.cadence_hours} hours · Last run: {item.last_status || "Not yet run"}</p><div className="mt-4 flex flex-wrap gap-2 border-t border-white/10 pt-3"><button className={buttonClass} disabled={!!busy} onClick={() => runWatch(item)}><Play className="h-3 w-3" /> Run now</button><button className={buttonClass} disabled={!!busy} onClick={() => updateWatch(item, !item.enabled)}>{item.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}{item.enabled ? "Pause" : "Resume"}</button><button className={buttonClass} disabled={!!busy} onClick={() => deleteWatch(item)}><Trash2 className="h-3 w-3" /> Delete</button></div></article>)}</div>
      </section>

      <section className="mt-8">
        <div className="mb-3 flex items-center gap-2 text-cyan-100"><Activity className="h-4 w-4" /><h2 className="text-lg font-medium">Activity & findings</h2><span className="font-mono text-[10px] text-slate-500">{data.activity.length}</span></div>
        {!data.activity.length ? <p className="border border-white/10 p-5 text-sm text-slate-500">No activity recorded yet.</p> : <div className="space-y-2">{data.activity.map((entry) => <article key={entry.id} className="border border-white/10 bg-[#0a1020] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-[9px] uppercase tracking-widest text-cyan-200/70">{entry.event_type.replaceAll("_", " ")}</span><time className="text-[10px] text-slate-500">{new Date(entry.created_at).toLocaleString()}</time></div><p className="mt-2 text-sm text-slate-200">{entry.summary}</p>{Array.isArray(entry.details?.sources) && entry.details.sources.length > 0 && <ul className="mt-3 space-y-2">{entry.details.sources.map((source, index) => <li key={`${entry.id}-${index}`} className="text-xs"><a href={source.url} target="_blank" rel="noreferrer" className="text-cyan-200 underline decoration-cyan-300/30 underline-offset-2">{source.title}</a><p className="mt-1 leading-5 text-slate-500">{source.snippet}</p></li>)}</ul>}</article>)}</div>}
      </section>
      <div className="mt-8 flex items-center gap-2 border border-cyan-300/10 bg-cyan-300/[0.03] p-4 text-xs leading-5 text-slate-400"><ShieldCheck className="h-4 w-4 shrink-0 text-cyan-200/60" />Research is read-only. Findings stay in this activity ledger until you choose what to do with them. No automatic memory writes, external account actions or autonomous publishing.</div>
    </main>
  );
}

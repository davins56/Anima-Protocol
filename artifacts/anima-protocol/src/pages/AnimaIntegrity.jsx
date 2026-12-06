import { useCallback, useEffect, useMemo, useState } from "react";
import { ShieldCheck, Fingerprint, Search, RefreshCw, Save, AlertTriangle, Clock3, Database, ChevronDown } from "lucide-react";
import { listPersonalAnimas } from "@/lib/listPersonalAnimas";

const API = "/api/memory-core";

async function api(path, options = {}) {
  const response = await fetch(`${API}/${path}`, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

function pretty(value) {
  return JSON.stringify(value ?? {}, null, 2);
}

function parseJson(value, label) {
  try { return JSON.parse(value); }
  catch { throw new Error(`${label} must be valid JSON.`); }
}

export default function AnimaIntegrity() {
  const [tab, setTab] = useState("constitution");
  const [animas, setAnimas] = useState([]);
  const [animaId, setAnimaId] = useState("");
  const [identity, setIdentity] = useState(null);
  const [memories, setMemories] = useState([]);
  const [health, setHealth] = useState(null);
  const [form, setForm] = useState({ name: "", personality: "{}", voice: "{}", traits: "", relationships: "{}", backstory: "", note: "" });
  const [loadingRoster, setLoadingRoster] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selected = useMemo(() => animas.find((item) => item.id === animaId) || null, [animas, animaId]);

  const loadRoster = useCallback(async () => {
    setLoadingRoster(true);
    setError("");
    try {
      const rows = await listPersonalAnimas(300);
      setAnimas(rows || []);
      setAnimaId((current) => current && rows.some((row) => row.id === current) ? current : rows[0]?.id || "");
    } catch (err) {
      setError(err?.message || "Unable to load your Anima roster.");
    } finally {
      setLoadingRoster(false);
    }
  }, []);

  const loadIntegrity = useCallback(async (id) => {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      const [bootstrap, ledger] = await Promise.all([
        api(`${encodeURIComponent(id)}/bootstrap`, { method: "POST", body: JSON.stringify({ limit: 1 }) }),
        api(`${encodeURIComponent(id)}/recalls?limit=25`),
      ]);
      const core = bootstrap.identity || null;
      setIdentity(core);
      setHealth(bootstrap.health || null);
      setMemories(Array.isArray(ledger.batches) ? ledger.batches.flatMap((batch) => (batch.recalls || []).map((entry) => ({ ...entry, recalled_at: batch.recalled_at, memory: entry.memory || {} }))) : []);
      setForm({
        name: core?.name || selected?.name || "",
        personality: pretty(core?.personality_matrix),
        voice: pretty(core?.voice),
        traits: Array.isArray(core?.core_traits) ? core.core_traits.join("\n") : "",
        relationships: pretty(core?.relationships),
        backstory: core?.backstory || "",
        note: "",
      });
    } catch (err) {
      setError(err?.message || "Unable to load identity and memory records.");
      setIdentity(null);
      setMemories([]);
      setHealth(null);
    } finally {
      setLoading(false);
    }
  }, [selected?.name]);

  useEffect(() => { loadRoster(); }, [loadRoster]);
  useEffect(() => { if (animaId) loadIntegrity(animaId); }, [animaId, loadIntegrity]);

  const saveIdentity = async (event) => {
    event.preventDefault();
    if (!animaId || !form.name.trim()) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api(`${encodeURIComponent(animaId)}/identity`, {
        method: "POST",
        body: JSON.stringify({
          name: form.name.trim(),
          personality_matrix: parseJson(form.personality, "Personality matrix"),
          voice: parseJson(form.voice, "Voice profile"),
          core_traits: form.traits.split("\n").map((item) => item.trim()).filter(Boolean).slice(0, 64),
          relationships: parseJson(form.relationships, "Relationships"),
          backstory: form.backstory,
          change_note: form.note,
        }),
      });
      setIdentity(result.identity || null);
      setNotice(`Identity version ${result.identity?.version ?? "saved"} recorded. Previous versions remain in the append-only history.`);
      await loadIntegrity(animaId);
    } catch (err) {
      setError(err?.message || "Identity version could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const refresh = () => animaId && loadIntegrity(animaId);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-28 pt-6 sm:px-6">
      <header className="border border-cyan-400/20 bg-[#080d19] p-5 sm:p-7">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.25em] text-cyan-300/65"><ShieldCheck className="h-4 w-4" /> Identity integrity</div>
        <h1 className="mt-3 text-3xl font-semibold text-cyan-50">Constitution & Memory Provenance</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300/70">Inspect an Anima's versioned identity and the memory recall ledger. Identity updates are appended as new versions; memory history is read-only here.</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className="flex min-w-0 flex-1 items-center gap-2 border border-white/10 bg-white/[0.03] px-3 py-2 sm:max-w-sm">
            <Fingerprint className="h-4 w-4 shrink-0 text-cyan-300/60" />
            <select aria-label="Choose Anima" value={animaId} onChange={(event) => setAnimaId(event.target.value)} className="w-full bg-transparent text-sm text-cyan-50 outline-none">
              {animas.length === 0 && <option value="">No Anima found</option>}
              {animas.map((anima) => <option key={anima.id} value={anima.id} className="bg-slate-950">{anima.name || "Unnamed Anima"}</option>)}
            </select>
            <ChevronDown className="h-4 w-4 text-cyan-300/40" />
          </label>
          <button type="button" onClick={refresh} disabled={!animaId || loading} className="inline-flex items-center gap-2 border border-cyan-300/20 px-3 py-2 font-mono text-[9px] uppercase tracking-widest text-cyan-100/75 disabled:opacity-40">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </header>

      <div className="mt-5 flex gap-2 border-b border-white/10">
        <button type="button" onClick={() => setTab("constitution")} className={`border-b-2 px-3 py-3 font-mono text-[10px] uppercase tracking-widest ${tab === "constitution" ? "border-cyan-300 text-cyan-100" : "border-transparent text-slate-500"}`}>Anima Constitution</button>
        <button type="button" onClick={() => setTab("provenance")} className={`border-b-2 px-3 py-3 font-mono text-[10px] uppercase tracking-widest ${tab === "provenance" ? "border-cyan-300 text-cyan-100" : "border-transparent text-slate-500"}`}>Memory Provenance</button>
      </div>

      {error && <div role="alert" className="mt-4 flex items-start gap-2 border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
      {notice && <div role="status" className="mt-4 border border-emerald-300/20 bg-emerald-300/5 p-3 text-sm text-emerald-100">{notice}</div>}
      {(loadingRoster || loading) && <div className="py-10 text-center font-mono text-xs uppercase tracking-widest text-cyan-200/50">Loading identity records…</div>}
      {!loadingRoster && !animas.length && <div className="mt-5 border border-white/10 p-6 text-sm text-slate-400">Create an Anima first. Its identity record will appear here once its memory core has been initialized.</div>}

      {animaId && !loading && tab === "constitution" && (
        <section className="mt-5">
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="border border-white/10 bg-white/[0.025] p-3"><div className="font-mono text-xl text-cyan-100">{identity?.version ?? "—"}</div><div className="mt-1 text-[9px] uppercase tracking-widest text-slate-500">Current version</div></div>
            <div className="border border-white/10 bg-white/[0.025] p-3"><div className="font-mono text-xl text-cyan-100">{health?.memory_count ?? "—"}</div><div className="mt-1 text-[9px] uppercase tracking-widest text-slate-500">Recorded memories</div></div>
            <div className="col-span-2 border border-white/10 bg-white/[0.025] p-3 sm:col-span-1"><div className="font-mono text-xl text-cyan-100">{identity?.created_at ? new Date(identity.created_at).toLocaleDateString() : "—"}</div><div className="mt-1 text-[9px] uppercase tracking-widest text-slate-500">Version created</div></div>
          </div>
          <form onSubmit={saveIdentity} className="space-y-4 border border-white/10 bg-[#0a1020] p-4 sm:p-6">
            <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Identity name</label><input value={form.name} onChange={(event) => update("name", event.target.value)} maxLength={120} required className="w-full border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none focus:border-cyan-300/40" /></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Personality matrix · JSON</label><textarea rows={7} value={form.personality} onChange={(event) => update("personality", event.target.value)} className="w-full border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-cyan-300/40" /></div>
              <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Voice profile · JSON</label><textarea rows={7} value={form.voice} onChange={(event) => update("voice", event.target.value)} className="w-full border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-cyan-300/40" /></div>
              <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Core traits · one per line</label><textarea rows={5} value={form.traits} onChange={(event) => update("traits", event.target.value)} className="w-full border border-white/10 bg-black/30 px-3 py-2 text-sm text-slate-200 outline-none focus:border-cyan-300/40" /></div>
              <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Relationships · JSON</label><textarea rows={5} value={form.relationships} onChange={(event) => update("relationships", event.target.value)} className="w-full border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-cyan-300/40" /></div>
            </div>
            <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Backstory</label><textarea rows={4} maxLength={6000} value={form.backstory} onChange={(event) => update("backstory", event.target.value)} className="w-full border border-white/10 bg-black/30 px-3 py-2 text-sm text-slate-200 outline-none focus:border-cyan-300/40" /></div>
            <div><label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-cyan-200/65">Change note</label><input maxLength={300} value={form.note} onChange={(event) => update("note", event.target.value)} placeholder="Why is this identity version changing?" className="w-full border border-white/10 bg-black/30 px-3 py-2 text-sm text-slate-200 outline-none focus:border-cyan-300/40" /></div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4"><p className="max-w-lg text-[10px] leading-5 text-slate-500">Saving creates a new immutable identity version. It does not overwrite earlier versions or directly rewrite memory events.</p><button disabled={saving || !form.name.trim()} className="inline-flex items-center gap-2 border border-cyan-300/30 bg-cyan-300/10 px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-cyan-100 disabled:opacity-40"><Save className="h-3.5 w-3.5" />{saving ? "Recording…" : "Record new version"}</button></div>
          </form>
        </section>
      )}

      {animaId && !loading && tab === "provenance" && (
        <section className="mt-5">
          <div className="mb-4 flex items-center gap-2 text-xs text-slate-400"><Database className="h-4 w-4 text-cyan-300/60" /> Read-only recall ledger · latest 50 entries</div>
          <div className="space-y-2">
            {memories.map((item, index) => (
              <article key={item.id || item.event_id || index} className="border border-white/10 bg-[#0a1020] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-[9px] uppercase tracking-widest text-cyan-200/70">{item.memory?.event_type || item.event_type || item.type || "Memory event"}</span><span className="inline-flex items-center gap-1 text-[10px] text-slate-500"><Clock3 className="h-3 w-3" />{item.recalled_at || item.memory?.occurred_at ? new Date(item.recalled_at || item.memory.occurred_at).toLocaleString() : "Date unavailable"}</span></div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-200/85">{item.memory?.content_preview || item.content || item.summary || "No content supplied."}</p>
                <div className="mt-3 flex flex-wrap gap-3 font-mono text-[9px] uppercase tracking-wider text-slate-500"><span>Event: {(item.memory?.event_id || item.event_id || item.recall_id || "unavailable").toString().slice(0, 12)}</span>{item.memory?.source_turn_id && <span>Source turn: {item.memory.source_turn_id}</span>}{item.score != null && <span>Recall score: {Number(item.score).toFixed(3)}</span>}</div>
              </article>
            ))}
            {!memories.length && <div className="border border-white/10 p-7 text-center text-sm text-slate-500">No recall-ledger entries were returned for this Anima.</div>}
          </div>
        </section>
      )}
    </main>
  );
}

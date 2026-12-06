import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, BrainCircuit, Check, Download, Fingerprint, RefreshCw, Search, ShieldCheck, Sparkles, WandSparkles } from "lucide-react";
import { listPersonalAnimas } from "@/lib/listPersonalAnimas";

const CATALOG = "/api/skills/catalog";
const API = "/api/skills";
const CATEGORY_ICONS = { Knowledge: BookOpen, Memory: BrainCircuit, Reflection: Sparkles, Creation: WandSparkles };

export default function AnimaSkillRegistry() {
  const [animas, setAnimas] = useState([]);
  const [characterId, setCharacterId] = useState("");
  const [skills, setSkills] = useState([]);
  const [installed, setInstalled] = useState({});
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (id) => {
    if (!id) return;
    setLoading(true); setError("");
    try {
      const [catalogResponse, installedResponse] = await Promise.all([
        fetch(CATALOG, { credentials: "same-origin" }),
        fetch(`${API}/${encodeURIComponent(id)}`, { credentials: "same-origin" }),
      ]);
      if (!catalogResponse.ok || !installedResponse.ok) throw new Error("The skill registry could not be loaded.");
      const catalog = await catalogResponse.json();
      const own = await installedResponse.json();
      setSkills(catalog.skills || []);
      setInstalled(Object.fromEntries((own.installations || []).map((item) => [item.skill_id, item.enabled])));
    } catch (err) { setError(err.message || "Unable to load skills."); }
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

  const categories = useMemo(() => ["All", ...new Set(skills.map((skill) => skill.category))], [skills]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((skill) => (category === "All" || skill.category === category) &&
      (!q || [skill.name, skill.description, skill.category, skill.creator].join(" ").toLowerCase().includes(q)));
  }, [skills, query, category]);

  async function toggle(skill) {
    if (!characterId || busy) return;
    const enabled = !installed[skill.id];
    setBusy(skill.id); setError(""); setNotice("");
    try {
      const response = await fetch(`${API}/${encodeURIComponent(characterId)}/${encodeURIComponent(skill.id)}`, {
        method: "PUT", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not update skill.");
      setInstalled((current) => ({ ...current, [skill.id]: enabled }));
      setNotice(`${skill.name} ${enabled ? "added to" : "removed from"} this Anima's skill set.`);
    } catch (err) { setError(err.message || "Skill update failed."); }
    finally { setBusy(""); }
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 sm:px-6">
      <header className="border border-cyan-400/20 bg-[#080d19] p-5 sm:p-8">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.25em] text-cyan-300/70"><Sparkles className="h-4 w-4" /> Anima Protocol / Skill Registry</div>
        <h1 className="mt-3 text-3xl font-semibold text-cyan-50 sm:text-5xl">Capability Marketplace</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300/75">Discover reviewed capability manifests and equip them to individual Anima. Every installation is scoped to one Anima and remains separate from its identity and memory.</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className="flex min-w-0 flex-1 items-center gap-2 border border-white/10 bg-white/[0.03] px-3 py-2 sm:max-w-sm"><Fingerprint className="h-4 w-4 text-cyan-300/60" /><select aria-label="Choose Anima" value={characterId} onChange={(event) => setCharacterId(event.target.value)} className="w-full bg-transparent text-sm text-cyan-50 outline-none">{animas.map((anima) => <option key={anima.id} value={anima.id} className="bg-slate-950">{anima.name || "Unnamed Anima"}</option>)}</select></label>
          <button type="button" onClick={() => load(characterId)} disabled={!characterId || loading} className="inline-flex items-center gap-2 border border-cyan-300/20 px-3 py-2 font-mono text-[9px] uppercase tracking-widest text-cyan-100/75 disabled:opacity-40"><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
        </div>
      </header>

      <section className="mt-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">{categories.map((item) => <button key={item} onClick={() => setCategory(item)} className={`border px-3 py-2 font-mono text-[9px] uppercase tracking-widest ${category === item ? "border-cyan-300/50 bg-cyan-300/10 text-cyan-100" : "border-white/10 text-slate-400"}`}>{item}</button>)}</div>
          <label className="flex items-center gap-2 border border-white/10 bg-white/[0.03] px-3 py-2 sm:w-64"><Search className="h-4 w-4 text-cyan-300/50" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search capabilities…" className="w-full bg-transparent text-sm text-cyan-50 outline-none placeholder:text-slate-500" /></label>
        </div>
        {error && <div role="alert" className="mt-4 border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-200">{error}</div>}
        {notice && <div role="status" className="mt-4 border border-emerald-300/20 bg-emerald-300/5 p-3 text-sm text-emerald-100">{notice}</div>}
        {loading && <div className="py-12 text-center font-mono text-xs uppercase tracking-widest text-cyan-200/50">Loading capability manifests…</div>}
        {!loading && !animas.length && <div className="mt-5 border border-white/10 p-6 text-sm text-slate-400">Create an Anima before installing capabilities.</div>}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((skill) => {
            const Icon = CATEGORY_ICONS[skill.category] || WandSparkles;
            const active = installed[skill.id] === true;
            return <article key={skill.id} className="flex min-h-64 flex-col border border-white/10 bg-[#0a1020] p-4">
              <div className="flex items-start justify-between gap-3"><div className="flex h-10 w-10 items-center justify-center border border-cyan-300/20 bg-cyan-300/5 text-cyan-200"><Icon className="h-5 w-5" /></div><span className="border border-white/10 px-2 py-1 font-mono text-[8px] uppercase tracking-wider text-slate-400">{skill.category} · v{skill.version}</span></div>
              <h2 className="mt-4 text-lg font-medium text-slate-100">{skill.name}</h2><p className="mt-2 flex-1 text-xs leading-5 text-slate-400">{skill.description}</p>
              <div className="mt-4 flex flex-wrap gap-1">{skill.permissions.map((permission) => <span key={permission} className="border border-amber-300/15 px-2 py-1 font-mono text-[8px] text-amber-200/70">{permission}</span>)}{!skill.permissions.length && <span className="border border-emerald-300/15 px-2 py-1 font-mono text-[8px] text-emerald-200/70">Local only</span>}</div>
              <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3"><div className="text-[9px] text-slate-500">By {skill.creator}<div className="mt-1 flex items-center gap-1"><ShieldCheck className="h-3 w-3" /> Manifest reviewed</div></div><button type="button" onClick={() => toggle(skill)} disabled={!characterId || !!busy} className={`inline-flex items-center gap-2 border px-3 py-2 font-mono text-[9px] uppercase tracking-wider disabled:opacity-40 ${active ? "border-emerald-300/25 text-emerald-100" : "border-cyan-300/25 text-cyan-100"}`}>{busy === skill.id ? "Saving…" : active ? <><Check className="h-3 w-3" /> Equipped</> : <><Download className="h-3 w-3" /> Equip</>}</button></div>
            </article>;
          })}
        </div>
      </section>
      <p className="mt-6 text-center font-mono text-[9px] leading-5 tracking-wider text-slate-500">V1 stores reviewed manifests and per-Anima activation only. It does not run third-party code or silently grant external-tool permissions.</p>
    </main>
  );
}

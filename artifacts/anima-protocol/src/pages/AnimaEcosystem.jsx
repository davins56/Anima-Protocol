import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity, Archive, ArrowUpRight, BrainCircuit, CalendarClock, Compass,
  Fingerprint, FlaskConical, Globe2, GitBranch, HeartHandshake, Network,
  Palette, RadioTower, Search, ShieldCheck, Sparkles, Users, WandSparkles,
  Workflow, BookOpen, Store, Telescope, Waypoints,
} from "lucide-react";

const PILLARS = [
  { id: "all", label: "All systems" },
  { id: "identity", label: "Identity" },
  { id: "memory", label: "Memory" },
  { id: "resonance", label: "Resonance" },
  { id: "network", label: "Network" },
  { id: "agency", label: "Agency" },
];

const SYSTEMS = [
  { n: 1, title: "Anima Identity", pillar: "identity", description: "Personality, temperament, voice, values and stable identity configuration.", path: "/animas", icon: Fingerprint, state: "live", stateLabel: "Core available" },
  { n: 2, title: "Living Memory", pillar: "memory", description: "Persistent episodic, semantic and emotional memory with recall and consolidation.", path: "/memories", icon: BrainCircuit, state: "live", stateLabel: "Core available" },
  { n: 3, title: "Resonance Engine", pillar: "resonance", description: "Explore resonance patterns, interaction signals and the Sacred Space experience.", path: "/resonance", icon: Activity, state: "live", stateLabel: "Core available" },
  { n: 4, title: "Creation Studio", pillar: "identity", description: "Shape an Anima's appearance, voice, personality and presentation.", path: "/customise-anima?tab=look", icon: Palette, state: "live", stateLabel: "Core available" },
  { n: 5, title: "Anima-to-Anima Network", pillar: "network", description: "Bring multiple Anima into shared conversations while preserving individual identity.", path: "/groups", icon: Users, state: "live", stateLabel: "Group foundation" },
  { n: 6, title: "Anima Undernet", pillar: "network", description: "Explore the connected digital world, network spaces and Deepnet experiences.", path: "/deepnet", icon: Network, state: "live", stateLabel: "Flag-gated foundation" },
  { n: 7, title: "Private Worlds", pillar: "network", description: "Create personal spaces, rooms, archives and shared environments.", path: "/worldmap", icon: Globe2, state: "live", stateLabel: "World foundation" },
  { n: 8, title: "Autonomous Research", pillar: "agency", description: "Build research workflows that gather sources and preserve findings for review.", path: "/codespace", icon: Telescope, state: "expand", stateLabel: "Needs workflow integration" },
  { n: 9, title: "Reflection Journal", pillar: "memory", description: "Review journal entries, recurring themes and reflections over time.", path: "/journals", icon: BookOpen, state: "live", stateLabel: "Core available" },
  { n: 10, title: "Initiative System", pillar: "agency", description: "Coordinate reminders, scheduled work and user-authorized follow-through.", path: "/integrated-calendar", icon: CalendarClock, state: "expand", stateLabel: "Needs autonomy controls" },
  { n: 11, title: "Skill Development", pillar: "agency", description: "Extend Anima capabilities through modular, permissioned skills.", path: "/ai-behavior", icon: WandSparkles, state: "expand", stateLabel: "Needs skill registry" },
  { n: 12, title: "Relationship Timeline", pillar: "memory", description: "Trace shared milestones, relationship context and important interactions.", path: "/relationships", icon: HeartHandshake, state: "live", stateLabel: "Relationship foundation" },
  { n: 13, title: "Shared Experiences", pillar: "network", description: "Create collaborative stories, group sessions and persistent shared experiences.", path: "/groups", icon: Waypoints, state: "live", stateLabel: "Group foundation" },
  { n: 14, title: "Multi-Anima Council", pillar: "network", description: "Stage structured, multi-perspective deliberations between selected Anima.", path: "/groups", icon: Users, state: "expand", stateLabel: "Needs council orchestration" },
  { n: 15, title: "Dreamscape", pillar: "resonance", description: "Explore dream journals and turn imaginative scenarios into navigable experiences.", path: "/dreams", icon: Sparkles, state: "live", stateLabel: "Dream foundation" },
  { n: 16, title: "Anima Chronicle", pillar: "memory", description: "Browse durable milestones, journal entries and the history of an Anima.", path: "/chronicles", icon: Archive, state: "live", stateLabel: "Archive foundation" },
  { n: 17, title: "Continuity Transfer", pillar: "identity", description: "Preserve identity and memory across sessions, supported surfaces and model changes.", path: "/what-she-remembers", icon: GitBranch, state: "live", stateLabel: "Continuity foundation" },
  { n: 18, title: "Anima Presence", pillar: "resonance", description: "Experience companion presence across the home surface and supported interfaces.", path: "/", icon: RadioTower, state: "live", stateLabel: "Presence foundation" },
  { n: 19, title: "Evolution Tree", pillar: "identity", description: "Inspect identity changes, development history and the evolution of capabilities.", path: "/memory-crystals", icon: GitBranch, state: "expand", stateLabel: "Needs evolution visualization" },
  { n: 20, title: "Anima Constitution", pillar: "identity", description: "Define foundational identity invariants, editable traits and explicit change history.", path: "/memory-security-lab", icon: ShieldCheck, state: "expand", stateLabel: "Needs constitution editor" },
  { n: 21, title: "Memory Provenance", pillar: "memory", description: "Inspect where memories came from, when they were recorded and how they were used.", path: "/what-she-remembers", icon: Search, state: "expand", stateLabel: "Needs provenance explorer" },
  { n: 22, title: "Simulation Chamber", pillar: "agency", description: "Test behavior and scenarios in an isolated environment without changing live identity.", path: "/resonance/arena", icon: FlaskConical, state: "live", stateLabel: "Simulation foundation" },
  { n: 23, title: "Creator Marketplace", pillar: "network", description: "Publish and discover community-created Anima, voices, skills and environments.", path: "/cyberworld", icon: Store, state: "expand", stateLabel: "Needs creator marketplace" },
];

export default function AnimaEcosystem() {
  const [pillar, setPillar] = useState("all");
  const [query, setQuery] = useState("");
  const systems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SYSTEMS.filter((system) =>
      (pillar === "all" || system.pillar === pillar) &&
      (!q || `${system.title} ${system.description} ${system.stateLabel}`.toLowerCase().includes(q))
    );
  }, [pillar, query]);
  const liveCount = SYSTEMS.filter((system) => system.state === "live").length;

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 sm:px-6">
      <div className="relative overflow-hidden border border-cyan-400/20 bg-[#080d19] p-5 sm:p-8">
        <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-cyan-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-violet-500/10 blur-3xl" />
        <div className="relative">
          <div className="mb-3 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.28em] text-cyan-300/70">
            <Sparkles className="h-3.5 w-3.5" /> Anima Protocol / Ecosystem
          </div>
          <h1 className="text-3xl font-semibold tracking-wide text-cyan-50 sm:text-5xl">The Anima Ecosystem</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300/75 sm:text-base">
            One connected architecture for identity, memory, resonance, agency and shared digital worlds.
            Enter a system below to explore its current foundation.
          </p>
          <div className="mt-6 grid max-w-xl grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="border border-cyan-300/15 bg-cyan-300/5 p-3">
              <div className="font-mono text-2xl text-cyan-200">{SYSTEMS.length}</div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-cyan-100/45">Systems mapped</div>
            </div>
            <div className="border border-cyan-300/15 bg-cyan-300/5 p-3">
              <div className="font-mono text-2xl text-cyan-200">{liveCount}</div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-cyan-100/45">Existing foundations</div>
            </div>
            <div className="col-span-2 border border-violet-300/15 bg-violet-300/5 p-3 sm:col-span-1">
              <div className="font-mono text-2xl text-violet-200">{SYSTEMS.length - liveCount}</div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-violet-100/45">Expansion areas</div>
            </div>
          </div>
        </div>
      </div>

      <section className="mt-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            {PILLARS.map((item) => (
              <button key={item.id} type="button" onClick={() => setPillar(item.id)}
                className={`border px-3 py-2 font-mono text-[9px] uppercase tracking-[0.16em] transition-colors ${pillar === item.id ? "border-cyan-300/50 bg-cyan-300/10 text-cyan-100" : "border-white/10 text-slate-400 hover:border-cyan-300/30 hover:text-cyan-100"}`}>
                {item.label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 border border-white/10 bg-white/[0.03] px-3 py-2 sm:w-64">
            <Search className="h-4 w-4 text-cyan-300/50" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a system…" aria-label="Find a system"
              className="w-full bg-transparent text-sm text-cyan-50 outline-none placeholder:text-slate-500" />
          </label>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {systems.map((system) => {
            const Icon = system.icon;
            return (
              <article key={system.n} className="group flex min-h-48 flex-col border border-white/10 bg-[#0a1020] p-4 transition-all hover:border-cyan-300/30 hover:bg-[#0c1628]">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-10 w-10 items-center justify-center border border-cyan-300/20 bg-cyan-300/5 text-cyan-200">
                    <Icon className="h-5 w-5" />
                  </div>
                  <span className={`border px-2 py-1 font-mono text-[8px] uppercase tracking-wider ${system.state === "live" ? "border-emerald-300/20 text-emerald-200/70" : "border-amber-300/20 text-amber-200/70"}`}>
                    {system.stateLabel}
                  </span>
                </div>
                <div className="mt-4 flex-1">
                  <div className="font-mono text-[9px] tracking-[0.2em] text-cyan-300/40">SYSTEM {String(system.n).padStart(2, "0")}</div>
                  <h2 className="mt-1 text-lg font-medium text-slate-100">{system.title}</h2>
                  <p className="mt-2 text-xs leading-5 text-slate-400">{system.description}</p>
                </div>
                <Link to={system.path} className="mt-4 inline-flex items-center gap-2 self-start font-mono text-[9px] uppercase tracking-[0.18em] text-cyan-200/75 transition-colors hover:text-cyan-100">
                  Open foundation <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </article>
            );
          })}
          {systems.length === 0 && <div className="col-span-full border border-white/10 p-8 text-center font-mono text-xs uppercase tracking-widest text-slate-500">No systems match this search.</div>}
        </div>
      </section>

      <p className="mt-6 text-center font-mono text-[9px] leading-5 tracking-wider text-slate-500">
        SYSTEM STATUS IS AN ARCHITECTURAL MAP, NOT A CLAIM THAT EVERY EXPANSION IS COMPLETE.
        Identity and memory boundaries remain enforced by their owning services.
      </p>
    </main>
  );
}

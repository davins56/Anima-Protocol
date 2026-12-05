/**
 * World map drawn from the user's companions: one island realm per
 * universe, their homes and landmarks, roads between them and rift lanes
 * between realms. Generated once (model + fallback), stored as WorldAtlas,
 * redrawn on request or when the companions being chatted with change.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, MapPin, MessageCircle, RefreshCw, X } from "lucide-react";
import { castKey, layoutAtlas } from "@/lib/worldMap/atlas";
import { generateAtlas, loadAtlasCast, loadSavedAtlas } from "@/lib/worldMap/generateAtlas";

const IMPORTANCE_R = { low: 10, medium: 12, high: 15, critical: 18 };

export default function CompanionAtlasMap({ focusCharacterIds = null }) {
  const [atlas, setAtlas] = useState(null);
  const [cast, setCast] = useState([]);
  const [status, setStatus] = useState("loading"); // loading | drawing | ready | empty | error
  const [selected, setSelected] = useState(null);

  const draw = useCallback(async (people, previous) => {
    setStatus("drawing");
    try {
      const saved = await generateAtlas(people, previous);
      setAtlas(saved);
      setStatus("ready");
    } catch (err) {
      console.warn("[atlas] could not save the map", err);
      setStatus(previous ? "ready" : "error");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [{ cast: people }, saved] = await Promise.all([loadAtlasCast(), loadSavedAtlas()]);
      if (!alive) return;
      setCast(people);
      if (!people.length) {
        setAtlas(saved);
        setStatus(saved ? "ready" : "empty");
        return;
      }
      setAtlas(saved);
      // First visit, or the people being chatted with changed: draw a new map.
      if (!saved || saved.cast_key !== castKey(people)) await draw(people, saved);
      else setStatus("ready");
    })().catch(() => alive && setStatus("error"));
    return () => {
      alive = false;
    };
  }, [draw]);

  const layout = useMemo(() => (atlas ? layoutAtlas({ realms: atlas.realms, companionIds: atlas.companionIds || [] }) : null), [atlas]);
  const people = useMemo(() => new Map(cast.map((c) => [c.id, c])), [cast]);
  const focus = focusCharacterIds?.length ? new Set(focusCharacterIds.map(String)) : null;
  const place = layout?.places.find((p) => p.key === selected) ?? null;

  if (status === "loading") {
    return <Panel><p className="font-mono text-xs text-primary/40 animate-pulse text-center py-16">Loading map…</p></Panel>;
  }
  if (status === "empty") {
    return (
      <Panel>
        <div className="text-center py-14 space-y-2">
          <MapPin className="w-8 h-8 text-primary/20 mx-auto" />
          <p className="font-mono text-xs text-primary/50 tracking-widest uppercase">No companions to map yet</p>
          <p className="font-mono text-[10px] text-primary/30">Chat with a companion and their world appears here.</p>
        </div>
      </Panel>
    );
  }

  return (
    <div className="space-y-3">
      <Panel>
        <div className="flex items-center justify-between mb-2">
          <p className="font-mono text-[10px] text-primary/50 tracking-widest uppercase">
            {layout ? `${layout.realms.length} realm${layout.realms.length === 1 ? "" : "s"} · ${layout.places.length} places` : "Charting…"}
          </p>
          <button
            type="button"
            disabled={status === "drawing" || !cast.length}
            onClick={() => draw(cast, atlas)}
            className="flex items-center gap-1.5 border border-primary/30 px-2.5 py-1.5 min-h-[36px] font-mono text-[10px] text-primary/80 tracking-widest uppercase disabled:opacity-40"
          >
            {status === "drawing" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {status === "drawing" ? "Charting" : "Redraw"}
          </button>
        </div>

        <div className="relative">
          {layout ? (
            <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="w-full h-auto block bg-[#03070d]" role="img" aria-label="World map of your companions">
              <defs>
                <pattern id="atlas-grid" width="50" height="50" patternUnits="userSpaceOnUse">
                  <path d="M50 0H0V50" fill="none" stroke="#38bdf8" strokeOpacity="0.07" strokeWidth="1" />
                </pattern>
                <radialGradient id="atlas-sea" cx="50%" cy="50%" r="70%">
                  <stop offset="0%" stopColor="#0b2236" />
                  <stop offset="100%" stopColor="#02060b" />
                </radialGradient>
                <filter id="atlas-glow" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="6" />
                </filter>
              </defs>
              <rect width={layout.width} height={layout.height} fill="url(#atlas-sea)" />
              <rect width={layout.width} height={layout.height} fill="url(#atlas-grid)" />

              {layout.rifts.map((d, i) => (
                <path key={`rift-${i}`} d={d} fill="none" stroke="#c084fc" strokeOpacity="0.6" strokeWidth="3" strokeDasharray="8 10" />
              ))}

              {layout.realms.map((r, i) => (
                <g key={`realm-${i}`}>
                  <path d={r.coast} fill={r.color} opacity="0.25" filter="url(#atlas-glow)" />
                  <path d={r.coast} fill={r.color} fillOpacity="0.12" stroke={r.color} strokeOpacity="0.8" strokeWidth="2" />
                  <path d={r.coast} fill="none" stroke={r.color} strokeOpacity="0.25" strokeWidth="1" transform={`translate(${r.cx} ${r.cy}) scale(0.88) translate(${-r.cx} ${-r.cy})`} />
                  <text x={r.cx} y={Math.max(22, r.labelY)} textAnchor="middle" className="font-mono" fontSize="34" letterSpacing="4" fontWeight="bold" fill={r.color} style={{ textTransform: "uppercase" }}>
                    {r.name}
                  </text>
                </g>
              ))}

              {layout.roads.map((d, i) => (
                <path key={`road-${i}`} d={d} fill="none" stroke="#e2e8f0" strokeOpacity="0.5" strokeWidth="2.5" strokeDasharray="3 6" />
              ))}

              {layout.places.map((p) => {
                const realm = layout.realms[p.realm];
                const dim = focus && !p.companions.some((id) => focus.has(id));
                const r = IMPORTANCE_R[p.importance] || 7.5;
                const home = p.kind === "home" || p.kind === "sanctum";
                return (
                  <g
                    key={p.key}
                    opacity={dim ? 0.3 : 1}
                    onClick={() => setSelected(p.key)}
                    style={{ cursor: "pointer" }}
                    role="button"
                    aria-label={p.name}
                  >
                    <circle cx={p.x} cy={p.y} r={r * 2.2} fill={realm.color} opacity="0.15" />
                    {home ? (
                      <rect x={p.x - r} y={p.y - r} width={r * 2} height={r * 2} transform={`rotate(45 ${p.x} ${p.y})`} fill="#03070d" stroke={realm.color} strokeWidth="3" />
                    ) : (
                      <circle cx={p.x} cy={p.y} r={r} fill="#03070d" stroke={realm.color} strokeWidth="3" />
                    )}
                    <circle cx={p.x} cy={p.y} r={r * 0.4} fill={realm.color} />
                    <text x={p.x} y={p.y + r + 30} textAnchor="middle" fontSize="28" fill="#e2e8f0" className="font-mono" style={{ paintOrder: "stroke", stroke: "#03070d", strokeWidth: 4 }}>
                      {p.name.length > 22 ? `${p.name.slice(0, 21)}…` : p.name}
                    </text>
                    {p.companions.length > 0 && (
                      <text x={p.x} y={p.y + r + 56} textAnchor="middle" fontSize="22" fill={realm.color} className="font-mono" style={{ paintOrder: "stroke", stroke: "#03070d", strokeWidth: 4 }}>
                        {p.companions.map((id) => people.get(id)?.name).filter(Boolean).join(" · ").slice(0, 32)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          ) : (
            <div className="aspect-[4/3] flex items-center justify-center">
              <p className="font-mono text-xs text-primary/40">{status === "error" ? "The map could not be drawn. Try Redraw." : "Charting your world…"}</p>
            </div>
          )}
          {status === "drawing" && layout && (
            <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
              <p className="font-mono text-xs text-primary tracking-widest uppercase animate-pulse">Charting your world…</p>
            </div>
          )}
        </div>
        <div className="flex items-center justify-center gap-4 mt-2 text-[9px] font-mono text-primary/50 uppercase tracking-wider">
          <span className="flex items-center gap-1.5"><span className="inline-block w-2 h-2 rotate-45 border border-primary" /> Home</span>
          <span className="flex items-center gap-1.5"><span className="inline-block w-2 h-2 rounded-full border border-primary" /> Place</span>
          <span className="flex items-center gap-1.5"><span className="inline-block w-4 border-t border-dashed border-purple-400" /> Rift lane</span>
        </div>
      </Panel>

      {place && (
        <div className="border border-primary/30 bg-primary/5 p-4 space-y-3 relative">
          <button type="button" aria-label="Close" onClick={() => setSelected(null)} className="absolute top-2 right-2 p-2 text-primary/50">
            <X className="w-4 h-4" />
          </button>
          <div>
            <p className="font-mono text-[9px] tracking-widest uppercase" style={{ color: layout.realms[place.realm].color }}>
              {layout.realms[place.realm].name} · {place.kind}
            </p>
            <h3 className="font-mono text-sm text-primary tracking-wider uppercase mt-0.5">{place.name}</h3>
          </div>
          {place.description && <p className="font-mono text-[11px] text-primary/70 leading-relaxed border-l-2 border-primary/20 pl-2">{place.description}</p>}
          {place.companions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {place.companions.map((id) => {
                const c = people.get(id);
                if (!c) return null;
                return (
                  <Link key={id} to={c.sessionId ? `/chat/${c.sessionId}` : "/chat"} className="flex items-center gap-2 border border-primary/30 px-2 py-1.5 min-h-[36px] font-mono text-[10px] text-primary">
                    {c.avatar ? <img src={c.avatar} alt="" className="w-6 h-6 object-cover" /> : <MessageCircle className="w-4 h-4" />}
                    Talk to {c.name}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Panel({ children }) {
  return <div className="border border-primary/20 bg-black/40 p-3">{children}</div>;
}

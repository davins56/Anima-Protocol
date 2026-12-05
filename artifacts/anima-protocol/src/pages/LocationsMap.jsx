import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { animaClient } from "@/api/animaClient";
import { ArrowLeft, MapPin, Eye } from "lucide-react";
import { Link } from "react-router-dom";
import InteractiveLocationsMap from "@/components/map/InteractiveLocationsMap";
import CompanionAtlasMap from "@/components/map/CompanionAtlasMap";

export default function LocationsMap() {
  const [searchParams] = useSearchParams();
  const sessionId = searchParams.get("session");
  const [sessions, setSessions] = useState([]);
  const [selectedSession, setSelectedSession] = useState(sessionId || "");
  const picked = sessions.find((s) => s.id === selectedSession);
  // Filtering by a chat highlights its companions on the map.
  const focusIds = picked
    ? [picked.character_id, ...(Array.isArray(picked.group_character_ids) ? picked.group_character_ids : [])].filter(Boolean).map(String)
    : null;

  useEffect(() => {
    animaClient.entities.ChatSession.list("-updated_date", 100)
      .then((rows) => setSessions(Array.isArray(rows) ? rows : []))
      .catch(() => setSessions([]));
  }, []);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-background scanline">
      {/* Header */}
      <div className="border-b border-primary/20 bg-black/60 backdrop-blur-md px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center gap-4">
          <Link to="/" className="text-primary/40 hover:text-primary transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="font-mono text-primary glow-text tracking-[0.2em] uppercase text-lg flex items-center gap-2">
              <MapPin className="w-5 h-5" />
              // Locations Map
            </h1>
            <p className="text-[10px] font-mono text-primary/30 tracking-widest uppercase mt-0.5">
              Interactive world discovery & lore
            </p>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto p-6 pb-24 lg:pb-6 space-y-6">
        {/* Session Filter */}
        <div className="space-y-2">
          <label className="block text-[9px] font-mono text-primary/40 tracking-widest uppercase">
            Filter by Session
          </label>
          <select
            value={selectedSession}
            onChange={(e) => setSelectedSession(e.target.value)}
            className="w-full bg-black/60 border border-primary/20 text-primary/70 font-mono text-sm px-3 py-2.5 focus:outline-none focus:border-primary/50 transition-colors"
          >
            <option value="">All Sessions</option>
            {sessions.map(s => (
              <option key={s.id} value={s.id}>
                {s.title || "Untitled"} ({s.messages?.length || 0} messages)
              </option>
            ))}
          </select>
        </div>

        {/* The world of the companions you chat with */}
        <CompanionAtlasMap focusCharacterIds={focusIds} />

        {/* Places that came up in your stories (only when there are some) */}
        <InteractiveLocationsMap sessionId={selectedSession || null} hideWhenEmpty />

        {/* Info Panel */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="border border-primary/15 bg-black/40 p-4 space-y-2">
            <div className="flex items-center gap-2 mb-2">
              <Eye className="w-4 h-4 text-primary/60" />
              <h3 className="font-mono text-sm text-primary/70 tracking-wider uppercase">How It Works</h3>
            </div>
            <ul className="space-y-1.5 text-[9px] font-mono text-primary/60 leading-relaxed list-disc list-inside">
              <li>The map is drawn from the companions you chat with: one realm per universe, with each companion's home</li>
              <li>It redraws itself when you start chatting with someone new, or tap Redraw</li>
              <li>Tap a place to read about it and jump into a chat</li>
              <li>Filter by session to highlight that chat's companions</li>
            </ul>
          </div>

          <div className="border border-primary/15 bg-black/40 p-4 space-y-2">
            <div className="flex items-center gap-2 mb-2">
              <MapPin className="w-4 h-4 text-primary/60" />
              <h3 className="font-mono text-sm text-primary/70 tracking-wider uppercase">Legend</h3>
            </div>
            <div className="space-y-1.5 text-[9px] font-mono">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: "#F87171" }} />
                <span className="text-primary/60">Critical - World-shaping location</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: "#FBBF24" }} />
                <span className="text-primary/60">High - Major location</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: "#34D399" }} />
                <span className="text-primary/60">Medium - Notable location</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: "#60A5FA" }} />
                <span className="text-primary/60">Low - Minor location</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
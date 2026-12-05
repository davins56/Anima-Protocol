import { useState, useEffect } from "react";
import { animaClient } from "@/api/animaClient";
import { ArrowLeft, BookOpen, Search, TrendingUp, Users, Lightbulb, Plus, X, Edit2, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";

const CATEGORIES = ["character_fact", "item", "location", "event", "relationship", "secret", "rule"];
const IMPORTANCE = ["low", "medium", "high", "critical"];
const EMPTY_FORM = { category: "event", subject: "", fact: "", importance: "medium", session_id: "" };

/** Everyone in a chat: the lead character plus any group cast. */
function sessionCast(s) {
  return [s?.character_id, ...(Array.isArray(s?.group_character_ids) ? s.group_character_ids : [])].filter(Boolean);
}

export default function GlobalWiki() {
  const [loreEntries, setLoreEntries] = useState([]);
  const [characterMemories, setCharacterMemories] = useState([]);
  const [characters, setCharacters] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterImportance, setFilterImportance] = useState("all");
  const [view, setView] = useState("entries"); // "entries", "themes", "characters"
  const [scope, setScope] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [editingEntry, setEditingEntry] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setLoading(true);
    const [lore, chars, animas, sess] = await Promise.all([
      animaClient.entities.WorldState.filter({ is_active: true }, "-created_date", 500).catch(() => []),
      animaClient.entities.Character.list("-created_date", 200).catch(() => []),
      animaClient.entities.Anima.list("-created_date", 20).catch(() => []),
      // Sessions are only used here as a title/id lookup for lore entries — skip
      // hydrating every session's full message history so the wiki loads fast.
      animaClient.entities.ChatSession.list("-updated_date", 200, { withMessages: false }).catch(() => [])
    ]);

    const people = [
      ...(animas || []).map((a) => ({ ...a, avatar_url: a.avatar_url || a.image_url, universe: a.universe || "Anima" })),
      ...(chars || []),
    ].filter((c) => c?.id && c?.name);
    setLoreEntries(lore || []);
    setCharacters(people);
    setSessions(sess || []);

    // Memories only for people actually chatted with (parallel, capped).
    const chatted = new Set();
    for (const s of sess || []) {
      for (const id of sessionCast(s)) chatted.add(id);
    }
    const withChats = people.filter((c) => chatted.has(c.id)).slice(0, 24);
    const batches = await Promise.all(
      withChats.map((char) =>
        animaClient.functions
          .invoke("characterMemory", { action: "get", character_id: char.id, include_live: true, include_conversations: true })
          .then((res) => (res?.data?.memories || []).map((m) => ({ ...m, character_id: char.id, character_name: char.name })))
          .catch(() => []),
      ),
    );
    const allMemories = batches.flat();
    setCharacterMemories(allMemories);
    setLoading(false);
  };

  // Aggregate themes from lore entries
  const extractThemes = () => {
    const themes = {};
    (loreEntries || []).forEach(entry => {
      const words = entry.fact?.toLowerCase().split(/\s+/) || [];
      words.forEach(word => {
        if (word.length > 5 && !["about", "their", "which", "where"].includes(word)) {
          themes[word] = (themes[word] || 0) + 1;
        }
      });
    });
    return Object.entries(themes)
      .filter(([_, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
  };

  // Each character's history: the chats they were in, the lore that names
  // them and what they remember of those conversations.
  const getCharacterHistories = () => {
    return characters
      .map((char) => {
        const name = char.name.toLowerCase();
        const lore = (loreEntries || []).filter(
          (e) =>
            e.character_id === char.id ||
            e.companion_name?.toLowerCase() === name ||
            e.subject?.toLowerCase().includes(name),
        );
        const loreSessions = new Set(lore.map((e) => e.session_id).filter(Boolean));
        const sessionAppearances = sessions.filter((s) => sessionCast(s).includes(char.id) || loreSessions.has(s.id));
        const memories = characterMemories.filter((m) => m.character_id === char.id);
        return {
          character: char,
          sessions: sessionAppearances,
          memories,
          totalMentions: lore.length,
          score: sessionAppearances.length * 3 + lore.length + memories.length,
        };
      })
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score);
  };

  const filteredLore = (loreEntries || []).filter(entry => {
    const categoryMatch = filterCategory === "all" || entry.category === filterCategory;
    const importanceMatch = filterImportance === "all" || entry.importance === filterImportance;
    const scopeMatch = scope === "all" || (scope === "global" ? !entry.session_id : entry.session_id === scope);
    const searchMatch = !search.trim() ||
      entry.subject?.toLowerCase().includes(search.toLowerCase()) ||
      entry.fact?.toLowerCase().includes(search.toLowerCase());
    return categoryMatch && importanceMatch && scopeMatch && searchMatch;
  });

  const openCreateForm = () => {
    setEditingEntry(null);
    setForm({ ...EMPTY_FORM, session_id: scope !== "all" && scope !== "global" ? scope : "" });
    setShowForm(true);
  };

  const openEditForm = (entry) => {
    setEditingEntry(entry);
    setForm({ category: entry.category || "event", subject: entry.subject || "", fact: entry.fact || "", importance: entry.importance || "medium", session_id: entry.session_id || "" });
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingEntry(null);
    setForm(EMPTY_FORM);
  };

  const saveEntry = async () => {
    if (!form.subject.trim() || !form.fact.trim()) return;
    setSaving(true);
    const payload = { category: form.category, subject: form.subject.trim(), fact: form.fact.trim(), importance: form.importance, session_id: form.session_id || undefined, is_active: true };
    if (editingEntry) await animaClient.entities.WorldState.update(editingEntry.id, payload);
    else await animaClient.entities.WorldState.create(payload);
    closeForm();
    await loadData();
    setSaving(false);
  };

  const archiveEntry = async (entry) => {
    await animaClient.entities.WorldState.update(entry.id, { is_active: false });
    setLoreEntries((current) => current.filter((item) => item.id !== entry.id));
  };

  const themes = extractThemes();
  const characterHistories = getCharacterHistories();

  const categoryMeta = {
    character_fact: { label: "Character", color: "text-cyan-400", icon: "👤" },
    item: { label: "Item", color: "text-yellow-400", icon: "⚔️" },
    location: { label: "Location", color: "text-green-400", icon: "📍" },
    event: { label: "Event", color: "text-purple-400", icon: "⚡" },
    relationship: { label: "Bond", color: "text-rose-400", icon: "💞" },
    secret: { label: "Secret", color: "text-red-400", icon: "🔐" },
    rule: { label: "Rule", color: "text-blue-400", icon: "📜" }
  };

  const importanceColors = {
    low: "text-primary/30",
    medium: "text-primary/60",
    high: "text-yellow-400",
    critical: "text-red-400"
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-background scanline">
      {/* Header */}
      <div className="border-b border-primary/20 bg-black/60 backdrop-blur-md px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link to="/" className="text-primary/40 hover:text-primary transition-colors">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="font-mono text-primary glow-text tracking-[0.2em] uppercase text-lg flex items-center gap-2">
                <BookOpen className="w-5 h-5" />
                // Global Wiki
              </h1>
              <p className="text-[10px] font-mono text-primary/30 tracking-widest uppercase mt-0.5">
                {(loreEntries || []).length} facts • {characterHistories.length} characters
              </p>
            </div>
          </div>

          {/* View Toggle */}
          <div className="flex gap-2">
            <button
              onClick={() => setView("entries")}
              className={`px-4 py-2 border font-mono text-[10px] tracking-widest uppercase transition-all ${
                view === "entries"
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-primary/15 text-primary/30 hover:border-primary/40"
              }`}
            >
              Entries
            </button>
            <button
              onClick={() => setView("themes")}
              className={`px-4 py-2 border font-mono text-[10px] tracking-widest uppercase transition-all ${
                view === "themes"
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-primary/15 text-primary/30 hover:border-primary/40"
              }`}
            >
              Themes
            </button>
            <button
              onClick={() => setView("characters")}
              className={`px-4 py-2 border font-mono text-[10px] tracking-widest uppercase transition-all ${
                view === "characters"
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-primary/15 text-primary/30 hover:border-primary/40"
              }`}
            >
              Histories
            </button>
          </div>
          <button onClick={openCreateForm} title="Add lore entry" className="flex items-center gap-2 px-3 py-2 border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 font-mono text-[9px] tracking-widest uppercase transition-colors">
            <Plus className="w-3.5 h-3.5" />
            Add lore
          </button>
        </div>
      </div>

      <div className="max-w-6xl mx-auto p-6 pb-24 lg:pb-6 space-y-6">
        {/* ────── ENTRIES VIEW ────── */}
        {view === "entries" && (
          <>
            {/* Filters */}
            <div className="space-y-3">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-primary/30" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search entries..."
                  className="w-full bg-black/60 border border-primary/20 text-primary/80 placeholder-primary/20 font-mono text-sm pl-10 pr-4 py-2.5 focus:outline-none focus:border-primary/50 transition-colors"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  className="bg-black/60 border border-primary/20 text-primary/70 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
                >
                  <option value="all">All Worlds</option>
                  <option value="global">Global Lore</option>
                  {sessions.map(session => (
                    <option key={session.id} value={session.id}>{session.title || "Untitled world"}</option>
                  ))}
                </select>
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="bg-black/60 border border-primary/20 text-primary/70 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
                >
                  <option value="all">All Categories</option>
                  {CATEGORIES.map(cat => (
                    <option key={cat} value={cat}>{categoryMeta[cat]?.label || cat}</option>
                  ))}
                </select>

                <select
                  value={filterImportance}
                  onChange={(e) => setFilterImportance(e.target.value)}
                  className="bg-black/60 border border-primary/20 text-primary/70 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
                >
                  <option value="all">All Importance</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>

            {/* Entries Grid */}
            {loading ? (
              <div className="text-center py-12 font-mono text-primary/30 animate-pulse">Loading wiki...</div>
            ) : filteredLore.length === 0 ? (
              <div className="text-center py-12">
                <BookOpen className="w-8 h-8 text-primary/10 mx-auto mb-3" />
                <p className="font-mono text-primary/20 text-sm">No entries found</p>
              </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredLore.map(entry => {
                  const meta = categoryMeta[entry.category];
                  const sessionTitle = sessions.find(s => s.id === entry.session_id)?.title || "Global";
                  return (
                    <div
                      key={entry.id}
                      className="border border-primary/15 bg-black/40 p-3 space-y-2 hover:border-primary/30 transition-all"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <h3 className="font-mono text-[10px] text-primary/80 tracking-wider uppercase mb-0.5">
                            {entry.subject}
                          </h3>
                          <p className="text-[9px] font-mono text-primary/40">{meta?.label}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <span className={`font-mono text-[8px] tracking-widest uppercase ${importanceColors[entry.importance]}`}>{entry.importance}</span>
                          <button onClick={() => openEditForm(entry)} title="Edit lore entry" className="p-1 text-primary/30 hover:text-primary"><Edit2 className="w-3 h-3" /></button>
                          <button onClick={() => archiveEntry(entry)} title="Archive lore entry" className="p-1 text-primary/30 hover:text-red-400"><Trash2 className="w-3 h-3" /></button>
                        </div>
                      </div>
                      <p className="text-[10px] font-mono text-primary/60 leading-relaxed line-clamp-3">
                        {entry.fact}
                      </p>
                      <div className="text-[8px] font-mono text-primary/25 border-t border-primary/10 pt-2">
                        from {sessionTitle}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ────── THEMES VIEW ────── */}
        {view === "themes" && (
          <>
            <div className="flex items-center gap-2 mb-4">
              <Lightbulb className="w-5 h-5 text-primary/60" />
              <h2 className="font-mono text-sm text-primary/70 tracking-wider uppercase">Recurring Themes</h2>
            </div>

            {loading ? (
              <div className="text-center py-12 font-mono text-primary/30 animate-pulse">Analyzing themes...</div>
            ) : themes.length === 0 ? (
              <div className="text-center py-12">
                <Lightbulb className="w-8 h-8 text-primary/10 mx-auto mb-3" />
                <p className="font-mono text-primary/20 text-sm">No recurring themes</p>
              </div>
            ) : (
              <div className="space-y-3">
                {themes.map(([theme, count]) => (
                  <div key={theme} className="border border-primary/15 bg-black/40 p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-mono text-[10px] text-primary/80 tracking-wider uppercase">{theme}</span>
                      <div className="flex items-center gap-2">
                        <TrendingUp className="w-3 h-3 text-primary/50" />
                        <span className="font-mono text-[9px] text-primary/60">{count} mentions</span>
                      </div>
                    </div>
                    <div className="w-full bg-black/60 border border-primary/10 h-2">
                      <div
                        className="bg-primary/40 h-full transition-all"
                        style={{ width: `${(count / Math.max(...themes.map(t => t[1]))) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ────── CHARACTER HISTORIES VIEW ────── */}
        {view === "characters" && (
          <>
            <div className="flex items-center gap-2 mb-4">
              <Users className="w-5 h-5 text-primary/60" />
              <h2 className="font-mono text-sm text-primary/70 tracking-wider uppercase">Character Histories Across Sessions</h2>
            </div>

            {loading ? (
              <div className="text-center py-12 font-mono text-primary/30 animate-pulse">Loading histories...</div>
            ) : characterHistories.length === 0 ? (
              <div className="text-center py-12">
                <Users className="w-8 h-8 text-primary/10 mx-auto mb-3" />
                <p className="font-mono text-primary/20 text-sm">No character histories</p>
              </div>
            ) : (
              <div className="space-y-4">
                {characterHistories.map(history => (
                  <div key={history.character.id} className="border border-primary/20 bg-primary/5 p-4 space-y-3">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-3">
                        {history.character.avatar_url && (
                          <img
                            src={history.character.avatar_url}
                            alt={history.character.name}
                            className="w-10 h-10 border border-primary/30 object-cover"
                          />
                        )}
                        <div>
                          <h3 className="font-mono text-sm text-primary tracking-wider uppercase">
                            {history.character.name}
                          </h3>
                          {history.character.universe && (
                            <p className="text-[9px] font-mono text-primary/40">{history.character.universe}</p>
                          )}
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-[10px] text-primary/60">{history.totalMentions} mentions</p>
                        <p className="font-mono text-[9px] text-primary/40">{history.sessions.length} sessions</p>
                      </div>
                    </div>

                    {/* Sessions this character appeared in */}
                    {history.sessions.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-[9px] font-mono text-primary/40 tracking-widest uppercase">Sessions</p>
                        <div className="flex flex-wrap gap-1">
                          {history.sessions.slice(0, 5).map(session => (
                            <Link
                              key={session.id}
                              to={`/chat/${session.id}`}
                              className="px-2 py-1 bg-black/40 border border-primary/15 text-[8px] font-mono text-primary/60 tracking-wider uppercase hover:text-primary"
                            >
                              {session.title?.slice(0, 18) || "Untitled"}
                            </Link>
                          ))}
                          {history.sessions.length > 5 && (
                            <span className="px-2 py-1 bg-black/40 border border-primary/15 text-[8px] font-mono text-primary/50">
                              +{history.sessions.length - 5} more
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Shared memories */}
                    {history.memories.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-[9px] font-mono text-primary/40 tracking-widest uppercase">Key Memories</p>
                        <div className="space-y-1">
                          {history.memories.slice(0, 3).map((mem, idx) => (
                            <div key={idx} className="text-[9px] font-mono text-primary/60 border-l-2 border-primary/20 pl-2 py-0.5">
                              {mem.fact}
                            </div>
                          ))}
                          {history.memories.length > 3 && (
                            <p className="text-[8px] font-mono text-primary/30">+{history.memories.length - 3} more memories</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg bg-background border border-primary/30 shadow-2xl">
            <div className="flex items-center justify-between p-5 border-b border-primary/20">
              <h2 className="font-mono text-primary tracking-[0.2em] uppercase text-sm">{editingEntry ? "// Edit world entry" : "// Add world entry"}</h2>
              <button onClick={closeForm} title="Close" className="text-primary/40 hover:text-primary"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <select value={form.category} onChange={(e) => setForm((current) => ({ ...current, category: e.target.value }))} className="bg-black/60 border border-primary/20 text-primary/70 font-mono text-xs px-3 py-2">
                  {CATEGORIES.map(category => <option key={category} value={category}>{category.replace("_", " ")}</option>)}
                </select>
                <select value={form.importance} onChange={(e) => setForm((current) => ({ ...current, importance: e.target.value }))} className="bg-black/60 border border-primary/20 text-primary/70 font-mono text-xs px-3 py-2">
                  {IMPORTANCE.map(importance => <option key={importance} value={importance}>{importance}</option>)}
                </select>
              </div>
              <select value={form.session_id} onChange={(e) => setForm((current) => ({ ...current, session_id: e.target.value }))} className="w-full bg-black/60 border border-primary/20 text-primary/70 font-mono text-xs px-3 py-2">
                <option value="">Global lore</option>
                {sessions.map(session => <option key={session.id} value={session.id}>{session.title || "Untitled world"}</option>)}
              </select>
              <input value={form.subject} onChange={(e) => setForm((current) => ({ ...current, subject: e.target.value }))} placeholder="Subject, place, faction, rule..." className="w-full bg-black/60 border border-primary/20 text-primary/80 placeholder-primary/20 font-mono text-sm px-3 py-2" />
              <textarea value={form.fact} onChange={(e) => setForm((current) => ({ ...current, fact: e.target.value }))} placeholder="Describe what is true in this world..." rows={4} className="w-full bg-black/60 border border-primary/20 text-primary/80 placeholder-primary/20 font-mono text-sm px-3 py-2 resize-none" />
            </div>
            <div className="flex justify-end gap-3 p-5 border-t border-primary/20">
              <button onClick={closeForm} className="px-4 py-2 border border-primary/20 text-primary/50 font-mono text-xs uppercase">Cancel</button>
              <button onClick={saveEntry} disabled={saving || !form.subject.trim() || !form.fact.trim()} className="px-4 py-2 border border-primary/50 bg-primary/10 text-primary disabled:opacity-30 font-mono text-xs uppercase">{saving ? "Saving..." : editingEntry ? "Update" : "Create"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
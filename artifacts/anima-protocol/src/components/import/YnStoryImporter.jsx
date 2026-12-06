import { useEffect, useMemo, useState } from "react";
import { Upload, X, Loader, ArrowLeft, Users } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { animaClient } from "@/api/animaClient";
import { upsertCharacters } from "@/lib/seedCharacters";
import {
  buildImportedSession,
  guessUserSpeaker,
  matchCharacter,
  parseYnTranscript,
} from "@/lib/ynTranscript";

/**
 * Bring a Y/n (Emittance) story into Anima and keep playing it here.
 *
 * Y/n has no export button or public API, so this rebuilds the chat from
 * the conversation itself: paste the messages, or upload a .txt/.md/.json.
 * The user says which speaker they are, each other speaker is matched to an
 * existing Anima character or created, and the whole thread becomes a real
 * group (or solo) chat — every line keeps its speaker, so the Scene Mind and
 * each character's memory see who said what.
 */
const IMPORT_BATCH = 400;

export default function YnStoryImporter({ onClose }) {
  const navigate = useNavigate();
  const [step, setStep] = useState("source");
  const [mode, setMode] = useState("paste");
  const [content, setContent] = useState("");
  const [parsed, setParsed] = useState(null);
  const [roster, setRoster] = useState([]);
  const [userSpeaker, setUserSpeaker] = useState("");
  const [mapping, setMapping] = useState({});
  const [title, setTitle] = useState("");
  const [universe, setUniverse] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    animaClient.entities.Character.list("-created_date", 1000)
      .then((rows) => alive && setRoster(Array.isArray(rows) ? rows : []))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      setContent(String(event.target.result || ""));
      setError("");
    };
    reader.onerror = () => setError("Could not read that file");
    reader.readAsText(file);
  };

  const handleRead = () => {
    const result = parseYnTranscript(content);
    if (!result.messages.length) {
      setError("No messages found. Each line should start with the speaker's name, like “Toph: …”.");
      return;
    }
    if (!result.cast.length) {
      setError("Only narration was found — no speakers to bring over.");
      return;
    }
    const you = guessUserSpeaker(result);
    const nextMapping = {};
    for (const name of result.cast) {
      nextMapping[name] = matchCharacter(name, roster)?.id || null;
    }
    setParsed(result);
    setProgress(null);
    setUserSpeaker(you);
    setMapping(nextMapping);
    setTitle(result.title || "");
    setError("");
    setStep("review");
  };

  const cast = useMemo(
    () => (parsed?.cast || []).filter((name) => name !== userSpeaker),
    [parsed, userSpeaker],
  );

  // A long chat goes up in pieces; if one piece fails, Import resumes from
  // there instead of creating a second copy of the chat.
  const [progress, setProgress] = useState(null); // { sessionId, messages, sent }

  const handleImport = async () => {
    if (!parsed) return;
    if (!cast.length && !progress) {
      setError("Pick which speaker is you — everyone else becomes a character.");
      return;
    }
    setLoading(true);
    setError("");
    let job = progress;
    try {
      if (!job) {
        const built = buildImportedSession({ parsed, userSpeaker, mapping, roster, title, universe });

        // Create the characters that don't exist yet, then follow any id the
        // store assigned so messages point at the saved rows.
        let idMap = {};
        if (built.newCharacters.length) {
          const result = await upsertCharacters(built.newCharacters, { skipExistingLookup: true });
          idMap = result?.idMap || {};
        }
        const remap = (id) => (id && idMap[id]) || id;
        const { messages, ...session } = built.session;
        if (session.group_character_ids) {
          session.group_character_ids = session.group_character_ids.map(remap);
        }
        if (session.character_id) session.character_id = remap(session.character_id);

        // The session is created empty; the history follows in batches.
        const created = await animaClient.entities.ChatSession.create(session);
        if (!created?.id) throw new Error("The chat could not be saved");
        job = {
          sessionId: created.id,
          messages: messages.map((m) => (m.character_id ? { ...m, character_id: remap(m.character_id) } : m)),
          sent: 0,
        };
        setProgress(job);
      }

      while (job.sent < job.messages.length) {
        const chunk = job.messages.slice(job.sent, job.sent + IMPORT_BATCH);
        await animaClient.messages.appendBatch(job.sessionId, chunk);
        job = { ...job, sent: job.sent + chunk.length };
        setProgress(job);
      }

      navigate(`/chat/${job.sessionId}`);
      onClose?.();
    } catch (err) {
      console.error("[Anima] Y/n import failed:", err);
      const base = err?.message || "Import failed";
      setError(
        progress || job
          ? `${base} Tap Import again to continue — nothing already saved will be duplicated.`
          : base,
      );
    } finally {
      setLoading(false);
    }
  };

  const tab = (value, label) => (
    <button
      onClick={() => {
        setMode(value);
        setError("");
      }}
      className={`flex-1 py-3 font-mono tracking-widest uppercase transition-all ${
        mode === value
          ? "bg-primary/10 text-primary border-b-2 border-primary"
          : "text-primary/30 hover:text-primary/60 border-b-2 border-transparent"
      }`}
    >
      {label}
    </button>
  );

  const counts = useMemo(() => {
    const map = new Map();
    for (const m of parsed?.messages || []) map.set(m.speaker, (map.get(m.speaker) || 0) + 1);
    return map;
  }, [parsed]);

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
      style={{
        paddingTop: "max(0.75rem, env(safe-area-inset-top))",
        paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
      }}
    >
      <div className="w-full max-w-2xl h-full sm:h-[90vh] max-h-[100dvh] bg-background border border-primary/30 hud-corner glow-border flex flex-col">
        <div className="flex items-center justify-between p-3 sm:p-6 border-b border-primary/20 flex-shrink-0">
          <div className="flex items-center gap-3">
            {step === "review" && (
              <button
                onClick={() => setStep("source")}
                className="text-primary/40 hover:text-primary transition-colors"
                aria-label="Back"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div>
              <h2 className="font-mono text-primary glow-text tracking-[0.2em] uppercase text-lg">
                // Import from Y/n
              </h2>
              <p className="text-[10px] font-mono text-primary/30 mt-1 tracking-widest uppercase">
                {step === "source"
                  ? "Paste or upload the conversation — every line keeps its speaker"
                  : `${parsed?.messages.length || 0} messages · ${parsed?.cast.length || 0} speakers`}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-primary/30 hover:text-primary transition-colors" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {step === "source" ? (
          <>
            <div className="flex border-b border-primary/20 text-[10px] sm:text-xs">
              {tab("paste", "Paste Text")}
              {tab("upload", "Upload File")}
            </div>
            <div className="flex-1 overflow-y-auto p-3 sm:p-6 min-h-0">
              {mode === "paste" ? (
                <textarea
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setError("");
                  }}
                  placeholder={"Toph: I can't see the statues, Snoozles.\nSokka: That's not the point!\nYou: I touch the statue anyway.\n\nOne message per speaker line. Lines without a name continue the message above."}
                  className="w-full h-full bg-black/60 border border-primary/20 text-primary/80 placeholder-primary/20 font-mono text-sm px-4 py-3 resize-none focus:outline-none focus:border-primary/50 focus:bg-primary/5 transition-colors"
                />
              ) : (
                <div className="flex flex-col items-center justify-center h-full gap-4">
                  <div className="w-16 h-16 border-2 border-primary/30 border-dashed rounded flex items-center justify-center">
                    <Upload className="w-6 h-6 text-primary/40" />
                  </div>
                  <label className="cursor-pointer">
                    <span className="font-mono text-primary/80 tracking-wider uppercase hover:text-primary transition-colors">
                      Choose File
                    </span>
                    <input type="file" accept=".txt,.md,.json" onChange={handleFileUpload} className="hidden" />
                  </label>
                  <p className="text-[10px] font-mono text-primary/30 tracking-widest text-center">
                    .txt or .md transcript, or .json rows with a name and text
                  </p>
                  {content && (
                    <p className="text-[9px] font-mono text-green-400/60 tracking-widest mt-4">
                      ✓ File loaded ({Math.max(1, Math.round(content.length / 1024))}KB)
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-3 sm:p-6 min-h-0 space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="font-mono text-[10px] text-primary/50 tracking-widest uppercase">Chat title</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Avatar: Seven Havens"
                  className="mt-1 w-full bg-black/60 border border-primary/20 text-primary/80 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
                />
              </label>
              <label className="block">
                <span className="font-mono text-[10px] text-primary/50 tracking-widest uppercase">Universe (new characters)</span>
                <input
                  value={universe}
                  onChange={(e) => setUniverse(e.target.value)}
                  placeholder="Avatar"
                  className="mt-1 w-full bg-black/60 border border-primary/20 text-primary/80 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
                />
              </label>
            </div>

            <label className="block">
              <span className="font-mono text-[10px] text-primary/50 tracking-widest uppercase">Which speaker is you?</span>
              <select
                value={userSpeaker}
                onChange={(e) => setUserSpeaker(e.target.value)}
                className="mt-1 w-full bg-black/60 border border-primary/20 text-primary/80 font-mono text-sm px-3 py-2 focus:outline-none focus:border-primary/50"
              >
                <option value="">None of these (narration only)</option>
                {(parsed?.cast || []).map((name) => (
                  <option key={name} value={name}>
                    {name} ({counts.get(name) || 0})
                  </option>
                ))}
              </select>
            </label>

            <div>
              <p className="font-mono text-[10px] text-primary/50 tracking-widest uppercase flex items-center gap-2">
                <Users className="w-3.5 h-3.5" /> Characters
              </p>
              <div className="mt-2 space-y-2">
                {cast.map((name) => (
                  <div key={name} className="flex items-center gap-3 border border-primary/15 bg-card px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-sm text-primary/80 truncate">{name}</p>
                      <p className="font-mono text-[9px] text-primary/30 tracking-widest uppercase">
                        {counts.get(name) || 0} lines
                      </p>
                    </div>
                    <select
                      value={mapping[name] || ""}
                      onChange={(e) => setMapping((prev) => ({ ...prev, [name]: e.target.value || null }))}
                      className="max-w-[55%] bg-black/60 border border-primary/20 text-primary/80 font-mono text-xs px-2 py-1.5 focus:outline-none focus:border-primary/50"
                    >
                      <option value="">Create new character</option>
                      {roster.map((c) => (
                        <option key={c.id} value={c.id}>
                          Use {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <p className="mt-2 font-mono text-[9px] text-primary/30 leading-relaxed">
                {cast.length > 1
                  ? "Imports as a group chat. The Scene Mind will let them talk to each other, not just to you."
                  : "Imports as a one-on-one chat."}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="px-6 py-3 bg-red-900/20 border-t border-red-900/30">
            <p className="font-mono text-[10px] text-red-400 tracking-widest">✗ {error}</p>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 p-3 sm:p-6 border-t border-primary/20 bg-black/60 flex-shrink-0">
          <button
            onClick={onClose}
            className="px-6 py-2 border border-primary/20 text-primary/40 hover:text-primary hover:border-primary/40 font-mono text-xs tracking-widest uppercase transition-all"
          >
            Cancel
          </button>
          {step === "source" ? (
            <button
              onClick={handleRead}
              disabled={!content.trim()}
              className="px-6 py-2 bg-primary/10 border border-primary/40 text-primary hover:bg-primary/20 disabled:opacity-30 disabled:cursor-not-allowed font-mono text-xs tracking-widest uppercase transition-all hud-corner glow-border"
            >
              Read Transcript
            </button>
          ) : (
            <button
              onClick={handleImport}
              disabled={loading || !cast.length}
              className="flex items-center gap-2 px-6 py-2 bg-primary/10 border border-primary/40 text-primary hover:bg-primary/20 disabled:opacity-30 disabled:cursor-not-allowed font-mono text-xs tracking-widest uppercase transition-all hud-corner glow-border"
            >
              {loading ? (
                <>
                  <Loader className="w-3 h-3 animate-spin" />
                  {progress
                    ? `Saving ${progress.sent.toLocaleString()} / ${progress.messages.length.toLocaleString()}`
                    : "Importing..."}
                </>
              ) : progress ? (
                "Continue Import"
              ) : (
                "Import & Continue"
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

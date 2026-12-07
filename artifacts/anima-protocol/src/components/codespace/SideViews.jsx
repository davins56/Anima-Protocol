import { useMemo, useState } from "react";
import { Bug, Play, Wrench } from "lucide-react";
import { groupMatches, searchFiles } from "@/lib/codespace/workspaceSearch";

const HEAD = "px-3 py-2 border-b border-primary/10 font-mono text-[10px] tracking-[0.25em] uppercase text-primary/60";

export function SearchView({ files, onOpen }) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const result = useMemo(() => searchFiles(files, query, { caseSensitive }), [files, query, caseSensitive]);
  const groups = groupMatches(result.matches);
  return (
    <div className="flex flex-col h-full bg-[#090912] border-r border-primary/15" data-testid="search-view">
      <div className={HEAD}>// Search</div>
      <div className="p-2 flex items-center gap-1">
        <input
          aria-label="Search files"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find in files"
          className="flex-1 min-w-0 bg-black/50 border border-primary/20 px-2 py-1 font-mono text-[11px] text-primary focus:outline-none focus:border-cyan-500"
        />
        <button
          type="button"
          aria-pressed={caseSensitive}
          title="Match case"
          aria-label="Match case"
          onClick={() => setCaseSensitive((v) => !v)}
          className={`px-1.5 py-1 border font-mono text-[10px] ${caseSensitive ? "border-cyan-400 text-cyan-300" : "border-primary/20 text-primary/50"}`}
        >
          Aa
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 font-mono text-[11px]">
        {query.trim() && result.matches.length === 0 && <p className="text-primary/40 px-1">No results.</p>}
        {query.trim() && result.matches.length > 0 && (
          <p className="text-primary/40 px-1 pb-1">
            {result.matches.length}{result.truncated ? "+" : ""} results in {groups.length} files
          </p>
        )}
        {groups.map((g) => (
          <div key={g.path} className="mb-1">
            <div className="text-primary/70 truncate px-1">{g.path}</div>
            {g.items.map((m) => (
              <button
                key={`${m.path}:${m.line}`}
                type="button"
                onClick={() => onOpen(m.path)}
                className="w-full text-left flex gap-2 px-2 py-0.5 text-primary/55 hover:bg-primary/10 hover:text-primary"
              >
                <span className="text-primary/30 w-8 text-right flex-shrink-0">{m.line}</span>
                <span className="truncate">{m.text}</span>
              </button>
            ))}
          </div>
        ))}
        {result.skipped > 0 && (
          <p className="text-amber-300/70 px-1 pt-1">
            {result.skipped} files from the live host tree aren&apos;t loaded yet. Open them to include them.
          </p>
        )}
      </div>
    </div>
  );
}

const KIND_STYLE = { added: "text-emerald-300", modified: "text-amber-300", deleted: "text-red-400" };
const KIND_LETTER = { added: "A", modified: "M", deleted: "D" };

export function SourceControlView({ changes, onOpen, onShowDiff }) {
  return (
    <div className="flex flex-col h-full bg-[#090912] border-r border-primary/15" data-testid="scm-view">
      <div className={HEAD}>// Source Control</div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 font-mono text-[11px]">
        {changes.length === 0 ? (
          <p className="text-primary/40 px-1">No changes since this workspace was pulled or imported.</p>
        ) : (
          changes.map((c) => (
            <button
              key={c.path}
              type="button"
              onClick={() => (c.kind === "deleted" ? onShowDiff?.() : onOpen(c.path))}
              className="w-full flex items-center gap-2 px-2 py-0.5 text-left text-primary/70 hover:bg-primary/10"
            >
              <span className="flex-1 truncate">{c.path}</span>
              <span className={`${KIND_STYLE[c.kind]} font-bold`} title={c.kind}>{KIND_LETTER[c.kind]}</span>
            </button>
          ))
        )}
        <p className="text-primary/30 px-1 pt-3 leading-relaxed">
          Changes stay in this workspace. Pushing to GitHub isn&apos;t available yet.
        </p>
      </div>
    </div>
  );
}

export function RunView({ lastRun, busy, running, onRun, onRepair, onTroubleshoot, activePath }) {
  return (
    <div className="flex flex-col h-full bg-[#090912] border-r border-primary/15" data-testid="run-view">
      <div className={HEAD}>// Run and Debug</div>
      <div className="p-2 space-y-2 font-mono text-[11px]">
        <button
          type="button"
          onClick={onRun}
          disabled={busy || running || !activePath}
          className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 border border-primary/40 text-primary hover:bg-primary/10 disabled:opacity-40"
        >
          <Play className="w-3.5 h-3.5" /> Run {activePath || "active file"}
        </button>
        <button
          type="button"
          onClick={onTroubleshoot}
          disabled={busy || running}
          className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/10 disabled:opacity-40"
        >
          <Bug className="w-3.5 h-3.5" /> Debug and troubleshoot
        </button>
        <div className="pt-2 border-t border-primary/10">
          <p className="text-primary/50 uppercase tracking-[0.15em] text-[10px] pb-1">Last run</p>
          {!lastRun ? (
            <p className="text-primary/35">Nothing has run yet.</p>
          ) : lastRun.ok ? (
            <p className="text-emerald-300">{lastRun.path} ran without errors.</p>
          ) : (
            <>
              <p className="text-red-400">{lastRun.path} failed.</p>
              <ul className="text-primary/60 list-disc pl-4 mt-1 space-y-0.5">
                {(lastRun.errors || []).slice(0, 5).map((e, i) => <li key={i} className="break-words">{e}</li>)}
              </ul>
              <button
                type="button"
                onClick={onRepair}
                disabled={busy || running}
                className="mt-2 w-full flex items-center justify-center gap-1.5 px-2 py-1.5 border border-amber-400/50 text-amber-300 hover:bg-amber-400/10 disabled:opacity-40"
              >
                <Wrench className="w-3.5 h-3.5" /> Have the companion repair it
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

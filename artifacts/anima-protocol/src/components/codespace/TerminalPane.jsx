import { useEffect, useRef, useState } from "react";
import { Terminal as TerminalIcon, Trash2 } from "lucide-react";

const LEVEL_COLORS = {
  log: "text-primary/80",
  info: "text-cyan-300/80",
  warn: "text-amber-400/90",
  error: "text-red-400/90",
  cmd: "text-emerald-300",
};

// An interactive prompt over the virtual workspace. The person types their own
// commands here, so no approval is needed; the agent's commands go through the
// approval card in the agent panel instead.
export default function TerminalPane({ lines, onCommand, onClear }) {
  const [value, setValue] = useState("");
  const [history, setHistory] = useState([]);
  const [cursor, setCursor] = useState(-1);
  const endRef = useRef(null);

  useEffect(() => {
    const el = endRef.current;
    if (typeof el?.scrollIntoView === "function") el.scrollIntoView({ block: "end" });
  }, [lines]);

  const submit = () => {
    const cmd = value.trim();
    if (!cmd) return;
    setHistory((h) => [...h, cmd].slice(-50));
    setCursor(-1);
    setValue("");
    onCommand(cmd);
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "ArrowUp" && history.length) {
      e.preventDefault();
      const next = cursor === -1 ? history.length - 1 : Math.max(0, cursor - 1);
      setCursor(next);
      setValue(history[next]);
    } else if (e.key === "ArrowDown" && cursor !== -1) {
      e.preventDefault();
      const next = cursor + 1;
      if (next >= history.length) {
        setCursor(-1);
        setValue("");
      } else {
        setCursor(next);
        setValue(history[next]);
      }
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#06060d]" data-testid="terminal-pane">
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#090912] border-b border-primary/15">
        <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.2em] uppercase text-primary/60">
          <TerminalIcon className="w-3 h-3" /> Terminal · workspace only
        </span>
        <button onClick={onClear} className="text-primary/40 hover:text-primary transition-colors" title="Clear terminal" aria-label="Clear terminal">
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
      <div role="log" aria-live="polite" aria-atomic="false" className="flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
        {lines.length === 0 && (
          <p className="text-primary/30">// type help. This is a safe workspace terminal, not your computer.</p>
        )}
        {lines.map((l, i) => (
          <div key={i} className={`whitespace-pre-wrap break-words ${LEVEL_COLORS[l.level] || LEVEL_COLORS.log}`}>
            {l.text}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="flex items-center gap-2 px-2 py-1.5 border-t border-primary/15 bg-[#090912]">
        <span className="font-mono text-[11px] text-emerald-300 select-none">$</span>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Terminal command"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="ls, cat, grep, diff, run…"
          className="flex-1 bg-transparent font-mono text-[11px] text-primary/90 placeholder:text-primary/25 focus:outline-none"
        />
      </div>
    </div>
  );
}

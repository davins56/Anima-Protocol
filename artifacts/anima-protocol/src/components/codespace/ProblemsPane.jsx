import { AlertTriangle, OctagonAlert, Info } from "lucide-react";

const ICON = { high: OctagonAlert, medium: AlertTriangle, low: Info };
const COLOR = { high: "text-red-400", medium: "text-amber-300", low: "text-cyan-300" };

// Problems panel: the safety scanner's findings for the active file, plus
// errors from the last run. Mirrors VS Code's Problems tab.
export default function ProblemsPane({ findings = [], runErrors = [], path }) {
  const total = findings.length + runErrors.length;
  return (
    <div className="h-full overflow-y-auto bg-[#06060d] p-2 font-mono text-[11px]" data-testid="problems-pane">
      {total === 0 && <p className="text-primary/30">// No problems detected{path ? ` in ${path}` : ""}</p>}
      {findings.map((f, i) => {
        const Icon = ICON[f.severity] || Info;
        return (
          <div key={`f${i}`} className="flex items-start gap-2 py-0.5">
            <Icon aria-hidden="true" className={`w-3.5 h-3.5 mt-0.5 flex-shrink-0 ${COLOR[f.severity] || COLOR.low}`} />
            <span className="sr-only">{f.severity || "low"} severity:</span>
            <span className="text-primary/75">{f.label}</span>
            {f.line ? <span className="text-primary/30">{path}:{f.line}</span> : null}
          </div>
        );
      })}
      {runErrors.map((e, i) => (
        <div key={`r${i}`} className="flex items-start gap-2 py-0.5">
          <OctagonAlert aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-red-400" />
          <span className="sr-only">Run error:</span>
          <span className="text-primary/75 break-words">{e}</span>
        </div>
      ))}
    </div>
  );
}

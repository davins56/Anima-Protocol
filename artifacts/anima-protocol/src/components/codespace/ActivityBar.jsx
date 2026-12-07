import { Files, Search, GitBranch, Play } from "lucide-react";

const ICONS = { explorer: Files, search: Search, scm: GitBranch, run: Play };

// The thin icon rail on the left, like VS Code's activity bar.
export default function ActivityBar({ views, active, sideOpen, onPick, badge = {} }) {
  return (
    <div role="group" aria-label="Side bar views"
      className="hidden lg:flex flex-col w-10 flex-shrink-0 items-center py-1 gap-1 bg-[#07070f] border-r border-primary/15">
      {views.map((v) => {
        const Icon = ICONS[v.id] || Files;
        const on = sideOpen && active === v.id;
        return (
          <button
            key={v.id}
            type="button"
            aria-pressed={on}
            aria-label={badge[v.id] > 0 ? `${v.label}, ${badge[v.id]} changes` : v.label}
            title={v.label}
            onClick={() => onPick(v.id)}
            className={`relative w-9 h-9 grid place-items-center border-l-2 ${
              on ? "border-primary text-primary" : "border-transparent text-primary/40 hover:text-primary/80"
            }`}
          >
            <Icon className="w-4 h-4" />
            {badge[v.id] > 0 && (
              <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-cyan-500 text-black font-mono text-[9px] leading-[14px] text-center">
                {badge[v.id] > 99 ? "99+" : badge[v.id]}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

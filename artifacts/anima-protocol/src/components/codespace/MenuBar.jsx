import { useEffect, useRef, useState } from "react";

// VS Code style menu bar. Click a title to open its menu, then hover across
// titles to switch. Escape or an outside click closes it.
export default function MenuBar({ menus }) {
  const [openId, setOpenId] = useState(null);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!openId) return undefined;
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) setOpenId(null); };
    const onKey = (e) => { if (e.key === "Escape") setOpenId(null); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openId]);

  return (
    <div
      ref={rootRef}
      role="menubar"
      aria-label="Codespace menu"
      className="flex items-center gap-0.5 px-2 border-b border-primary/10 bg-[#07070f] overflow-x-auto"
    >
      {menus.map((menu) => (
        <div key={menu.id} className="relative">
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openId === menu.id}
            onClick={() => setOpenId(openId === menu.id ? null : menu.id)}
            onMouseEnter={() => { if (openId) setOpenId(menu.id); }}
            className={`px-2 py-1 font-mono text-[11px] ${
              openId === menu.id ? "bg-primary/15 text-primary" : "text-primary/65 hover:bg-primary/10 hover:text-primary"
            }`}
          >
            {menu.label}
          </button>
          {openId === menu.id && (
            <div
              role="menu"
              aria-label={menu.label}
              className="absolute left-0 top-full z-[1200] min-w-[210px] py-1 bg-[#0c0c18] border border-primary/25 shadow-xl shadow-black/60"
            >
              {menu.items.map((item, i) => (item.separator ? (
                <div key={`sep-${i}`} role="separator" className="my-1 border-t border-primary/10" />
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled || !item.onSelect}
                  onClick={() => { setOpenId(null); item.onSelect?.(); }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-mono text-[11px] text-primary/80 hover:bg-primary/15 hover:text-primary disabled:opacity-35 disabled:hover:bg-transparent"
                >
                  <span className="w-3 text-cyan-300">{item.mark || ""}</span>
                  <span className="flex-1">{item.label}</span>
                </button>
              )))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

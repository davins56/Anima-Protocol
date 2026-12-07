import { useEffect, useState } from "react";

const QUERY = "(min-width: 1024px)";

function read() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY).matches
    : false;
}

// True on laptop-sized screens and up. The Codespace docks the companion chat
// on the right there; on phones it stays a slide-over drawer.
export function useIsDesktop() {
  const [desktop, setDesktop] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia(QUERY);
    const on = () => setDesktop(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return desktop;
}

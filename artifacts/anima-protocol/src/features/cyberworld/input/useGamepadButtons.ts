/**
 * Polls gamepad buttons once per animation frame while a pad is connected and
 * the tab is visible, and calls `onPress` with the matching keyboard code
 * (see gamepad.ts). Holding a button fires once. Typing in a form field
 * swallows presses except Back, like the keyboard shortcuts.
 */
import { useEffect, useRef } from "react";
import { connectedPads, newPresses, typingInField } from "./gamepad";

export function useGamepadButtons(onPress: (code: string) => unknown): void {
  const press = useRef(onPress);
  press.current = onPress;
  useEffect(() => {
    if (typeof window === "undefined" || typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return;
    let raf = 0;
    let held = new Set<string>();
    const tick = () => {
      raf = 0;
      const pads = connectedPads();
      if (!pads.some((p) => p?.connected)) {
        held = new Set(); // A button still down when a pad reconnects counts as a new press.
        return; // Sleep until a pad connects.
      }
      const r = newPresses(pads, held);
      held = r.held;
      // Next frame first, so a throwing handler can't stop pad input.
      raf = requestAnimationFrame(tick);
      if (document.visibilityState !== "hidden") {
        for (const code of r.codes) if (code === "Escape" || !typingInField()) press.current(code);
      }
    };
    const start = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener("gamepadconnected", start);
    start();
    return () => {
      window.removeEventListener("gamepadconnected", start);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
}

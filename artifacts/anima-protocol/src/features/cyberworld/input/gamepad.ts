/**
 * Gamepad support for /cyberworld (after Project AIRI's gamepad package).
 * Uses the browser Gamepad API with the "standard" layout, which Xbox,
 * DualShock / DualSense and most PC pads report.
 *
 *   Left stick / d-pad   move (camera-relative, like WASD)
 *   RT or L3 (held)      run
 *   A / Cross            Hack (E)        X / Square    Scan (Q)
 *   Y / Triangle         Inspect (F)     LB / L1       Accompany (C)
 *   RB / R1              Jack in (J)     Start/Options Log (L)
 *   B / Circle           Back (Escape)
 *
 * Buttons map to the same key codes as the keyboard shortcuts, so every rule
 * about when an action may run stays in one place (CyberworldPage).
 */
/** Same shape as CyberworldScene MoveInput (x right, z forward). */
export type MoveInput = { x: number; z: number };

export const STICK_DEADZONE = 0.18;

/** Standard-layout button index → keyboard code it stands for. */
export const PAD_BUTTON_CODES: Readonly<Record<number, string>> = {
  0: "KeyE",
  1: "Escape",
  2: "KeyQ",
  3: "KeyF",
  4: "KeyC",
  5: "KeyJ",
  9: "KeyL",
};

const RUN_BUTTONS = [7, 10] as const;
const DPAD = { up: 12, down: 13, left: 14, right: 15 } as const;

type PadLike = Pick<Gamepad, "axes" | "buttons" | "connected"> & { mapping?: string };

function pressed(pad: PadLike, i: number): boolean {
  const b = pad.buttons[i];
  return !!b && (b.pressed || b.value > 0.5);
}

/**
 * The world ignores movement input below this (CyberworldScene), so a stick
 * just past the deadzone starts here instead of at 0, and moves at once.
 */
export const STICK_MIN_OUTPUT = 0.06;

/** Radial deadzone, rescaled from STICK_MIN_OUTPUT just past the edge to 1 at full tilt. */
export function stick(x: number, y: number, deadzone = STICK_DEADZONE): { x: number; y: number } {
  const fx = Number.isFinite(x) ? x : 0;
  const fy = Number.isFinite(y) ? y : 0;
  const m = Math.hypot(fx, fy);
  if (m <= deadzone) return { x: 0, y: 0 };
  const scaled = Math.min(1, STICK_MIN_OUTPUT + (1 - STICK_MIN_OUTPUT) * ((m - deadzone) / (1 - deadzone)));
  return { x: (fx / m) * scaled, y: (fy / m) * scaled };
}

/** Only "standard" pads have known button and axis positions; others would map at random. */
export function usable(pad: PadLike | null | undefined): pad is PadLike {
  return !!pad && pad.connected && pad.mapping === "standard";
}

/** Movement (x right, z forward) and run from one pad. */
export function padMove(pad: PadLike | null | undefined): { move: MoveInput; run: boolean } {
  if (!usable(pad)) return { move: { x: 0, z: 0 }, run: false };
  const s = stick(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
  let x = s.x;
  // Stick up is negative y.
  let z = -s.y;
  if (pressed(pad, DPAD.left)) x -= 1;
  if (pressed(pad, DPAD.right)) x += 1;
  if (pressed(pad, DPAD.up)) z += 1;
  if (pressed(pad, DPAD.down)) z -= 1;
  const m = Math.hypot(x, z);
  if (m > 1) {
    x /= m;
    z /= m;
  }
  return { move: { x, z }, run: RUN_BUTTONS.some((i) => pressed(pad, i)) };
}

/** All connected pads combined (strongest stick wins, run if any pad runs). */
export function readPads(pads: readonly (PadLike | null)[]): { move: MoveInput; run: boolean } {
  let best: MoveInput = { x: 0, z: 0 };
  let run = false;
  for (const p of pads) {
    const r = padMove(p);
    if (Math.hypot(r.move.x, r.move.z) > Math.hypot(best.x, best.z)) best = r.move;
    run ||= r.run;
  }
  return { move: best, run };
}

/** Key codes for buttons that went down since `before` (one press = one action, no repeats). */
export function newPresses(pads: readonly (PadLike | null)[], before: Set<string>): { codes: string[]; held: Set<string> } {
  const held = new Set<string>();
  const codes: string[] = [];
  pads.forEach((p, n) => {
    if (!usable(p)) return;
    for (const [i, code] of Object.entries(PAD_BUTTON_CODES)) {
      if (!pressed(p, Number(i))) continue;
      const key = `${n}:${i}`;
      held.add(key);
      if (!before.has(key) && !codes.includes(code)) codes.push(code);
    }
  });
  return { codes, held };
}

/** navigator.getGamepads() without throwing where it's missing or blocked by policy. */
export function connectedPads(): readonly (Gamepad | null)[] {
  try {
    return typeof navigator !== "undefined" && typeof navigator.getGamepads === "function" ? Array.from(navigator.getGamepads()) : [];
  } catch {
    return [];
  }
}

/** True while a text field has focus, so pad input doesn't walk or act while typing. */
export function typingInField(): boolean {
  if (typeof document === "undefined") return false;
  const t = document.activeElement as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

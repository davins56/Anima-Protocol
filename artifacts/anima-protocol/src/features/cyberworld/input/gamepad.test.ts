import { describe, expect, it } from "vitest";
import { newPresses, padMove, readPads, stick } from "./gamepad";

function pad(axes: number[] = [0, 0], down: number[] = [], connected = true) {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), touched: false, value: down.includes(i) ? 1 : 0 }));
  return { axes, buttons, connected, mapping: "standard" } as unknown as Gamepad;
}

describe("gamepad", () => {
  it("ignores stick drift inside the deadzone and rescales past it", () => {
    expect(stick(0.1, 0.1)).toEqual({ x: 0, y: 0 });
    const full = stick(1, 0);
    expect(full.x).toBeCloseTo(1);
    expect(stick(0.5, 0).x).toBeGreaterThan(0);
    expect(stick(0.5, 0).x).toBeLessThan(0.5);
    expect(stick(Number.NaN, 0)).toEqual({ x: 0, y: 0 });
    // Just past the deadzone is already above the world's 0.05 movement cutoff.
    expect(stick(0.19, 0).x).toBeGreaterThan(0.05);
  });

  it("stick up moves forward, d-pad moves too, diagonals are capped at 1", () => {
    expect(padMove(pad([0, -1])).move.z).toBeCloseTo(1);
    const d = padMove(pad([0, 0], [12, 15])).move;
    expect(Math.hypot(d.x, d.z)).toBeCloseTo(1);
    expect(d.x).toBeGreaterThan(0);
    expect(d.z).toBeGreaterThan(0);
  });

  it("runs on RT or L3", () => {
    expect(padMove(pad([0, 0], [7])).run).toBe(true);
    expect(padMove(pad([0, 0], [10])).run).toBe(true);
    expect(padMove(pad()).run).toBe(false);
  });

  it("disconnected or missing pads do nothing", () => {
    expect(readPads([null, pad([1, 0], [7], false)])).toEqual({ move: { x: 0, z: 0 }, run: false });
  });

  it("fires each button once per press, mapped to the keyboard codes", () => {
    const first = newPresses([pad([0, 0], [0, 1])], new Set());
    expect(first.codes).toEqual(["KeyE", "Escape"]);
    const held = newPresses([pad([0, 0], [0, 1])], first.held);
    expect(held.codes).toEqual([]);
    const released = newPresses([pad()], held.held);
    expect(released.held.size).toBe(0);
    expect(newPresses([pad([0, 0], [9])], released.held).codes).toEqual(["KeyL"]);
  });

  it("maps every action button and ignores disconnected or non-standard pads", () => {
    expect(newPresses([pad([0, 0], [2, 3, 4, 5])], new Set()).codes).toEqual(["KeyQ", "KeyF", "KeyC", "KeyJ"]);
    expect(newPresses([pad([0, 0], [0], false)], new Set()).codes).toEqual([]);
    const odd = { ...pad([1, 0], [0, 7]), mapping: "" } as unknown as Gamepad;
    expect(newPresses([odd], new Set()).codes).toEqual([]);
    expect(padMove(odd)).toEqual({ move: { x: 0, z: 0 }, run: false });
  });
});

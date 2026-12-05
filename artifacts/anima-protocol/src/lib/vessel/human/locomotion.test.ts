import { describe, expect, it } from "vitest";
import {
  advancePhase,
  angleDelta,
  approachVelocity,
  blendedStride,
  damp,
  desiredVelocity,
  gaitWeights,
  timeScaleFor,
  turnToward,
  type Gait,
} from "./locomotion";

const gait: Gait = { walkSpeed: 1.1, walkDuration: 1.2, runSpeed: 2.8, runDuration: 0.8 };
const sum = (w: { idle: number; walk: number; run: number }) => w.idle + w.walk + w.run;

describe("gaitWeights", () => {
  it("stands still at zero speed and for junk input", () => {
    expect(gaitWeights(0, gait)).toEqual({ idle: 1, walk: 0, run: 0 });
    expect(gaitWeights(Number.NaN, gait).idle).toBe(1);
    expect(gaitWeights(-3, gait).idle).toBe(1);
  });

  it("walks at walk speed and runs at run speed", () => {
    const w = gaitWeights(gait.walkSpeed, gait);
    expect(w.walk).toBeCloseTo(1, 5);
    const r = gaitWeights(gait.runSpeed, gait);
    expect(r.run).toBeCloseTo(1, 5);
    expect(gaitWeights(10, gait).run).toBeCloseTo(1, 5);
  });

  it("always sums to one and crossfades monotonically", () => {
    let lastIdle = 2;
    let lastRun = -1;
    for (let s = 0; s <= 4; s += 0.05) {
      const w = gaitWeights(s, gait);
      expect(sum(w)).toBeCloseTo(1, 6);
      expect(w.idle).toBeLessThanOrEqual(lastIdle + 1e-9);
      expect(w.run).toBeGreaterThanOrEqual(lastRun - 1e-9);
      lastIdle = w.idle;
      lastRun = w.run;
    }
  });
});

describe("advancePhase", () => {
  it("plays a pure walk at exactly speed / natural speed (no foot slide)", () => {
    const w = gaitWeights(gait.walkSpeed * 1.3, gait);
    expect(w.walk).toBeCloseTo(1, 5);
    // One stride of ground covered = one full cycle.
    const stride = blendedStride(w, gait);
    expect(stride).toBeCloseTo(gait.walkSpeed * gait.walkDuration, 6);
    const speed = gait.walkSpeed * 1.3;
    const dt = stride / speed / 10;
    let phase = 0.2;
    for (let i = 0; i < 9; i++) phase = advancePhase(phase, dt, speed, w, gait);
    // 0.2 + 0.9 cycles, wrapped.
    expect(phase).toBeCloseTo(0.1, 6);
  });

  it("wraps into [0, 1)", () => {
    const w = { idle: 0, walk: 0, run: 1 };
    const p = advancePhase(0.9, 0.5, gait.runSpeed, w, gait);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThan(1);
    expect(p).toBeCloseTo((0.9 + 0.5 / gait.runDuration) % 1, 6);
  });

  it("holds while standing and keeps a minimum cadence while easing in", () => {
    expect(advancePhase(0.3, 0.1, 0, { idle: 1, walk: 0, run: 0 }, gait)).toBe(0.3);
    const slow = advancePhase(0, 0.1, 0.01, { idle: 0.9, walk: 0.1, run: 0 }, gait);
    expect(slow).toBeGreaterThan(0.1 * (0.5 / gait.walkDuration));
  });
});

describe("timeScaleFor", () => {
  it("matches speed and clamps", () => {
    expect(timeScaleFor(1.1, 1.1)).toBe(1);
    expect(timeScaleFor(2.2, 1.1)).toBe(2);
    expect(timeScaleFor(9, 1.1)).toBe(2);
    expect(timeScaleFor(0, 1.1)).toBe(0.5);
    expect(timeScaleFor(1, 0)).toBe(1);
  });
});

describe("controller helpers", () => {
  it("damp approaches the target frame-rate independently", () => {
    const a = damp(damp(0, 1, 5, 0.05), 1, 5, 0.05);
    const b = damp(0, 1, 5, 0.1);
    expect(a).toBeCloseTo(b, 10);
    expect(damp(0, 1, 5, 0)).toBe(0);
  });

  it("angleDelta takes the short way round", () => {
    expect(angleDelta(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(angleDelta(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(angleDelta(-3, 3)).toBeCloseTo(6 - 2 * Math.PI);
  });

  it("turnToward caps the turn rate and converges", () => {
    const step = turnToward(0, Math.PI, 4, 0.1);
    expect(Math.abs(step)).toBeLessThanOrEqual(0.4 + 1e-9);
    let a = 0;
    for (let i = 0; i < 200; i++) a = turnToward(a, 2, 8, 1 / 60);
    expect(a).toBeCloseTo(2, 3);
    // Wraps across ±π the short way.
    const b = turnToward(3, -3, 10, 0.05);
    expect(b).toBeGreaterThan(3);
  });

  it("approachVelocity accelerates and brakes at the given rates", () => {
    const v1 = approachVelocity({ x: 0, z: 0 }, { x: 0, z: 3 }, 10, 20, 0.1);
    expect(v1.z).toBeCloseTo(1);
    const v2 = approachVelocity({ x: 0, z: 3 }, { x: 0, z: 0 }, 10, 20, 0.1);
    expect(v2.z).toBeCloseTo(1);
    const v3 = approachVelocity({ x: 0, z: 2.95 }, { x: 0, z: 3 }, 10, 20, 0.1);
    expect(v3).toEqual({ x: 0, z: 3 });
  });

  it("desiredVelocity scales stick input to walk / run speed", () => {
    expect(desiredVelocity({ x: 0, z: 0.01 }, false, 2, 5)).toEqual({ x: 0, z: 0 });
    expect(desiredVelocity({ x: 0, z: 1 }, false, 2, 5).z).toBeCloseTo(2);
    expect(desiredVelocity({ x: 0, z: 1 }, true, 2, 5).z).toBeCloseTo(5);
    const diag = desiredVelocity({ x: 1, z: 1 }, false, 2, 5);
    expect(Math.hypot(diag.x, diag.z)).toBeCloseTo(2);
    const half = desiredVelocity({ x: 0.5, z: 0 }, true, 2, 5);
    expect(half.x).toBeCloseTo(2.5);
  });
});

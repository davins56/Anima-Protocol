import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFaceMap } from "./faceFit";
import { JAW_MAX, MOUTH_REST, MouthDriver, mouthDeltas, mouthFromRhythm, mouthFromSpectrum, mouthShape, type MouthShape } from "./mouthLife";

function glbMouth(body: "female" | "male"): MouthShape | null {
  const buf = readFileSync(resolve(__dirname, `../../../../public/vessels/humans/${body}.glb`));
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
  return mouthShape(readFaceMap(json.scenes[0].extras)!);
}

const m: MouthShape = { y: 1.426, z: 0.139, halfWidth: 0.0224, chinY: 1.386, hingeY: 1.456, hingeZ: 0.03 };

describe("mouthShape", () => {
  it.each(["female", "male"] as const)("finds the %s mouth below the eyes, chin below it", (body) => {
    const s = glbMouth(body)!;
    expect(s).not.toBeNull();
    expect(Math.abs(s.halfWidth - 0.023)).toBeLessThan(0.006);
    expect(s.y - s.chinY).toBeGreaterThan(0.03);
    expect(s.hingeZ).toBeLessThan(s.z - 0.05);
  });
});

describe("mouthDeltas", () => {
  const at = (x: number, y: number, z: number) => mouthDeltas([x, y, z], m);

  it("drops the lower lip and chin with the jaw and leaves the upper lip", () => {
    const lower = at(0, m.y - 0.008, 0.141).open;
    expect(lower[1]).toBeLessThan(0);
    // About JAW_MAX × distance from the hinge.
    expect(Math.abs(lower[1])).toBeLessThan(0.012 * JAW_MAX * 10);
    expect(at(0, m.y + 0.006, 0.145).open[1]).toBe(0);
    expect(at(0, m.chinY - 0.06, 0.11).open[1]).toBe(0); // neck
    expect(at(0.1, m.y - 0.01, 0.08).open[1]).toBe(0); // far side of the face
  });

  it("widens corners outward and rounds them inward", () => {
    const corner = at(m.halfWidth, m.y, m.z - 0.005);
    expect(corner.wide[0]).toBeGreaterThan(0);
    expect(corner.round[0]).toBeLessThan(0);
    const left = at(-m.halfWidth, m.y, m.z - 0.005);
    expect(left.wide[0]).toBeLessThan(0);
    // The middle of the lips pushes forward for "oo".
    expect(at(0, m.y + 0.003, m.z + 0.004).round[2]).toBeGreaterThan(0);
  });
});

describe("mouth drivers", () => {
  const spectrum = (low: number, high: number) => {
    const bins = new Uint8Array(512);
    for (let i = 0; i < bins.length; i++) {
      const f = i * 43;
      bins[i] = f < 900 ? low : f > 1600 ? high : (low + high) / 2;
    }
    return bins;
  };

  it("keeps the mouth shut on silence and opens with loudness", () => {
    expect(mouthFromSpectrum(spectrum(5, 5), 43)).toEqual(MOUTH_REST);
    const loud = mouthFromSpectrum(spectrum(200, 120), 43);
    const soft = mouthFromSpectrum(spectrum(90, 50), 43);
    expect(loud.open).toBeGreaterThan(soft.open);
    expect(loud.open).toBeLessThanOrEqual(1);
  });

  it("widens on bright sound and rounds on dark sound", () => {
    const bright = mouthFromSpectrum(spectrum(60, 200), 43);
    const dark = mouthFromSpectrum(spectrum(200, 10), 43);
    expect(bright.wide).toBeGreaterThan(bright.round);
    expect(dark.round).toBeGreaterThan(dark.wide);
  });

  it("talks in a rhythm without audio, with pauses", () => {
    const opens = Array.from({ length: 48 }, (_, i) => mouthFromRhythm(i * 0.03).open);
    expect(Math.max(...opens)).toBeGreaterThan(0.4);
    expect(Math.min(...opens)).toBeLessThan(0.1);
  });

  it("eases toward the target", () => {
    const d = new MouthDriver();
    const first = { ...d.update({ open: 1, wide: 0, round: 0 }, 1 / 60) };
    expect(first.open).toBeGreaterThan(0);
    expect(first.open).toBeLessThan(1);
    for (let i = 0; i < 60; i++) d.update({ open: 1, wide: 0, round: 0 }, 1 / 60);
    expect(d.weights.open).toBeCloseTo(1, 3);
  });
});

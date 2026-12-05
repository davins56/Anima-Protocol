import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFaceMap, type FaceMap } from "./faceFit";
import {
  BLINK_SECONDS,
  EYE_MAX_PITCH,
  EYE_MAX_YAW,
  EYE_REACH,
  EyeLife,
  blinkCurve,
  blinkDeltas,
  eyeInfluences,
  eyeShapes,
  eyeTurnDeltas,
  gazeAngles,
  seededRandom,
  type EyeShape,
} from "./faceLife";

function glbFaceMap(body: "female" | "male"): FaceMap {
  const buf = readFileSync(resolve(__dirname, `../../../../public/vessels/humans/${body}.glb`));
  const len = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
  const map = readFaceMap(json.scenes[0].extras);
  if (!map) throw new Error("no face map");
  return map;
}

const eye: EyeShape = { cx: 0.03, halfWidth: 0.0125, cornerY: 1.485, upperY: 1.491, lowerY: 1.482, frontZ: 0.124 };

describe("eyeShapes", () => {
  it.each(["female", "male"] as const)("reads both eye openings from the %s body", (body) => {
    const shapes = eyeShapes(glbFaceMap(body));
    expect(shapes).not.toBeNull();
    const [a, b] = shapes!;
    // One eye each side of the face, about 2.5 cm wide and under 1.5 cm tall.
    expect(Math.sign(a.cx)).toBe(-Math.sign(b.cx));
    for (const e of [a, b]) {
      expect(e.halfWidth).toBeGreaterThan(0.009);
      expect(e.halfWidth).toBeLessThan(0.02);
      expect(e.upperY).toBeGreaterThan(e.cornerY);
      expect(e.lowerY).toBeLessThan(e.cornerY);
      expect(e.upperY - e.lowerY).toBeLessThan(0.015);
    }
  });

  it("returns null without the eye landmarks", () => {
    expect(eyeShapes(new Array(478).fill(null))).toBeNull();
  });
});

describe("blinkDeltas", () => {
  const at = (x: number, y: number, z = 0.126) => blinkDeltas([x, y, z], [eye]);

  it("drops the upper lid edge down to the corner line", () => {
    const d = at(eye.cx, eye.upperY);
    expect(d[1]).toBeLessThan(-0.004);
    expect(eye.upperY + d[1]).toBeLessThan(eye.cornerY);
    expect(eye.upperY + d[1]).toBeGreaterThan(eye.lowerY);
    expect(d[2]).toBeGreaterThan(0); // over the eyeball, not into it
  });

  it("moves skin less higher up and not at all at the brow", () => {
    const edge = at(eye.cx, eye.upperY)[1];
    const mid = at(eye.cx, eye.upperY + 0.005)[1];
    expect(Math.abs(mid)).toBeLessThan(Math.abs(edge));
    expect(Math.abs(mid)).toBeGreaterThan(0);
    expect(at(eye.cx, eye.upperY + 0.02)[1]).toBe(0);
  });

  it("leaves the lower lid, the corners' far side and the back of the head alone", () => {
    expect(at(eye.cx, eye.lowerY)[1]).toBe(0);
    expect(at(eye.cx + 2 * eye.halfWidth, eye.upperY)[1]).toBe(0);
    expect(at(eye.cx, eye.upperY, -0.05)[1]).toBe(0);
  });
});

describe("eyeTurnDeltas", () => {
  it("turns the front of the eye toward +x for yaw and up for pitch, about its pivot", () => {
    const pivot: [number, number, number] = [0.03, 1.486, 0.112];
    const front = [0.03, 1.486, 0.124]; // 12 mm in front of the centre
    const { yaw, pitch } = eyeTurnDeltas(front, [0], [pivot]);
    expect(yaw[0]).toBeCloseTo(0.012 * Math.sin(EYE_MAX_YAW), 6);
    expect(yaw[2]).toBeCloseTo(0.012 * (Math.cos(EYE_MAX_YAW) - 1), 6);
    expect(pitch[1]).toBeCloseTo(0.012 * Math.sin(EYE_MAX_PITCH), 6);
    // The centre does not move.
    const still = eyeTurnDeltas(pivot, [0], [pivot]);
    expect([...still.yaw, ...still.pitch].every((v) => Math.abs(v) < 1e-9)).toBe(true);
  });
});

describe("gaze", () => {
  it("finds the angles to a point in front and drops points behind or far", () => {
    const g = gazeAngles([0, 1.5, 0.1], [1, 1.5, 1.1])!;
    expect(g.yaw).toBeCloseTo(Math.PI / 4, 6);
    expect(g.pitch).toBeCloseTo(0, 6);
    expect(gazeAngles([0, 1.5, 0.1], [0, 1.5, -1])).toBeNull();
    expect(gazeAngles([0, 1.5, 0.1], [0, 1.5, 20])).toBeNull();
  });

  it("clamps influences to what the shapes hold", () => {
    expect(eyeInfluences(EYE_MAX_YAW / 2, -EYE_MAX_PITCH)).toEqual({ yaw: 0.5, pitch: -EYE_REACH });
    expect(eyeInfluences(5, 5)).toEqual({ yaw: EYE_REACH, pitch: EYE_REACH });
  });
});

describe("EyeLife", () => {
  it("shuts fully mid-blink and is open before and after", () => {
    expect(blinkCurve(0)).toBe(0);
    expect(blinkCurve(0.08)).toBe(1);
    expect(blinkCurve(BLINK_SECONDS)).toBe(0);
  });

  it("blinks about 10 to 30 times a minute", () => {
    const life = new EyeLife(seededRandom(7));
    let blinks = 0;
    let shut = false;
    for (let i = 0; i < 60 * 60; i++) {
      const b = life.update(1 / 60).blink;
      if (b > 0.9 && !shut) blinks++;
      shut = b > 0.9;
    }
    expect(blinks).toBeGreaterThanOrEqual(10);
    expect(blinks).toBeLessThanOrEqual(30);
  });

  it("keeps blinking with reduced motion", () => {
    const life = new EyeLife(seededRandom(7), true);
    let blinks = 0;
    let shut = false;
    for (let i = 0; i < 60 * 60; i++) {
      const b = life.update(1 / 60).blink;
      if (b > 0.9 && !shut) blinks++;
      shut = b > 0.9;
    }
    expect(blinks).toBeGreaterThanOrEqual(10);
  });

  it("darts a few degrees at most, and not at all with reduced motion", () => {
    const moving = new EyeLife(seededRandom(3));
    const still = new EyeLife(seededRandom(3), true);
    let max = 0;
    for (let i = 0; i < 600; i++) {
      const f = moving.update(1 / 60);
      max = Math.max(max, Math.abs(f.dartYaw), Math.abs(f.dartPitch));
      const s = still.update(1 / 60);
      expect(s.dartYaw).toBe(0);
      expect(s.dartPitch).toBe(0);
    }
    expect(max).toBeGreaterThan(0);
    expect(max).toBeLessThanOrEqual(0.09);
  });

  it("gives two residents different rhythms", () => {
    const a = new EyeLife(seededRandom(1));
    const b = new EyeLife(seededRandom(2));
    const seq = (l: EyeLife) => Array.from({ length: 600 }, () => l.update(1 / 60).blink > 0.5);
    expect(seq(a)).not.toEqual(seq(b));
  });
});

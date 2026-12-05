import { describe, expect, it } from "vitest";
import { CANONICAL_VERTICES } from "../photoFit/faceTopology.data";
import type { NormalizedLandmark } from "../photoFit/headFit";
import type { Vec3 } from "../photoFit/math";
import { cholesky, choleskySolve, evaluateFaceFit, FACE_MAP_POINTS, fitFaceToPhoto, readFaceMap, type FaceMap } from "./faceFit";

const NOSE_TIP = 1;
const LEFT_CHEEK_EDGE = 454; // subject's left: canonical +x
const RIGHT_CHEEK_EDGE = 234;

function canonical(i: number): Vec3 {
  return [CANONICAL_VERTICES[i * 3], CANONICAL_VERTICES[i * 3 + 1], CANONICAL_VERTICES[i * 3 + 2]];
}

/** A "head" whose landmarks are the canonical face in metres, standing 1.55 m up. */
function headMap(): FaceMap {
  const out: FaceMap = [];
  for (let i = 0; i < 468; i++) {
    const [x, y, z] = canonical(i);
    out.push([x * 0.01, 1.55 + y * 0.01, 0.08 + z * 0.01]);
  }
  for (let i = 468; i < FACE_MAP_POINTS; i++) out.push(null);
  return out;
}

/** Frontal photo of the canonical face, optionally wider (x stretch). */
function photo(widen = 1): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = [];
  for (let i = 0; i < 468; i++) {
    const [x, y, z] = canonical(i);
    lm.push({ x: 0.5 + (x * widen) / 40, y: 0.5 - y / 40, z: -z / 40 });
  }
  for (let i = 468; i < FACE_MAP_POINTS; i++) lm.push({ ...lm[468 - 1] });
  return lm;
}

describe("cholesky", () => {
  it("solves a small SPD system", () => {
    const a = new Float64Array([4, 2, 0.6, 2, 5, 1, 0.6, 1, 3]);
    const x = [1, -2, 0.5];
    const b = new Float64Array([4 * 1 + 2 * -2 + 0.6 * 0.5, 2 * 1 + 5 * -2 + 1 * 0.5, 0.6 * 1 + 1 * -2 + 3 * 0.5]);
    cholesky(a, 3);
    const got = choleskySolve(a, 3, b);
    got.forEach((v, i) => expect(v).toBeCloseTo(x[i], 9));
  });
});

describe("readFaceMap", () => {
  it("accepts version 1 maps with nulls and rejects anything else", () => {
    const points = headMap();
    expect(readFaceMap({ animaFace: { version: 1, points } })?.length).toBe(FACE_MAP_POINTS);
    expect(readFaceMap({ animaFace: { version: 2, points } })).toBeNull();
    expect(readFaceMap({ animaFace: { version: 1, points: points.slice(1) } })).toBeNull();
    expect(readFaceMap(null)).toBeNull();
  });
});

describe("fitFaceToPhoto", () => {
  it("leaves the head alone when the photo is the same face", () => {
    const fit = fitFaceToPhoto(headMap(), photo(), 1000, 1000);
    expect(fit.maxMove).toBeLessThan(1e-4);
    const nose = headMap()[NOSE_TIP]!;
    const e = evaluateFaceFit(fit, ...nose);
    expect(Math.hypot(e[0], e[1], e[2])).toBeLessThan(1e-4);
  });

  it("widens the cheeks for a wider face, at the base head's size", () => {
    const map = headMap();
    const fit = fitFaceToPhoto(map, photo(1.15), 1000, 1000);
    const left = evaluateFaceFit(fit, ...map[LEFT_CHEEK_EDGE]!);
    const right = evaluateFaceFit(fit, ...map[RIGHT_CHEEK_EDGE]!);
    expect(left[0]).toBeGreaterThan(0.001);
    expect(right[0]).toBeLessThan(-0.001);
    // Scale is normalised away: the nose barely moves.
    const nose = evaluateFaceFit(fit, ...map[NOSE_TIP]!);
    expect(Math.abs(nose[0])).toBeLessThan(0.002);
  });

  it("never moves a landmark further than maxShift", () => {
    const fit = fitFaceToPhoto(headMap(), photo(1.6), 1000, 1000, { maxShift: 0.005 });
    expect(fit.maxMove).toBeLessThanOrEqual(0.005 + 1e-12);
  });

  it("does not touch the back of the head", () => {
    const fit = fitFaceToPhoto(headMap(), photo(1.15), 1000, 1000);
    const back = evaluateFaceFit(fit, 0, 1.55, -0.12);
    expect(Math.hypot(back[0], back[1], back[2])).toBeLessThan(1e-6);
    expect(back[5]).toBe(0);
  });

  it("maps head points onto their photo pixels, masked to the face", () => {
    const map = headMap();
    const lm = photo();
    const fit = fitFaceToPhoto(map, lm, 1000, 1000);
    const nose = evaluateFaceFit(fit, ...map[NOSE_TIP]!);
    expect(nose[3]).toBeCloseTo(lm[NOSE_TIP].x, 3);
    expect(nose[4]).toBeCloseTo(lm[NOSE_TIP].y, 3);
    expect(nose[5]).toBeCloseTo(1, 3);
    // The forehead landmark is on the oval itself: faded out.
    expect(evaluateFaceFit(fit, ...map[10]!)[5]).toBeLessThan(0.05);
  });
});

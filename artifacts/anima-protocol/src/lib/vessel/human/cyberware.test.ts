import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  basisAround,
  boneLocal,
  boneRestPosition,
  fillCyclic,
  hullRing,
  nearestPoint,
  PointGrid,
  resample,
  surfaceZ,
  transferWeights,
  type RestCloud,
} from "./cyberware";

/** Points on a cylinder of radius r around +Y, from y0 to y1. */
function cylinder(r: number, y0: number, y1: number, n = 36, rows = 10): Float32Array {
  const out: number[] = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      out.push(Math.cos(a) * r, y0 + ((y1 - y0) * j) / rows, Math.sin(a) * r);
    }
  }
  return new Float32Array(out);
}

describe("boneLocal", () => {
  it("puts a rest-space piece on a bone so it lands back at rest when the bone is at rest", () => {
    const rest = new THREE.Matrix4().compose(new THREE.Vector3(0.1, 1.4, 0.05), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.2, 0.1)), new THREE.Vector3(1, 1, 1));
    const inverse = rest.clone().invert();
    const piece = new THREE.Matrix4().makeTranslation(0.12, 1.5, 0.1);
    const local = boneLocal(inverse, piece);
    const world = rest.clone().multiply(local);
    const p = new THREE.Vector3().setFromMatrixPosition(world);
    expect(p.distanceTo(new THREE.Vector3(0.12, 1.5, 0.1))).toBeLessThan(1e-9);
    expect(boneRestPosition(inverse).distanceTo(new THREE.Vector3(0.1, 1.4, 0.05))).toBeLessThan(1e-9);
  });

  it("follows the bone when it turns", () => {
    const rest = new THREE.Matrix4().makeTranslation(0, 1.45, 0);
    const local = boneLocal(rest.clone().invert(), new THREE.Matrix4().makeTranslation(0.08, 1.45, 0));
    const turned = rest.clone().multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2));
    const p = new THREE.Vector3().setFromMatrixPosition(turned.multiply(local));
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.z).toBeCloseTo(-0.08, 6);
  });
});

describe("hullRing", () => {
  it("traces a cylinder's outline at the given offset", () => {
    const pts = cylinder(0.05, 0, 0.2);
    const ring = hullRing(pts, new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0, 1, 0), { halfWidth: 0.02, samples: 24, offset: 0.004 });
    expect(ring).toHaveLength(24);
    for (const p of ring) {
      expect(Math.hypot(p.x, p.z)).toBeGreaterThan(0.052);
      expect(Math.hypot(p.x, p.z)).toBeLessThan(0.0545);
      expect(p.y).toBeCloseTo(0.1, 6);
    }
  });

  it("fills empty sectors", () => {
    expect(fillCyclic([1, NaN, 3, NaN], 0)).toEqual([1, 2, 3, 2]);
  });
});

describe("surface queries", () => {
  it("finds the front of a cloud and the nearest point", () => {
    const pts = cylinder(0.05, 0, 0.1);
    expect(surfaceZ(pts, 0, 0.05, 0.01)).toBeCloseTo(0.05, 3);
    expect(surfaceZ(pts, 0, 0.05, 0.01, false)).toBeCloseTo(-0.05, 3);
    const i = nearestPoint(pts, new THREE.Vector3(0.2, 0.05, 0));
    expect(pts[i * 3]).toBeCloseTo(0.05, 6);
  });

  it("copies skin weights from the nearest vertex", () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0]);
    const cloud: RestCloud = {
      pos,
      nrm: new Float32Array(6),
      count: 2,
      joints: new Uint16Array([3, 0, 0, 0, 7, 2, 0, 0]),
      weights: new Float32Array([1, 0, 0, 0, 0.6, 0.4, 0, 0]),
    };
    const grid = new PointGrid(cloud, 0.25);
    const { index, weight } = transferWeights(new Float32Array([0.9, 0.05, 0, 0.1, 0, 0]), grid, cloud);
    expect([...index.slice(0, 2)]).toEqual([7, 2]);
    expect(weight[0]).toBeCloseTo(0.6);
    expect(index[4]).toBe(3);
  });
});

describe("helpers", () => {
  it("builds an orthonormal basis", () => {
    const [u, v] = basisAround(new THREE.Vector3(0.3, 1, 0.2));
    expect(u.dot(v)).toBeCloseTo(0, 9);
    expect(u.length()).toBeCloseTo(1, 9);
    expect(u.dot(new THREE.Vector3(0.3, 1, 0.2).normalize())).toBeCloseTo(0, 9);
  });

  it("resamples a polyline evenly", () => {
    const out = resample([new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 0)], 5);
    expect(out.map((p) => [p.x, p.y])).toEqual([[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1]]);
  });
});

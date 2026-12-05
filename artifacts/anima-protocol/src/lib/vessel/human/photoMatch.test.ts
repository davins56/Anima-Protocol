import { describe, expect, it } from "vitest";
import { CANONICAL_VERTICES } from "../photoFit/faceTopology.data";
import type { NormalizedLandmark } from "../photoFit/headFit";
import { headPose, photoWarnings } from "./photoMatch";

/** The canonical face, turned `yaw` degrees about the vertical axis, photographed straight on. */
function photo(yawDeg = 0): NormalizedLandmark[] {
  const a = (yawDeg * Math.PI) / 180;
  const out: NormalizedLandmark[] = [];
  for (let i = 0; i < 478; i++) {
    const k = Math.min(i, 467) * 3;
    const x = CANONICAL_VERTICES[k], y = CANONICAL_VERTICES[k + 1], z = CANONICAL_VERTICES[k + 2];
    const rx = x * Math.cos(a) + z * Math.sin(a);
    const rz = -x * Math.sin(a) + z * Math.cos(a);
    out.push({ x: 0.5 + rx / 40, y: 0.5 - y / 40, z: -rz / 40 });
  }
  return out;
}

describe("headPose", () => {
  it("reads a front-facing photo as level", () => {
    const p = headPose(photo(0), 1000, 1000);
    expect(Math.abs(p.yawDeg)).toBeLessThan(1);
    expect(Math.abs(p.pitchDeg)).toBeLessThan(1);
    expect(photoWarnings(p)).toEqual([]);
  });

  it("measures a turned head and warns past 22°", () => {
    const p = headPose(photo(35), 1000, 1000);
    expect(Math.abs(p.yawDeg)).toBeGreaterThan(30);
    expect(Math.abs(p.yawDeg)).toBeLessThan(40);
    expect(photoWarnings(p)).toHaveLength(1);
  });
});

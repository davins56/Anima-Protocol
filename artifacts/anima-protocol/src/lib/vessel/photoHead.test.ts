import { describe, expect, it } from "vitest";
import { PHOTO_HEAD_LANDMARKS, PHOTO_HEAD_LM_CHARS, decodeLandmarks, encodeLandmarks, isPhotoHeadUrl } from "./photoHead";

describe("photo head landmark codec", () => {
  const lm = Array.from({ length: PHOTO_HEAD_LANDMARKS }, (_, i) => ({ x: (i % 100) / 100, y: ((i * 7) % 100) / 100, z: ((i % 40) - 20) / 100 }));

  it("round-trips within 16-bit precision and fits the config budget", () => {
    const b64 = encodeLandmarks(lm);
    expect(b64.length).toBe(PHOTO_HEAD_LM_CHARS);
    expect(b64.length).toBeLessThan(4000);
    const back = decodeLandmarks(b64)!;
    for (let i = 0; i < lm.length; i++) {
      expect(Math.abs(back[i].x - lm[i].x)).toBeLessThan(1e-4);
      expect(Math.abs(back[i].z - lm[i].z)).toBeLessThan(1e-4);
    }
  });

  it("rejects incomplete or garbage input", () => {
    expect(() => encodeLandmarks(lm.slice(0, 10))).toThrow();
    expect(decodeLandmarks("AAAA")).toBeNull();
    expect(decodeLandmarks("not base64!!")).toBeNull();
  });

  it("allows only our storage paths or https photos", () => {
    expect(isPhotoHeadUrl("/api/storage/objects/uploads/abc")).toBe(true);
    expect(isPhotoHeadUrl("https://example.com/a.jpg")).toBe(true);
    expect(isPhotoHeadUrl("http://example.com/a.jpg")).toBe(false);
    expect(isPhotoHeadUrl("javascript:alert(1)")).toBe(false);
  });
});

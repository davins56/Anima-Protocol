import { afterEach, describe, expect, it } from "vitest";
import { VOICE_STEP } from "./audio";
import { clearTalking, isTalking, markTalking, residentMouth } from "./residentTalk";

afterEach(clearTalking);

describe("residentMouth", () => {
  it("is shut for residents who are not talking", () => {
    expect(residentMouth("nobody", 1000)).toBeNull();
  });

  it("opens once per syllable while the line plays, then stops", () => {
    markTalking("r1", "On my way to the market", 0);
    const opens = Array.from({ length: 40 }, (_, i) => residentMouth("r1", i * 10)?.open ?? 0);
    expect(Math.max(...opens)).toBeGreaterThan(0.2);
    // Between syllables the mouth closes.
    expect(residentMouth("r1", VOICE_STEP * 1000 - 5)?.open).toBe(0);
    expect(residentMouth("r1", 5000)).toBeNull();
  });

  it("isTalking covers the line and ends with it", () => {
    clearTalking();
    markTalking("t1", "hello there", 1000);
    expect(isTalking("t1", 999)).toBe(false);
    expect(isTalking("t1", 1001)).toBe(true);
    expect(isTalking("t1", 60_000)).toBe(false);
    expect(isTalking("nobody", 1001)).toBe(false);
  });
});

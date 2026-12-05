import { describe, expect, it } from "vitest";
import { budgetLevel, fmtCount, FrameStats, initialStatsOpen, shouldReportSession } from "./perfStats";

describe("FrameStats", () => {
  it("reports fps, p95 and worst over the window", () => {
    const s = new FrameStats(10);
    for (let i = 0; i < 9; i++) s.push(16);
    s.push(40);
    const snap = s.snapshot();
    expect(snap.frames).toBe(10);
    expect(snap.avgMs).toBeCloseTo(18.4, 1);
    expect(snap.p95Ms).toBe(40);
    expect(snap.worstMs).toBe(40);
    expect(snap.fps).toBeCloseTo(54.3, 1);
  });

  it("keeps only the latest frames in the window but the whole visit in the summary", () => {
    const s = new FrameStats(4);
    for (let i = 0; i < 4; i++) s.push(50);
    for (let i = 0; i < 4; i++) s.push(10);
    expect(s.snapshot().avgMs).toBe(10);
    const sum = s.summary();
    expect(sum.frames).toBe(8);
    expect(sum.avgMs).toBe(30);
    expect(sum.overBudget).toBe(0.5);
    expect(sum.overFloor).toBe(0.5);
  });

  it("ignores stalls, zero and bad values", () => {
    const s = new FrameStats();
    s.push(0);
    s.push(-3);
    s.push(Number.NaN);
    s.push(5000);
    expect(s.summary().frames).toBe(0);
    expect(s.snapshot().fps).toBe(0);
  });
});

describe("helpers", () => {
  it("grades frame time against the 60 / 30 fps budgets", () => {
    expect(budgetLevel(16.6)).toBe("ok");
    expect(budgetLevel(25)).toBe("warn");
    expect(budgetLevel(40)).toBe("bad");
  });

  it("opens from the URL first, then the stored toggle", () => {
    expect(initialStatsOpen("?stats", null)).toBe(true);
    expect(initialStatsOpen("?a=1&stats=1", "0")).toBe(true);
    expect(initialStatsOpen("?stats=0", "1")).toBe(false);
    expect(initialStatsOpen("", "1")).toBe(true);
    expect(initialStatsOpen("?statsx", null)).toBe(false);
  });

  it("reports only visits with enough frames", () => {
    const s = new FrameStats();
    for (let i = 0; i < 119; i++) s.push(16);
    expect(shouldReportSession(s.summary())).toBe(false);
    s.push(16);
    expect(shouldReportSession(s.summary())).toBe(true);
  });

  it("formats counts", () => {
    expect(fmtCount(950)).toBe("950");
    expect(fmtCount(12_340)).toBe("12.3k");
    expect(fmtCount(2_500_000)).toBe("2.5M");
    expect(fmtCount(999_960)).toBe("1M");
    expect(fmtCount(999.6)).toBe("1k");
  });
});

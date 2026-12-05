import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act as rtlAct } from "@testing-library/react";
import { useActExpression } from "./useActExpression";
import { ACT_EVENT } from "@/lib/actTags";

describe("useActExpression", () => {
  afterEach(() => vi.useRealTimers());

  it("shows the expression for its duration, then clears", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useActExpression());
    rtlAct(() => result.current.applyAct({ expression: "happy", duration: 2, at: 0 }, "c1"));
    expect(result.current.actExpression).toEqual({ characterId: "c1", expression: "happy" });
    rtlAct(() => vi.advanceTimersByTime(1999));
    expect(result.current.actExpression).not.toBeNull();
    rtlAct(() => vi.advanceTimersByTime(1));
    expect(result.current.actExpression).toBeNull();
  });

  it("a newer act replaces the older one and its timer", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useActExpression());
    rtlAct(() => result.current.applyAct({ expression: "happy", duration: 1, at: 0 }, "c1"));
    rtlAct(() => result.current.applyAct({ expression: "sad", duration: 3, at: 9 }, "c1"));
    rtlAct(() => vi.advanceTimersByTime(1500));
    expect(result.current.actExpression?.expression).toBe("sad");
    rtlAct(() => vi.advanceTimersByTime(1500));
    expect(result.current.actExpression).toBeNull();
  });

  it("sends gesture-only acts to the world without changing the face", () => {
    const seen = [];
    const listener = (e) => seen.push(e.detail);
    window.addEventListener(ACT_EVENT, listener);
    const { result } = renderHook(() => useActExpression());
    rtlAct(() => result.current.applyAct({ expression: "happy", duration: 6, at: 0 }, "c2"));
    rtlAct(() => result.current.applyAct({ expression: null, motion: "wave", duration: 4, at: 5 }, "c2"));
    window.removeEventListener(ACT_EVENT, listener);
    expect(result.current.actExpression).toEqual({ characterId: "c2", expression: "happy" });
    expect(seen[1]).toEqual({ expression: null, motion: "wave", duration: 4, at: 5, characterId: "c2" });
  });
});

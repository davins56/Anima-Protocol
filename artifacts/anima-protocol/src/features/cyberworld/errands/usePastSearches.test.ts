import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/search/searchHistory", () => ({ listPastSearches: list }));

import { usePastSearches } from "./usePastSearches";

describe("usePastSearches", () => {
  it("loads nothing while off", () => {
    list.mockReset();
    const { result } = renderHook(() => usePastSearches("c1", false));
    expect(result.current.status).toBe("idle");
    expect(list).not.toHaveBeenCalled();
  });

  it("drops a late answer for the previous companion", async () => {
    list.mockReset();
    let finishOld: (v: unknown) => void = () => {};
    list.mockImplementationOnce(() => new Promise((r) => (finishOld = r)));
    list.mockResolvedValueOnce({ ok: true, searches: [{ id: "new", query: "q2", status: "ok", result_count: 0, results: [], created_at: "" }] });
    const { result, rerender } = renderHook(({ who }) => usePastSearches(who, true), { initialProps: { who: "c1" } });
    rerender({ who: "c2" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    finishOld({ ok: true, searches: [{ id: "old", query: "q1", status: "ok", result_count: 0, results: [], created_at: "" }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.searches.map((s) => s.id)).toEqual(["new"]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

let resolveList: (v: unknown) => void = () => {};
vi.mock("@/lib/tools/toolsApi", () => ({
  listToolActions: vi.fn(() => new Promise((r) => (resolveList = r))),
}));
const onFrame = vi.fn();
const adoptDone = vi.fn();
vi.mock("@/lib/tools/useToolActions", () => ({
  useToolActions: () => ({ actions: {}, server: { killed: false, disabled: false }, onFrame, adoptDone }),
}));

import { listToolActions } from "@/lib/tools/toolsApi";
import { useErrandLog } from "./useErrandLog";

describe("useErrandLog", () => {
  it("drops a list response that lands after the desk closed", async () => {
    const { rerender, result } = renderHook(({ on }) => useErrandLog("c1", on), { initialProps: { on: true } });
    expect(listToolActions).toHaveBeenCalledWith("c1", 20);
    rerender({ on: false });
    await act(async () => {
      resolveList({ ok: true, status: "ok", actions: [{ action_id: "a1", seq: 1, event: "started", tool: "web_read" }] });
    });
    expect(onFrame).not.toHaveBeenCalled();
    expect(adoptDone).not.toHaveBeenCalled();
    expect(result.current.order).toEqual([]);
  });
});

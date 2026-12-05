import { describe, expect, it } from "vitest";
import { activeErrandsFrom, errandThought } from "./activeErrands";

const frame = (o: Record<string, unknown>) => ({ action_id: "a", tool: "web_read", seq: 1, event: "started", summary: "Read a page", character_id: "c1", ...o });

describe("activeErrandsFrom", () => {
  it("keeps the newest running errand per companion and skips finished ones", () => {
    const m = activeErrandsFrom([
      frame({ action_id: "a3", character_id: "c1", event: "progress", summary: "Newest" }),
      frame({ action_id: "a2", character_id: "c1", event: "started", summary: "Older" }),
      frame({ action_id: "a4", character_id: "c2", event: "succeeded" }),
      frame({ action_id: "a5", character_id: "c3", event: "confirmation_required", tool: "webhook" }),
      frame({ action_id: "a6", character_id: undefined }),
      null,
      "junk",
    ]);
    expect([...m.keys()].sort()).toEqual(["c1", "c3"]);
    expect(m.get("c1")).toEqual({ actionId: "a3", tool: "web_read", summary: "Newest", waiting: false });
    expect(m.get("c3")?.waiting).toBe(true);
  });

  it("writes a short thought", () => {
    expect(errandThought({ summary: "Find cheap flights", waiting: false })).toBe("⌨ On your errand: Find cheap flights");
    expect(errandThought({ summary: "x".repeat(60), waiting: true })).toMatch(/^⏸ Needs your OK: x{39}…$/);
  });
});

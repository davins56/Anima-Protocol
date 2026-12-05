import { describe, expect, it } from "vitest";
import { activeErrandsFrom, errandThought } from "./activeErrands";

const frame = (o: Record<string, unknown>) => ({ action_id: "a", tool: "web_read", seq: 1, event: "started", summary: "Read a page", character_id: "c1", ...o });

describe("activeErrandsFrom", () => {
  it("keeps the newest running errand per companion and skips finished ones", () => {
    const m = activeErrandsFrom([
      frame({ action_id: "a3", character_id: "c1", event: "progress", summary: "Newest" }),
      frame({ action_id: "a2", character_id: "c1", event: "started", summary: "Older" }),
      frame({ action_id: "a4", character_id: "c2", event: "succeeded" }),
      frame({ action_id: "a5", character_id: "c3", event: "confirmation_required", tool: "webhook", confirmation: { id: "k", request_hash: "h", expires_at: "2999-01-01T00:00:00Z" } }),
      frame({ action_id: "a6", character_id: undefined }),
      null,
      "junk",
    ]);
    expect([...m.keys()].sort()).toEqual(["c1", "c3"]);
    expect(m.get("c1")).toEqual({ actionId: "a3", tool: "web_read", summary: "Newest", waiting: false });
    expect(m.get("c3")?.waiting).toBe(true);
  });

  it("drops a confirmation that has expired", () => {
    const now = Date.UTC(2026, 11, 5, 18, 0, 0);
    const conf = (exp: number) => ({ id: "k", request_hash: "h", expires_at: new Date(exp).toISOString() });
    const m = activeErrandsFrom(
      [
        frame({ action_id: "a1", character_id: "c1", tool: "webhook", event: "confirmation_required", confirmation: conf(now - 1000) }),
        frame({ action_id: "a2", character_id: "c2", tool: "webhook", event: "confirmation_required", confirmation: conf(now + 60_000) }),
      ],
      now,
    );
    expect([...m.keys()]).toEqual(["c2"]);
  });

  it("prefers an older errand waiting for OK over a newer running one", () => {
    const m = activeErrandsFrom([
      frame({ action_id: "a2", character_id: "c1", event: "progress", summary: "Running" }),
      frame({ action_id: "a1", character_id: "c1", tool: "webhook", event: "confirmation_required", summary: "Needs OK", confirmation: { id: "k", request_hash: "h", expires_at: "2999-01-01T00:00:00Z" } }),
    ]);
    expect(m.get("c1")).toMatchObject({ actionId: "a1", waiting: true });
  });

  it("writes a short thought", () => {
    expect(errandThought({ summary: "Find cheap flights", waiting: false })).toBe("⌨ On your errand: Find cheap flights");
    expect(errandThought({ summary: "x".repeat(60), waiting: true })).toMatch(/^⏸ Needs your OK: x{39}…$/);
    // Never splits an emoji in half.
    const t = errandThought({ summary: `${"x".repeat(38)}🚌🚌🚌`, waiting: false });
    expect(t.endsWith("🚌…")).toBe(true);
  });
});

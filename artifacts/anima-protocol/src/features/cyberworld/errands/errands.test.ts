import { describe, expect, it } from "vitest";
import { applyToolFrame, type ToolAction } from "@/lib/tools/toolFrames";
import { consumeComposePrefill } from "@/lib/dreamJournal";
import { isWalkable } from "../collision";
import { buildLandingArea, buildWorld, DESK_POINT, LANDING_AREA_ID, nearErrandDesk, validateWorld } from "../areas";
import { MOCK_ANIMAS } from "../mockAnimas";
import { buildErrandCommand, confirmReview, errandChatPath, errandUrl, sortErrandLog } from "./errands";

const FUTURE = new Date(Date.now() + 60_000).toISOString();

function action(frame: Record<string, unknown>): ToolAction {
  const map = applyToolFrame({}, { action_id: "a1", seq: 1, event: "confirmation_required", tool: "browser", ...frame });
  return map[String(frame.action_id ?? "a1")];
}

describe("errand commands", () => {
  it("builds /read with an https address, adding the scheme", () => {
    expect(buildErrandCommand("read", { url: "example.com/menu" })).toEqual({ ok: true, command: "/read https://example.com/menu" });
  });

  it("refuses non-web and credentialed addresses", () => {
    expect(errandUrl("javascript:alert(1)")).toBeNull();
    expect(errandUrl("file:///etc/passwd")).toBeNull();
    expect(errandUrl("https://user:pw@example.com")).toBeNull();
    expect(buildErrandCommand("read", { url: "" }).ok).toBe(false);
  });

  it("keeps a command on one line so it can't smuggle a second instruction", () => {
    const r = buildErrandCommand("search", { query: "cheap flights\n/webhook pay" });
    expect(r).toEqual({ ok: true, command: "/search cheap flights /webhook pay" });
  });

  it("checks webhook names and needs instructions for a site errand", () => {
    expect(buildErrandCommand("webhook", { name: "bad name!" }).ok).toBe(false);
    expect(buildErrandCommand("webhook", { name: "groceries", note: "milk" })).toEqual({ ok: true, command: "/webhook groceries milk" });
    expect(buildErrandCommand("browse", { url: "https://shop.example" }).ok).toBe(false);
  });

  it("refuses an errand longer than the chat prefill keeps", () => {
    expect(buildErrandCommand("search", { query: "x".repeat(600) }).ok).toBe(false);
  });

  it("puts the command in the chat box (never sent) for the chosen companion", () => {
    const path = errandChatPath("/read https://example.com/", "c1", "s9");
    expect(path.startsWith("/chat/s9?")).toBe(true);
    const taken = consumeComposePrefill(path.slice(path.indexOf("?")));
    expect(taken).toMatchObject({ text: "/read https://example.com/", characterId: "c1" });
  });
});

describe("confirm review", () => {
  it("shows amount, target and an explicit approval line for a purchase", () => {
    const a = action({
      confirmation: { id: "k1", request_hash: "h", action_kind: "purchase", target: "shop.example", payload_summary: "2 tickets", amount: 42, currency: "USD", expires_at: FUTURE },
    });
    const r = confirmReview(a)!;
    expect(r.kind).toBe("purchase");
    expect(r.blocked).toBeNull();
    expect(r.lines.join("\n")).toContain("shop.example");
    expect(r.lines.some((l) => l.startsWith("Amount:") && l.includes("42"))).toBe(true);
    expect(r.approveLabel).toMatch(/I approve paying .*42.* to shop\.example/);
  });

  it("blocks a purchase that carries no amount", () => {
    const a = action({ confirmation: { id: "k1", request_hash: "h", action_kind: "purchase", target: "shop.example", expires_at: FUTURE } });
    expect(confirmReview(a)!.blocked).toMatch(/no amount/);
  });

  it("blocks a purchase with a missing or made-up currency", () => {
    for (const currency of [undefined, "", "usd", "ZZ", "DOLLARS"]) {
      const a = action({ confirmation: { id: "k1", request_hash: "h", action_kind: "purchase", target: "shop.example", amount: 5, currency, expires_at: FUTURE } });
      expect(confirmReview(a)!.blocked).toMatch(/currency/);
    }
  });

  it("blocks a request with no valid expiry", () => {
    const a = action({ tool: "webhook", confirmation: { id: "k1", request_hash: "h", action_kind: "send", target: "h.example", expires_at: "soon" } });
    expect(confirmReview(a)!.blocked).toMatch(/no valid expiry/);
  });

  it("treats any amount as a purchase, whatever the kind says", () => {
    const a = action({ confirmation: { id: "k1", request_hash: "h", action_kind: "submit", target: "x.example", amount: 5, currency: "EUR", expires_at: FUTURE } });
    expect(confirmReview(a)!.kind).toBe("purchase");
  });

  it("asks for a review on other changing actions too", () => {
    const a = action({ tool: "webhook", confirmation: { id: "k1", request_hash: "h", action_kind: "send", target: "hooks.example", payload_summary: "milk", expires_at: FUTURE } });
    const r = confirmReview(a)!;
    expect(r.kind).toBe("change");
    expect(r.approveLabel).toBe("I approve this send to hooks.example");
  });

  it("blocks an expired request and has nothing to review for read-only tools", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    expect(confirmReview(action({ confirmation: { id: "k1", request_hash: "h", action_kind: "submit", expires_at: past } }))!.blocked).toMatch(/expired/);
    expect(confirmReview(action({ tool: "web_read", confirmation: { id: "k1", request_hash: "h", expires_at: FUTURE } }))).toBeNull();
    expect(confirmReview(action({ event: "started", confirmation: undefined }))).toBeNull();
  });
});

describe("errand log order", () => {
  it("puts waiting first, then running, then finished, newest first", () => {
    const mk = (id: string, event: string) => applyToolFrame({}, { action_id: id, seq: 1, event, tool: "web_read" })[id];
    const list = [mk("old-done", "succeeded"), mk("new-done", "failed"), mk("run", "started"), mk("wait", "denied")];
    list[3] = { ...list[3], event: "confirmation_required" };
    const sorted = sortErrandLog(list, ["new-done", "wait", "run", "old-done"]).map((a) => a.action_id);
    expect(sorted).toEqual(["wait", "run", "new-done", "old-done"]);
  });
});

describe("errand desk area", () => {
  it("is the old landing area, renamed, with a reachable desk", () => {
    const area = buildLandingArea();
    expect(area.id).toBe(LANDING_AREA_ID);
    expect(area.label).toBe("Errand Desk");
    expect(isWalkable(area, DESK_POINT)).toBe(true);
    expect(nearErrandDesk(LANDING_AREA_ID, DESK_POINT)).toBe(true);
    expect(nearErrandDesk("market", DESK_POINT)).toBe(false);
    expect(nearErrandDesk(LANDING_AREA_ID, area.spawn)).toBe(false);
    expect(validateWorld(buildWorld(MOCK_ANIMAS))).toEqual([]);
  });
});

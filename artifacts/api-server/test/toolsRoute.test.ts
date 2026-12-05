/**
 * /api/tools: gates, settings, confirm/deny/stop, list and SSE replay, against
 * the in-memory tool store. Pure: no Postgres; also listed in vitest.unit.config.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

vi.mock("@clerk/express", () => ({
  getAuth: (req: { headers: Record<string, string | undefined> }) => ({ userId: req.headers["x-test-user"] ?? null }),
}));

import { createToolsRouter } from "../src/routes/tools";
import { createMemoryToolStore, type MemoryToolStore } from "../src/lib/tools/toolStore";
import { registerToolExecutor, startToolAction, type ToolExecutor } from "../src/lib/tools/toolActions";
import { CLOUDFLARE_RUNTIME_ENV_NAMES } from "../src/lib/cloudflareEnv";

const OWNER = "user_owner1";
const OTHER = "user_other2";
const CHAR = "char-a";
const env: NodeJS.ProcessEnv = {};
let clock = Date.parse("2026-12-05T12:00:00.000Z");
const now = () => clock;
let store: MemoryToolStore = createMemoryToolStore(now);

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/tools",
    // Store is swapped per test through the proxy below.
    createToolsRouter({
      store: new Proxy({} as MemoryToolStore, { get: (_t, k) => (store as unknown as Record<string | symbol, unknown>)[k] }),
      env,
      now,
      ownsCharacter: async (u, c) => u === OWNER && c === CHAR,
      rateLimit: (_req, _res, next) => next(),
      pollMs: 5,
      streamMs: 200,
    }),
  );
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  registerToolExecutor("webhook", null);
  registerToolExecutor("web_read", null);
});

beforeEach(() => {
  for (const k of Object.keys(env)) delete env[k];
  env.ANIMA_TOOLS = "on";
  clock = Date.parse("2026-12-05T12:00:00.000Z");
  store = createMemoryToolStore(now);
  registerToolExecutor("webhook", null);
  registerToolExecutor("web_read", null);
});

async function call(method: string, path: string, body?: unknown, user: string | null = OWNER) {
  const res = await fetch(`${base}/tools${path}`, {
    method,
    headers: { ...(user ? { "x-test-user": user } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const textBody = await res.text();
  let json: Record<string, any> | null = null;
  try {
    json = JSON.parse(textBody);
  } catch {
    json = null;
  }
  return { status: res.status, json, text: textBody };
}

const turn = { conversationId: "sess-1", turnId: "turn-1", triggerKind: "command" as const };

async function allow(tool: "webhook" | "web_read", extra: { confirm_all?: boolean; daily_limit?: number | null } = {}) {
  await store.upsertPermission(OWNER, CHAR, { tool, allowed: true, confirm_all: extra.confirm_all ?? false, daily_limit: extra.daily_limit ?? null });
}

async function pendingWebhook(executor: ToolExecutor = async () => ({ ok: true, summary: "Sent", result: { count: 1 } })) {
  registerToolExecutor("webhook", executor);
  await allow("webhook");
  const out = await startToolAction(
    { store, env, now },
    {
      userId: OWNER,
      characterId: CHAR,
      ...turn,
      tool: "webhook",
      request: { name: "lights" },
      summary: "Call webhook lights",
      confirm: { actionKind: "webhook_call", target: "lights", payloadSummary: '{"on":true}' },
    },
  );
  expect(out.frame.event).toBe("confirmation_required");
  return out;
}

describe("gates", () => {
  it("401 without a user, 503 tools_disabled with the flag off, 503 schema missing", async () => {
    expect((await call("GET", `/settings?character_id=${CHAR}`, undefined, null)).status).toBe(401);
    delete env.ANIMA_TOOLS;
    expect(await call("POST", "/stop", {})).toMatchObject({ status: 503, json: { error: "tools_disabled" } });
    env.ANIMA_TOOLS = "on";
    store.ready = false;
    expect(await call("GET", "/actions")).toMatchObject({ status: 503, json: { error: "tools_schema_missing" } });
  });

  it("declares its Worker settings", () => {
    expect(CLOUDFLARE_RUNTIME_ENV_NAMES).toContain("ANIMA_TOOLS");
    expect(CLOUDFLARE_RUNTIME_ENV_NAMES).toContain("ANIMA_TOOLS_KILL");
  });
});

describe("settings", () => {
  it("reads defaults: nothing allowed, confirmations forced for webhook and browser", async () => {
    const res = await call("GET", `/settings?character_id=${CHAR}`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ character_id: CHAR, killed: false, killed_by: null });
    const byTool = Object.fromEntries(res.json!.tools.map((t: any) => [t.tool, t]));
    expect(byTool.web_read).toMatchObject({ enabled: false, requires_confirmation: false, daily_limit_is_default: true });
    expect(byTool.webhook).toMatchObject({ enabled: false, requires_confirmation: true });
  });

  it("404 for someone else's companion, 400 without character_id", async () => {
    expect((await call("GET", `/settings?character_id=${CHAR}`, undefined, OTHER)).status).toBe(404);
    expect((await call("GET", `/settings`)).status).toBe(400);
  });

  it("writes permissions and the per-user kill switch", async () => {
    const res = await call("PUT", "/settings", {
      character_id: CHAR,
      tools: [{ tool: "web_read", enabled: true, daily_limit: 3 }],
      tools_killed: true,
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ killed: true, killed_by: "user" });
    expect(res.json!.tools.find((t: any) => t.tool === "web_read")).toMatchObject({ enabled: true, daily_limit: 3, remaining: 3 });
    expect((await call("PUT", "/settings", { character_id: CHAR, tools: [{ tool: "web_read", daily_limit: 501 }] })).status).toBe(400);
    expect((await call("PUT", "/settings", { character_id: CHAR, tools: [{ tool: "shell" }] })).status).toBe(400);
  });

  it("reports the global kill switch", async () => {
    env.ANIMA_TOOLS_KILL = "1";
    const res = await call("GET", `/settings?character_id=${CHAR}`);
    expect(res.json).toMatchObject({ killed: true, killed_by: "global" });
  });
});

describe("runner", () => {
  it("denies when not allowed, when killed, and past the daily limit", async () => {
    registerToolExecutor("web_read", async () => ({ ok: true, result: { title: "T" } }));
    const input = { userId: OWNER, characterId: CHAR, ...turn, tool: "web_read" as const, request: { url: "https://example.com" }, summary: "Read example.com" };
    expect((await startToolAction({ store, env, now }, input)).frame).toMatchObject({ event: "denied", reason: "not_allowed" });
    await allow("web_read", { daily_limit: 1 });
    const ok = await startToolAction({ store, env, now }, input);
    expect(ok.frame).toMatchObject({ event: "succeeded", seq: 2, summary: "Read example.com", result: { title: "T" } });
    expect((await startToolAction({ store, env, now }, input)).frame).toMatchObject({ event: "denied", reason: "limit" });
    env.ANIMA_TOOLS_KILL = "true";
    expect((await startToolAction({ store, env, now }, input)).frame).toMatchObject({ event: "denied", reason: "killed" });
  });

  it("requires the user's turn, and names it on every row", async () => {
    await allow("web_read");
    registerToolExecutor("web_read", async () => ({ ok: true }));
    await expect(
      startToolAction({ store, env, now }, { userId: OWNER, characterId: CHAR, conversationId: null, turnId: null, triggerKind: "command", tool: "web_read", request: {}, summary: "x" }),
    ).rejects.toThrow(/user turn/);
    await startToolAction({ store, env, now }, { userId: OWNER, characterId: CHAR, ...turn, tool: "web_read", request: {}, summary: "x" });
    expect(store.log.every((r) => r.turn_id === "turn-1" && r.user_message_id === "turn-1:user")).toBe(true);
  });

  it("logs failed with the executor's reason and host", async () => {
    await allow("web_read");
    registerToolExecutor("web_read", async () => ({ ok: false, reason: "ssrf_blocked", target_host: "10.0.0.1" }));
    const out = await startToolAction({ store, env, now }, { userId: OWNER, characterId: CHAR, ...turn, tool: "web_read", request: {}, summary: "x" });
    expect(out.frame).toMatchObject({ event: "failed", reason: "ssrf_blocked" });
    expect(store.log.at(-1)).toMatchObject({ target_host: "10.0.0.1" });
  });
});

describe("decisions", () => {
  it("confirm runs the action; replay shows started → succeeded", async () => {
    const { actionId, frame } = await pendingWebhook();
    const c = frame.confirmation!;
    expect(c.request_hash).toMatch(/^[0-9a-f]{64}$/);
    const res = await call("POST", `/actions/${actionId}/confirm`, { confirmation_id: c.id, decision: "confirm", request_hash: c.request_hash });
    expect(res).toMatchObject({ status: 200, json: { status: "started", action: { event: "started", seq: 2 } } });
    const replay = await call("GET", `/actions/${actionId}/events?after_seq=1`);
    expect(replay.status).toBe(200);
    const frames = replay.text
      .split("\n\n")
      .filter((b) => b.includes("data:"))
      .map((b) => JSON.parse(b.split("data: ")[1]).tool);
    expect(frames.map((f: any) => f.event)).toEqual(["started", "succeeded"]);
    expect(frames[1]).toMatchObject({ summary: "Sent", result: { count: 1 } });
    // Second decision is too late.
    const again = await call("POST", `/actions/${actionId}/confirm`, { confirmation_id: c.id, decision: "deny", request_hash: c.request_hash });
    expect(again.status).toBe(409);
  });

  it("412 when the hash differs, 410 once expired, 423 under the kill switch", async () => {
    const { actionId, frame } = await pendingWebhook();
    const c = frame.confirmation!;
    const body = { confirmation_id: c.id, decision: "confirm", request_hash: "0".repeat(64) };
    expect((await call("POST", `/actions/${actionId}/confirm`, body)).json).toMatchObject({ error: "changed" });
    env.ANIMA_TOOLS_KILL = "on";
    expect(await call("POST", `/actions/${actionId}/confirm`, { ...body, request_hash: c.request_hash })).toMatchObject({
      status: 423,
      json: { error: "killed", killed: true },
    });
    delete env.ANIMA_TOOLS_KILL;
    clock += 11 * 60 * 1000;
    const late = await call("POST", `/actions/${actionId}/confirm`, { ...body, request_hash: c.request_hash });
    expect(late).toMatchObject({ status: 410, json: { error: "expired", action: { event: "expired" } } });
  });

  it("deny works under the kill switch and logs user_denied", async () => {
    const { actionId, frame } = await pendingWebhook();
    env.ANIMA_TOOLS_KILL = "on";
    const res = await call("POST", `/actions/${actionId}/confirm`, { confirmation_id: frame.confirmation!.id, decision: "deny", request_hash: "" });
    expect(res.json).toMatchObject({ status: "denied", action: { event: "denied", reason: "user_denied" } });
    expect(store.confirmations[0].status).toBe("denied");
  });

  it("another user's action is not found", async () => {
    const { actionId, frame } = await pendingWebhook();
    const res = await call(
      "POST",
      `/actions/${actionId}/confirm`,
      { confirmation_id: frame.confirmation!.id, decision: "confirm", request_hash: frame.confirmation!.request_hash },
      OTHER,
    );
    expect(res.status).toBe(404);
    expect((await call("GET", `/actions/${actionId}/events`, undefined, OTHER)).status).toBe(404);
  });

  it("stop cancels a pending confirmation; stop all stops every open action", async () => {
    const a = await pendingWebhook();
    const res = await call("POST", `/actions/${a.actionId}/stop`, {});
    expect(res.json).toMatchObject({ status: "stopped", action: { event: "stopped", reason: "user_stop" } });
    expect(store.confirmations[0].status).toBe("cancelled");
    expect((await call("POST", `/actions/${a.actionId}/stop`, {})).status).toBe(409);
    const b = await pendingWebhook();
    const all = await call("POST", "/stop", {});
    expect(all.json).toMatchObject({ status: "stopped", stopped: [b.actionId], count: 1 });
  });

  it("stop during a run wins over the executor's result", async () => {
    let release: () => void = () => {};
    const { actionId, frame } = await pendingWebhook(
      ({ signal }) =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
          signal.addEventListener("abort", () => resolve({ ok: false, reason: "user_stop" }));
        }),
    );
    await call("POST", `/actions/${actionId}/confirm`, { confirmation_id: frame.confirmation!.id, decision: "confirm", request_hash: frame.confirmation!.request_hash });
    const stop = await call("POST", `/actions/${actionId}/stop`, {});
    expect(stop.json).toMatchObject({ action: { event: "stopped" } });
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(store.log.filter((r) => r.action_id === actionId).map((r) => r.event)).toEqual(["confirmation_required", "started", "stopped"]);
  });
});

describe("review fixes", () => {
  it("confirm re-checks permission and the daily limit", async () => {
    const a = await pendingWebhook();
    await store.upsertPermission(OWNER, CHAR, { tool: "webhook", allowed: false, confirm_all: false, daily_limit: null });
    const c = a.frame.confirmation!;
    const res = await call("POST", `/actions/${a.actionId}/confirm`, { confirmation_id: c.id, decision: "confirm", request_hash: c.request_hash });
    expect(res.json).toMatchObject({ status: "denied", action: { event: "denied", reason: "not_allowed" } });
    expect(store.log.some((r) => r.action_id === a.actionId && r.event === "started")).toBe(false);

    const b = await pendingWebhook();
    await allow("webhook", { daily_limit: 0 });
    const cb = b.frame.confirmation!;
    const res2 = await call("POST", `/actions/${b.actionId}/confirm`, { confirmation_id: cb.id, decision: "confirm", request_hash: cb.request_hash });
    expect(res2.json).toMatchObject({ status: "denied", action: { reason: "limit" } });
  });

  it("later frames keep the confirmation in lists and replays", async () => {
    const a = await pendingWebhook(async () => ({ ok: true }));
    const c = a.frame.confirmation!;
    await call("POST", `/actions/${a.actionId}/confirm`, { confirmation_id: c.id, decision: "confirm", request_hash: c.request_hash });
    await new Promise((r) => setTimeout(r, 20));
    const list = await call("GET", `/actions?character_id=${CHAR}`);
    expect(list.json!.actions[0]).toMatchObject({ event: "succeeded", confirmation: { id: c.id, status: "confirmed" } });
    const replay = await call("GET", `/actions/${a.actionId}/events?after_seq=0`);
    const frames = replay.text
      .split("\n\n")
      .filter((blk) => blk.includes("data:"))
      .map((blk) => JSON.parse(blk.split("data: ")[1]).tool);
    expect(frames.at(-1)).toMatchObject({ event: "succeeded", confirmation: { id: c.id, status: "confirmed" } });
  });

  it("hashes the stored (truncated) target and summary", async () => {
    registerToolExecutor("webhook", async () => ({ ok: true }));
    await allow("webhook");
    const out = await startToolAction(
      { store, env, now },
      { userId: OWNER, characterId: CHAR, ...turn, tool: "webhook", request: {}, summary: "x", confirm: { actionKind: "send", target: "t".repeat(400), payloadSummary: "p".repeat(5000) } },
    );
    expect(out.frame.confirmation).toMatchObject({ target: "t".repeat(300), payload_summary: "p".repeat(4000) });
    const { requestHash } = await import("../src/lib/tools/toolActions");
    expect(out.frame.confirmation!.request_hash).toBe(
      requestHash({ tool: "webhook", action_kind: "send", target: "t".repeat(300), payload_summary: "p".repeat(4000), amount: null, currency: null, request: { summary: "x" } }),
    );
  });

  it("a stop logged elsewhere aborts the running executor", async () => {
    let aborted = false;
    const { actionId, frame } = await pendingWebhook(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ ok: false, reason: "user_stop" });
          });
        }),
    );
    await call("POST", `/actions/${actionId}/confirm`, { confirmation_id: frame.confirmation!.id, decision: "confirm", request_hash: frame.confirmation!.request_hash });
    // Another instance logs the stop straight into the store.
    const rows = store.log.filter((r) => r.action_id === actionId);
    const first = rows[0];
    await store.appendEvent({ ...first, seq: rows.length + 1, event: "stopped", reason: "user_stop", request: {}, confirmation_id: null });
    await new Promise((r) => setTimeout(r, 1300));
    expect(aborted).toBe(true);
  });

  it("PUT rejects a non-array tools value and duplicate tools", async () => {
    expect((await call("PUT", "/settings", { character_id: CHAR, tools: { tool: "web_read" } })).status).toBe(400);
    const dup = await call("PUT", "/settings", { character_id: CHAR, tools: [{ tool: "web_read", enabled: true }, { tool: "web_read", daily_limit: 2 }] });
    expect(dup).toMatchObject({ status: 400, json: { error: "duplicate_tool" } });
    expect((await call("PUT", "/settings", { character_id: CHAR, tools: [{ tool: "web_read", enabled: "false" }] })).status).toBe(400);
  });
});

describe("list and preview", () => {
  it("lists the latest frame per action, newest first, scoped to the companion", async () => {
    const a = await pendingWebhook();
    await call("POST", `/actions/${a.actionId}/stop`, {});
    const b = await pendingWebhook();
    const res = await call("GET", `/actions?character_id=${CHAR}&limit=20`);
    expect(res.json!.actions.map((f: any) => [f.action_id, f.event])).toEqual([
      [b.actionId, "confirmation_required"],
      [a.actionId, "stopped"],
    ]);
    expect(res.json!.actions[0].confirmation).toMatchObject({ target: "lights", status: "pending" });
    expect((await call("GET", `/actions?character_id=char-zzz`)).json).toEqual({ actions: [] });
    expect((await call("GET", `/actions`, undefined, OTHER)).json).toEqual({ actions: [] });
  });

  it("preview is 501 preview_not_available", async () => {
    const a = await pendingWebhook();
    expect(await call("GET", `/actions/${a.actionId}/preview`)).toMatchObject({ status: 501, json: { error: "preview_not_available" } });
  });
});

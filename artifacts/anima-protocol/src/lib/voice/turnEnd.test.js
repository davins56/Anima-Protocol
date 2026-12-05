import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/api/authBridge", () => ({ authHeaders: async (h) => ({ ...h, Authorization: "Bearer t" }) }));

import { checkTurnEnd, createTurnEndDetector } from "./turnEnd";

afterEach(() => vi.useRealTimers());

const flush = () => new Promise((r) => r()).then(() => undefined);

describe("createTurnEndDetector", () => {
  it("sends after a pause when the check says they finished", async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    const check = vi.fn(async () => ({ finished: true }));
    const d = createTurnEndDetector({ onFinished, check, pauseMs: 900, maxQuietMs: 3000 });
    d.update("I had a long day");
    await vi.advanceTimersByTimeAsync(899);
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(check).toHaveBeenCalledWith("I had a long day");
    expect(onFinished).toHaveBeenCalledWith("I had a long day");
  });

  it("keeps listening when they paused mid-thought, then sends after the long quiet", async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    const d = createTurnEndDetector({ onFinished, check: async () => ({ finished: false }), pauseMs: 900, maxQuietMs: 3000 });
    d.update("so I was thinking that");
    await vi.advanceTimersByTimeAsync(1000);
    expect(onFinished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("a new word cancels a pending decision", async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    let release;
    const check = vi.fn(() => new Promise((r) => (release = r)));
    const d = createTurnEndDetector({ onFinished, check, pauseMs: 900, maxQuietMs: 3000 });
    d.update("I went");
    await vi.advanceTimersByTimeAsync(900);
    d.update("I went to the beach");
    release({ finished: true });
    await flush();
    expect(onFinished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(900);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("sends once, and not again until reset", async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    const d = createTurnEndDetector({ onFinished, check: async () => ({ finished: true }), pauseMs: 10, maxQuietMs: 50 });
    d.update("hello there");
    await vi.advanceTimersByTimeAsync(100);
    d.update("hello there again");
    await vi.advanceTimersByTimeAsync(100);
    expect(onFinished).toHaveBeenCalledTimes(1);
    d.reset();
    d.update("next turn");
    await vi.advanceTimersByTimeAsync(100);
    expect(onFinished).toHaveBeenLastCalledWith("next turn");
  });

  it("a failing check counts the pause as the end", async () => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    const d = createTurnEndDetector({
      onFinished,
      check: async () => {
        throw new Error("down");
      },
      pauseMs: 10,
      maxQuietMs: 5000,
    });
    d.update("hi");
    await vi.advanceTimersByTimeAsync(20);
    expect(onFinished).toHaveBeenCalledWith("hi");
  });
});

describe("checkTurnEnd", () => {
  it("posts the text and reads the verdict", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ finished: false, source: "model" }) }));
    expect(await checkTurnEnd("so um", { fetchImpl })).toEqual({ finished: false, source: "model" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toMatch(/\/chat\/turn-end$/);
    expect(JSON.parse(init.body)).toEqual({ text: "so um" });
    expect(init.headers.Authorization).toBe("Bearer t");
  });

  it("treats errors as finished", async () => {
    expect(await checkTurnEnd("x", { fetchImpl: async () => ({ ok: false }) })).toEqual({ finished: true, source: "error" });
    expect(
      await checkTurnEnd("x", {
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    ).toEqual({ finished: true, source: "error" });
  });
});

describe("checkTurnEnd timeout", () => {
  it("covers a slow sign-in token too", async () => {
    vi.useFakeTimers();
    const slowFetch = () => new Promise(() => {});
    const pending = checkTurnEnd("x", { fetchImpl: slowFetch, timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toEqual({ finished: true, source: "timeout" });
  });
});

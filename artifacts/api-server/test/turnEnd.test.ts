import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

vi.mock("@clerk/express", () => ({
  getAuth: (req: { headers: Record<string, string | undefined> }) => ({
    userId: req.headers["x-test-user"] ?? null,
  }),
}));

import turnEndRouter from "../src/routes/turnEnd";
import { judgeTurnEnd, turnEndFromWords, turnEndModel, workersAiTurnEndCompleter } from "../src/lib/turnEnd";
import { resetAiBindingForTests, setAiBinding } from "../src/lib/aiBinding";
import { resetRateLimitStateForTests } from "../src/lib/rateLimit";

describe("turnEndFromWords", () => {
  it("knows a trailing filler or conjunction is not the end", () => {
    for (const t of ["so I was thinking that", "I went to the store and", "um", "it was like,", "wait..."]) {
      expect(turnEndFromWords(t)).toBe(false);
    }
  });

  it("knows short answers and questions are whole turns", () => {
    for (const t of ["yes", "Okay.", "thank you", "what do you think?", "no way!"]) {
      expect(turnEndFromWords(t)).toBe(true);
    }
  });

  it("can't tell from a plain unpunctuated sentence", () => {
    expect(turnEndFromWords("I had a really long day at work today")).toBeNull();
    expect(turnEndFromWords("   ")).toBe(false);
  });
});

describe("judgeTurnEnd", () => {
  const unclear = "I had a really long day at work today";

  it("skips the model when the words decide", async () => {
    const complete = vi.fn();
    expect(await judgeTurnEnd("and then", complete)).toEqual({ finished: false, source: "words" });
    expect(complete).not.toHaveBeenCalled();
  });

  it("asks the model for unclear turns", async () => {
    expect(await judgeTurnEnd(unclear, async () => "NO")).toEqual({ finished: false, source: "model" });
    expect(await judgeTurnEnd(unclear, async () => " yes.")).toEqual({ finished: true, source: "model" });
  });

  it("counts an unclear turn as finished when the model is missing, slow or odd", async () => {
    expect(await judgeTurnEnd(unclear, null)).toEqual({ finished: true, source: "fallback" });
    expect(await judgeTurnEnd(unclear, async () => "maybe")).toEqual({ finished: true, source: "fallback" });
    expect(await judgeTurnEnd(unclear, async () => "NOISE")).toEqual({ finished: true, source: "fallback" });
    expect(await judgeTurnEnd(unclear, async () => "Yesterday")).toEqual({ finished: true, source: "fallback" });
    expect(
      await judgeTurnEnd(unclear, async () => {
        throw new Error("down");
      }),
    ).toEqual({ finished: true, source: "fallback" });
  });

  it("times out a slow Workers AI call", async () => {
    setAiBinding({ run: () => new Promise((resolve) => setTimeout(() => resolve({ response: "NO" }), 200)) });
    try {
      const complete = workersAiTurnEndCompleter();
      expect(await judgeTurnEnd(unclear, complete, 20)).toEqual({ finished: true, source: "fallback" });
    } finally {
      resetAiBindingForTests();
    }
  });

  it("uses the small model by default and can be switched off", () => {
    const prev = process.env.ANIMA_TURN_END_MODEL;
    delete process.env.ANIMA_TURN_END_MODEL;
    expect(turnEndModel()).toMatch(/^@cf\//);
    process.env.ANIMA_TURN_END_MODEL = "off";
    expect(turnEndModel()).toBeNull();
    if (prev === undefined) delete process.env.ANIMA_TURN_END_MODEL;
    else process.env.ANIMA_TURN_END_MODEL = prev;
  });
});

describe("POST /chat/turn-end", () => {
  let server: Server;
  let baseUrl = "";

  beforeAll(async () => {
    const app: Express = express();
    app.use(express.json());
    app.use("/chat/turn-end", turnEndRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    resetRateLimitStateForTests();
    resetAiBindingForTests();
  });

  const post = (body: unknown, user: string | null = "user_1") =>
    fetch(`${baseUrl}/chat/turn-end`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
      body: JSON.stringify(body),
    });

  it("rejects a signed-out caller", async () => {
    expect((await post({ text: "hi" }, null)).status).toBe(401);
  });

  it("rejects a missing or blank text", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ text: "   " })).status).toBe(400);
  });

  it("answers with the verdict", async () => {
    vi.stubEnv("ANIMA_TURN_END_MODEL", "");
    try {
      setAiBinding({ run: async () => ({ response: "NO" }) });
      const res = await post({ text: "I had a really long day at work today" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ finished: false, source: "model" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

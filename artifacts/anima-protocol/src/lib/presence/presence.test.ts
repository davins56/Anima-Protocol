import { beforeEach, describe, expect, it } from "vitest";
import { clearPresence, DEFAULT_PRESENCE_TTL_MS, publishedPresence, publishPresence, resolvePresence } from "./presence";

describe("presence", () => {
  beforeEach(() => clearPresence());

  it("is idle with no signals", () => {
    expect(resolvePresence({})).toBe("idle");
  });

  it("puts the person's OK first, then talking, then background errands", () => {
    expect(resolvePresence({ talking: true, errand: { waiting: true } })).toBe("waiting");
    expect(resolvePresence({ talking: true, errand: { waiting: false } })).toBe("speaking");
    expect(resolvePresence({ published: "thinking", errand: { waiting: false } })).toBe("thinking");
    expect(resolvePresence({ published: "listening", talking: true })).toBe("speaking");
    expect(resolvePresence({ errand: { waiting: false } })).toBe("errand");
  });

  it("expires published states", () => {
    publishPresence("c1", "thinking", 1000, 0);
    expect(publishedPresence("c1", 999)).toBe("thinking");
    expect(publishedPresence("c1", 1000)).toBeNull();
    expect(publishedPresence("c1", 0)).toBeNull();
  });

  it("clears with null and ignores states that only the tool log may set", () => {
    publishPresence("c1", "speaking", undefined, 0);
    publishPresence("c1", null, undefined, 0);
    expect(publishedPresence("c1", 1)).toBeNull();
    publishPresence("c1", "waiting" as never, undefined, 0);
    expect(publishedPresence("c1", 1)).toBeNull();
    // An invalid value leaves a valid published state alone.
    publishPresence("c1", "thinking", undefined, 0);
    publishPresence("c1", "errand" as never, undefined, 0);
    expect(publishedPresence("c1", 1)).toBe("thinking");
  });

  it("falls back to the default ttl for a bad one and caps long ones", () => {
    publishPresence("c1", "listening", Number.NaN, 0);
    expect(publishedPresence("c1", DEFAULT_PRESENCE_TTL_MS - 1)).toBe("listening");
    publishPresence("c2", "listening", 60 * 60_000, 0);
    expect(publishedPresence("c2", 5 * 60_000)).toBeNull();
  });
});

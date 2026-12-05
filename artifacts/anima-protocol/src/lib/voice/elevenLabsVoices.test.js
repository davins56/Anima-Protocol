import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/authBridge", () => ({ authHeaders: async () => ({ Authorization: "Bearer t" }) }));
vi.mock("@/lib/apiOrigin", () => ({ apiUrl: (p) => `/api${p}` }));

import { fetchElevenLabsVoices, resetElevenLabsVoicesCache } from "./elevenLabsVoices";

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe("fetchElevenLabsVoices", () => {
  afterEach(() => resetElevenLabsVoicesCache());

  it("loads the account's voices from GET /api/voices and caches them", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json(200, { voices: [{ voice_id: "v1", name: "Rachel", category: "premade" }, { name: "no id" }] }),
    );
    const first = await fetchElevenLabsVoices(fetchImpl);
    expect(first).toEqual({ voices: [{ voice_id: "v1", name: "Rachel", category: "premade" }], error: null });
    expect(fetchImpl).toHaveBeenCalledWith("/api/voices", expect.objectContaining({ credentials: "include" }));
    await fetchElevenLabsVoices(fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reports why when the server has no key, and retries next time", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(503, { error: "ElevenLabs API key not configured.", voices: [] }));
    expect(await fetchElevenLabsVoices(fetchImpl)).toEqual({ voices: [], error: "ElevenLabs API key not configured." });
    await Promise.resolve();
    await fetchElevenLabsVoices(fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

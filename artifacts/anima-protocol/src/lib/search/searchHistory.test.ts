import { describe, it, expect, vi } from "vitest";

vi.mock("@/api/animaApi", () => ({
  requireChatAuthHeaders: vi.fn(async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: "Bearer test" })),
}));

import { listPastSearches } from "./searchHistory";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("listPastSearches", () => {
  it("asks for one companion's searches with a capped limit and keeps only web links", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        searches: [
          {
            id: "s1",
            query: "tide times",
            status: "ok",
            result_count: 2,
            created_at: "2026-12-05T10:00:00Z",
            results: [
              { title: "Tides", url: "https://tides.example/" },
              { title: "Bad", url: "javascript:alert(1)" },
            ],
          },
          { nope: true },
        ],
      }),
    );
    const res = await listPastSearches("c/1", 900, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toEqual({
      ok: true,
      searches: [
        { id: "s1", query: "tide times", status: "ok", result_count: 2, created_at: "2026-12-05T10:00:00Z", results: [{ title: "Tides", url: "https://tides.example/" }] },
      ],
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/search/history?character_id=c%2F1&limit=50");
    expect(init.method).toBe("GET");
  });

  it("says when the server has no history route yet", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(404, {}));
    const res = await listPastSearches("c1", 20, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toMatchObject({ ok: false, status: 404, message: expect.stringMatching(/may not be yours/) });
  });

  it("treats a body without a searches list as an error, not an empty history", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { oops: true }));
    const res = await listPastSearches("c1", 20, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toMatchObject({ ok: false });
  });

  it("keeps the sign-in message when the session has expired", async () => {
    const { requireChatAuthHeaders } = await import("@/api/animaApi");
    vi.mocked(requireChatAuthHeaders).mockRejectedValueOnce(Object.assign(new Error("Not signed in"), { status: 401 }));
    const fetchImpl = vi.fn();
    const res = await listPastSearches("c1", 20, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toEqual({ ok: false, status: 401, message: "Not signed in" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });
    const res = await listPastSearches("c1", 20, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toMatchObject({ ok: false, status: 0 });
  });
});

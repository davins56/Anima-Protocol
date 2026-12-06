import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, runCompanionSearch } = vi.hoisted(() => ({
  query: vi.fn(),
  runCompanionSearch: vi.fn(),
}));
vi.mock("@workspace/db", () => ({ getPool: () => ({ query }) }));
vi.mock("../src/lib/search/searchService", () => ({ runCompanionSearch }));
vi.mock("../src/lib/initiativeSchema", () => ({ ensureInitiativeSchema: async () => true }));

import { runDueResearchWatches } from "../src/lib/researchInitiatives";

describe("scheduled research watches", () => {
  beforeEach(() => {
    query.mockReset();
    runCompanionSearch.mockReset();
  });

  it("claims a bounded batch and uses the audited search path without writing memories", async () => {
    query.mockResolvedValueOnce({
      rows: [{
        id: "watch-1", user_id: "user-1", character_id: "anima-1",
        initiative_id: "initiative-1", query: "new AI memory isolation papers",
        cadence_hours: 24, character_name: "Serenity",
      }],
    }).mockResolvedValue({ rows: [], rowCount: 1 });
    runCompanionSearch.mockResolvedValue({
      status: "ok", auditId: "audit-1", remaining: 4,
      results: [{ title: "Paper", url: "https://example.org/paper", snippet: "A useful result" }],
    });

    const result = await runDueResearchWatches(999);

    expect(result.claimed).toBe(1);
    expect(runCompanionSearch).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1", characterId: "anima-1", query: "new AI memory isolation papers",
      saveAsMemory: false,
    }));
    expect(query.mock.calls[0][0]).toContain("FOR UPDATE OF w SKIP LOCKED");
    expect(query.mock.calls[0][0]).toContain("i.status = 'active'");
    expect(query.mock.calls[0][1]).toEqual([20]);
    expect(query.mock.calls[2][0]).toContain("anima_initiative_activity");
    expect(query.mock.calls[2][1][4]).toBe("research_completed");
  });

  it("records a failed provider run and continues processing other watches", async () => {
    query.mockResolvedValueOnce({
      rows: [
        { id: "watch-1", user_id: "user-1", character_id: "anima-1", initiative_id: null, query: "first query", cadence_hours: 24, character_name: "A" },
        { id: "watch-2", user_id: "user-2", character_id: "anima-2", initiative_id: null, query: "second query", cadence_hours: 24, character_name: "B" },
      ],
    }).mockResolvedValue({ rows: [], rowCount: 1 });
    runCompanionSearch
      .mockRejectedValueOnce(new Error("provider timeout"))
      .mockResolvedValueOnce({ status: "empty", auditId: "audit-2", remaining: 2, results: [] });

    const result = await runDueResearchWatches(2);

    expect(result.results.map((row: any) => row.status)).toEqual(["error", "empty"]);
    expect(runCompanionSearch).toHaveBeenCalledTimes(2);
  });
});

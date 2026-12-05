import { beforeEach, describe, expect, it, vi } from "vitest";

const queries: { sql: string; params: unknown[] }[] = [];
let rows: unknown[] = [];
let fail: { code?: string } | null = null;
vi.mock("@workspace/db", () => ({
  getPool: () => ({
    query: async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      if (fail) throw fail;
      return { rows };
    },
  }),
}));

import { searchHistory } from "../src/lib/search/searchService";

beforeEach(() => {
  queries.length = 0;
  rows = [];
  fail = null;
});

describe("searchHistory", () => {
  it("reads only this user's rows for this companion, newest first, capped", async () => {
    await searchHistory("u1", "c1", 500);
    const q = queries[0];
    expect(q.sql).toMatch(/WHERE user_id = \$1 AND character_id = \$2/);
    expect(q.sql).toMatch(/ORDER BY created_at DESC LIMIT \$3/);
    expect(q.sql).not.toMatch(/INSERT|UPDATE|DELETE/);
    expect(q.params).toEqual(["u1", "c1", 50]);
  });

  it("returns titles and http(s) links only, at most five", async () => {
    rows = [
      {
        id: "a1",
        query: "tide tables",
        status: "ok",
        result_count: 7,
        results: [
          { title: "Tides", url: "https://noaa.gov/t", snippet: "x" },
          { title: "Bad", url: "javascript:alert(1)" },
          ...Array.from({ length: 6 }, (_, i) => ({ title: `T${i}`, url: `https://e.example/${i}` })),
        ],
        created_at: new Date("2026-12-05T10:00:00Z"),
      },
    ];
    const [item] = await searchHistory("u1", "c1");
    expect(item).toMatchObject({ id: "a1", query: "tide tables", status: "ok", result_count: 7, created_at: "2026-12-05T10:00:00.000Z" });
    expect(item.results[0]).toEqual({ title: "Tides", url: "https://noaa.gov/t" });
    // Unsafe links are dropped before the cap, so they don't use up a slot.
    expect(item.results.map((r) => r.url)).toEqual([
      "https://noaa.gov/t",
      "https://e.example/0",
      "https://e.example/1",
      "https://e.example/2",
      "https://e.example/3",
    ]);
  });

  it("clamps an explicit limit of 0 to 1 and uses 20 when the limit isn't a number", async () => {
    await searchHistory("u1", "c1", 0);
    await searchHistory("u1", "c1", Number("abc"));
    expect(queries.map((q) => q.params[2])).toEqual([1, 20]);
  });

  it("is empty when the table isn't there yet", async () => {
    fail = { code: "42P01" };
    expect(await searchHistory("u1", "c1")).toEqual([]);
  });
});

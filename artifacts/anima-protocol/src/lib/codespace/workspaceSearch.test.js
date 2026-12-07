import { describe, expect, it } from "vitest";
import { groupMatches, searchFiles } from "./workspaceSearch";

const files = [
  { path: "a.js", content: "const Foo = 1;\nlet bar = foo;" },
  { path: ".env", content: "foo=secret" },
  { path: ".sessions/s.json", content: "foo" },
  { path: "live.js", content: "", loaded: false },
];

describe("searchFiles", () => {
  it("finds matches case-insensitively with line numbers", () => {
    const r = searchFiles(files, "foo");
    expect(r.matches).toEqual([
      { path: "a.js", line: 1, text: "const Foo = 1;" },
      { path: "a.js", line: 2, text: "let bar = foo;" },
    ]);
  });
  it("can match case", () => {
    expect(searchFiles(files, "foo", { caseSensitive: true }).matches).toHaveLength(1);
  });
  it("never searches secret files or session snapshots, and counts unloaded files", () => {
    const r = searchFiles(files, "foo");
    expect(r.matches.some((m) => m.path === ".env" || m.path.startsWith(".sessions/"))).toBe(false);
    expect(r.skipped).toBe(1);
  });
  it("returns nothing for an empty query", () => {
    expect(searchFiles(files, "  ").matches).toEqual([]);
  });
  it("groups by file", () => {
    expect(groupMatches(searchFiles(files, "foo").matches)).toHaveLength(1);
  });
});

import { describe, expect, it } from "vitest";
import { approvalFor, isSecretPath } from "./approvalGate";

describe("approval gate", () => {
  const files = [{ path: "a.js", content: "x" }];

  it("lets reads through", () => {
    for (const name of ["list_files", "read_file", "scan_code", "read_repo_file"]) {
      expect(approvalFor(name, { path: "a.js" }, files)).toBeNull();
    }
    expect(approvalFor("run_terminal", { command: "ls" }, files)).toBeNull();
  });

  it("asks before every write, delete, run and mutating command", () => {
    expect(approvalFor("write_file", { path: "a.js", content: "y" }, files).kind).toBe("write");
    expect(approvalFor("write_file", { path: "b.js", content: "y" }, files).title).toMatch(/Create/);
    expect(approvalFor("delete_file", { path: "a.js" }, files).kind).toBe("delete");
    expect(approvalFor("run_code", { mode: "js", path: "a.js" }, files).kind).toBe("run");
    expect(approvalFor("run_terminal", { command: "rm a.js" }, files).kind).toBe("terminal");
    expect(approvalFor("run_terminal", { command: "curl x" }, files).kind).toBe("terminal");
  });

  it("asks about unknown tools instead of allowing them", () => {
    expect(approvalFor("format_disk", {}, files).kind).toBe("other");
  });

  it("spots secret files", () => {
    for (const p of [".env", "app/.env.local", "id_rsa", "server.pem", "x/credentials.json", ".npmrc"]) {
      expect(isSecretPath(p)).toBe(true);
    }
    expect(isSecretPath("src/environment.js")).toBe(false);
  });
});

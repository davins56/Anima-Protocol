import { describe, expect, it } from "vitest";
import { approvalFor, isSecretPath } from "./approvalGate";

describe("approval gate", () => {
  const files = [{ path: "a.js", content: "x" }];

  it("lets reads through", () => {
    for (const name of ["list_files", "read_file", "scan_code", "read_repo_file"]) {
      expect(approvalFor(name, { path: "a.js" }, files)).toBeNull();
    }
    expect(approvalFor("run_terminal", { command: "ls" }, files)).toBeNull();
    expect(approvalFor("list_repo_files", {}, files)).toBeNull();
  });

  it("asks before the repo-file tool aliases too", () => {
    expect(approvalFor("write_repo_file", { path: "a.js", content: "y" }, files).kind).toBe("write");
    expect(approvalFor("delete_repo_file", { path: "a.js" }, files).kind).toBe("delete");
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
    for (const p of ["id_ecdsa", "id_dsa", "id_ed25519"]) expect(isSecretPath(p)).toBe(true);
    for (const p of ["config/api_token.txt", "db-password.yml", "secrets.json", "app/.netrc", " .env ", "foo\\.env"]) {
      expect(isSecretPath(p), p).toBe(true);
    }
    for (const p of ["src/tokenizer.js", "README.md", "src/passwordless.js"]) expect(isSecretPath(p), p).toBe(false);
    expect(isSecretPath("src/environment.js")).toBe(false);
    expect(isSecretPath("secrets/config.json")).toBe(true);
    expect(isSecretPath("app/.ssh/config")).toBe(true);
    expect(isSecretPath("src/tokens/colors.js")).toBe(false);
  });
});

describe("approval previews", () => {
  const files = [{ path: "a.js", content: "one\ntwo\n" }];
  it("shows a real diff for edits to an existing file", () => {
    const card = approvalFor("write_file", { path: "a.js", content: "one\nTWO\n" }, files);
    expect(card.preview).toContain("- 2: two");
    expect(card.preview).toContain("+ 2: TWO");
  });
  it("previews edit_file and always asks", () => {
    const card = approvalFor("edit_file", { path: "a.js", old_text: "two", new_text: "2" }, files);
    expect(card.kind).toBe("write");
    expect(card.preview).toContain("+ 2");
    // never skipped, even when the file is not loaded or the text does not match
    expect(approvalFor("edit_file", { path: "a.js", old_text: "zzz", new_text: "2" }, files).kind).toBe("write");
    expect(approvalFor("edit_file", { path: "unloaded.js", old_text: "x", new_text: "y" }, [{ path: "unloaded.js", content: "", loaded: false }]).kind).toBe("write");
  });
});

describe("unloaded live files", () => {
  it("says the diff is unavailable instead of showing an empty file", () => {
    const card = approvalFor("write_file", { path: "a.js", content: "new" }, [{ path: "a.js", content: "", loaded: false }]);
    expect(card.title).toMatch(/Overwrite/);
    expect(card.detail).toMatch(/no diff is available/);
  });
});

describe("approval preview length", () => {
  it("shows a long file in full and says plainly when something is cut", () => {
    const long = "line\n".repeat(1000); // 5,000 chars: well over the old 1,200 cut
    const card = approvalFor("write_file", { path: "n.js", content: long }, []);
    expect(card.preview).toBe(long);
    const huge = "x".repeat(30000);
    const cut = approvalFor("write_file", { path: "n.js", content: huge }, []);
    expect(cut.preview).toContain("10000 more characters not shown");
  });
});

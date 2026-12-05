// Which agent tool calls need the person's explicit OK before they happen.
//
// Rule: reading never needs approval; anything that writes, deletes, or runs
// does, every single time (no "always allow"). Secret-looking files are never
// readable by the agent at all.

import { classifyCommand } from "./terminal";

const READ_TOOLS = new Set([
  "list_files", "list_repo_files", "read_file", "read_repo_file", "scan_code",
]);

/** `.env`, `.env.local`, keys, certificates: the agent may not read or write these. */
export function isSecretPath(path = "") {
  const name = String(path).split("/").pop().toLowerCase();
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    /\.(pem|key|p12|pfx)$/.test(name) ||
    name === "id_rsa" ||
    name === "id_ed25519" ||
    name === ".npmrc" ||
    name === "credentials.json"
  );
}

/**
 * Returns null when the call can go ahead on its own, otherwise a card to show:
 * { kind, title, detail, preview }.
 */
export function approvalFor(name, args = {}, files = []) {
  if (READ_TOOLS.has(name)) return null;
  const path = String(args.path || "");
  const existing = files.find((f) => f.path === path);

  if (name === "write_file" || name === "write_repo_file") {
    const content = String(args.content ?? "");
    return {
      kind: "write",
      title: existing ? `Edit ${path}` : `Create ${path}`,
      detail: `${content.split("\n").length} lines`,
      preview: content.slice(0, 1200),
    };
  }
  if (name === "delete_file" || name === "delete_repo_file") {
    return { kind: "delete", title: `Delete ${path}`, detail: "This removes the file from the workspace.", preview: "" };
  }
  if (name === "run_code") {
    const target = args.mode === "web" ? "index.html (web preview)" : path || "the active file";
    return { kind: "run", title: `Run ${target}`, detail: `In the browser sandbox, mode ${args.mode || "auto"}`, preview: "" };
  }
  if (name === "run_terminal") {
    const command = String(args.command || "");
    if (classifyCommand(command) === "read") return null;
    return { kind: "terminal", title: "Run terminal command", detail: "Virtual workspace terminal (no host, no network)", preview: command };
  }
  // Unknown tool: ask rather than guess.
  return { kind: "other", title: `Use tool ${name}`, detail: "", preview: JSON.stringify(args).slice(0, 400) };
}

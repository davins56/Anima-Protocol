// Which agent tool calls need the person's explicit OK before they happen.
//
// Rule: reading never needs approval; anything that writes, deletes, or runs
// does, every single time (no "always allow"). Secret-looking files are never
// readable by the agent at all.

import { classifyCommand, lineDiff } from "./terminal";
import { isSecretPath } from "./secretPaths";

export { isSecretPath };

const READ_TOOLS = new Set([
  "list_files", "list_repo_files", "read_file", "read_repo_file", "scan_code",
]);

// Long enough that normal edits are shown in full. Anything longer says plainly
// how much was cut, so nobody approves code they have not seen.
const PREVIEW_MAX = 20000;
function clip(text) {
  if (text.length <= PREVIEW_MAX) return text;
  return `${text.slice(0, PREVIEW_MAX)}\n… ${text.length - PREVIEW_MAX} more characters not shown. Deny and ask for smaller steps if you want to review all of it.`;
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
    if (existing && existing.loaded === false) {
      // Live host file we have not read yet: we cannot show what it replaces.
      return {
        kind: "write",
        title: `Overwrite ${path}`,
        detail: "Replaces an existing file. Its current contents are not loaded, so no diff is available.",
        preview: clip(content),
      };
    }
    const diff = existing ? lineDiff(existing.content ?? "", content) : [];
    return {
      kind: "write",
      title: existing ? `Edit ${path}` : `Create ${path}`,
      detail: existing ? `${diff.length} changed lines` : `${content.split("\n").length} new lines`,
      preview: clip(existing ? diff.join("\n") : content),
    };
  }
  if (name === "edit_file") {
    const from = String(args.old_text ?? "");
    const to = String(args.new_text ?? "");
    // Always ask: in live host mode the file may not be loaded yet, so we cannot tell here whether the edit applies.
    return {
      kind: "write",
      title: `Edit ${path}`,
      detail: "Replace one passage",
      preview: clip(`- ${from.split("\n").join("\n- ")}\n+ ${to.split("\n").join("\n+ ")}`),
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
    return { kind: "terminal", title: "Run terminal command", detail: "Virtual workspace terminal (no host, no installs)", preview: clip(command) };
  }
  // Unknown tool: ask rather than guess.
  return { kind: "other", title: `Use tool ${name}`, detail: "", preview: JSON.stringify(args).slice(0, 400) };
}

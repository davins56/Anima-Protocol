// A small, pure "terminal" for the virtual Codespace workspace.
//
// This is NOT a real shell. It never touches the host, the network, or any
// secret: it only reads and edits the in-browser file list the person pulled
// or imported (`files: [{ path, content }]`). A command returns what to print
// plus any file edits / run request; the caller decides whether to apply them
// (the agent needs the person's approval first, see approvalGate.js).
//
// Supported: help pwd ls tree cat head tail wc grep find echo (with > / >>)
// touch mkdir rm mv cp diff status run clear

import { isSessionPath } from "./projectModel";
import { isSecretPath } from "./secretPaths";

const HELP = [
  "Virtual workspace terminal (not a real shell: no host, no installs; `run` uses the browser sandbox).",
  "  ls [dir]            list files in a folder",
  "  tree                show every file",
  "  cat <file>          print a file",
  "  head|tail [-n N] <file>",
  "  wc <file>           lines / words / chars",
  "  grep [-i] [-n] <text> [dir|file]",
  "  find <text>         files whose path contains text",
  "  echo <text> > <file>   write a file   (>> appends)",
  "  touch <file> | mkdir <dir> | rm <file> | mv <a> <b> | cp <a> <b>",
  "  status              files changed since this workspace was loaded",
  "  diff [file]         line changes since this workspace was loaded",
  "  run <file>          run a .js / .py file, or index.html, in the sandbox",
  "  clear",
];

const READ_ONLY = new Set([
  "help", "pwd", "ls", "tree", "cat", "head", "tail", "wc", "grep", "find",
  "status", "diff", "clear", "echo",
]);
const WRITES = new Set(["touch", "mkdir", "rm", "mv", "cp"]);

/** Split a command line into words, honouring '…' and "…" quotes. */
export function tokenize(line = "") {
  const out = [];
  let cur = "";
  let quote = null;
  let started = false;
  for (const ch of String(line)) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || cur) out.push(cur);
      cur = "";
      started = false;
    } else if (ch === ">" ) {
      if (started || cur) out.push(cur);
      cur = "";
      started = false;
      if (out[out.length - 1] === ">") out[out.length - 1] = ">>";
      else out.push(">");
    } else {
      cur += ch;
      started = true;
    }
  }
  if (started || cur) out.push(cur);
  return out;
}

function clean(path = "") {
  return String(path).replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

// A path the terminal may not write: outside the workspace, a saved session
// snapshot, or a secret-looking file.
function unsafe(path) {
  const p = clean(path);
  return !p || p.split("/").some((s) => s === ".." || s === "") || isSessionPath(p) || isSecretPath(p);
}

// Lines of a file without the empty piece after a final newline.
function linesOf(content = "") {
  const parts = content.split("\n");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function visible(files) {
  return files.filter((f) => !isSessionPath(f.path) && !isSecretPath(f.path));
}

/** True when the line uses shell syntax this terminal does not support (pipes, chaining, substitution, input redirect). */
export function hasShellSyntax(line = "") {
  let quote = null;
  const s = String(line);
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if ("|;&`<".includes(ch) || (ch === "$" && s[i + 1] === "(")) return true;
  }
  return false;
}

/**
 * What kind of command is this? "read" never changes anything; "write" edits
 * files; "run" executes code; "unknown" is rejected.
 */
export function classifyCommand(line = "") {
  if (hasShellSyntax(line)) return "unknown";
  const words = tokenize(line);
  const name = words[0];
  if (!name) return "read";
  if (name === "run") return "run";
  if (words.includes(">") || words.includes(">>")) return "write";
  if (WRITES.has(name)) return "write";
  if (READ_ONLY.has(name)) return "read";
  return "unknown";
}

export function lineDiff(before = "", after = "") {
  const a = before.split("\n");
  const b = after.split("\n");
  const out = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (a[i] === b[i]) continue;
    if (a[i] !== undefined) out.push(`- ${i + 1}: ${a[i]}`);
    if (b[i] !== undefined) out.push(`+ ${i + 1}: ${b[i]}`);
  }
  return out;
}

/** Changed files between a baseline snapshot and now. */
export function changedFiles(files = [], baseline = []) {
  const base = new Map(baseline.filter((f) => !isSecretPath(f.path)).map((f) => [f.path, f.content]));
  const now = new Map(visible(files).map((f) => [f.path, f.content]));
  const changes = [];
  for (const [path, content] of now) {
    if (!base.has(path)) changes.push({ path, kind: "added" });
    else if (base.get(path) !== content) changes.push({ path, kind: "modified" });
  }
  for (const path of base.keys()) {
    if (!now.has(path)) changes.push({ path, kind: "deleted" });
  }
  return changes.sort((x, y) => x.path.localeCompare(y.path));
}

/**
 * Run one command line. Pure: returns
 *   { lines: [{ level, text }], edits: [{ type: "write"|"delete", path, content? }],
 *     run?: { path }, clear?: true, ok: boolean }
 */
export function runTerminalCommand(line, files = [], baseline = []) {
  const words = tokenize(line);
  const ws = visible(files);
  const byPath = new Map(ws.map((f) => [f.path, f]));
  const out = [];
  const say = (text, level = "log") => out.push({ level, text });
  const fail = (text) => {
    say(text, "error");
    return { lines: out, edits: [], ok: false };
  };
  const name = words[0];
  if (!name) return { lines: [], edits: [], ok: true };

  const kind = classifyCommand(line);
  if (kind === "unknown") {
    return fail(`${name}: command not available here. Type "help" for what works.`);
  }

  const redirIdx = words.findIndex((w) => w === ">" || w === ">>");
  if (redirIdx !== -1) {
    if (name !== "echo") return fail("Only echo can write with > or >>.");
    const target = words[redirIdx + 1];
    if (!target || unsafe(target)) return fail("echo: give a file path after > (no .. allowed).");
    const text = words.slice(1, redirIdx).join(" ");
    const append = words[redirIdx] === ">>";
    const prev = byPath.get(clean(target))?.content ?? "";
    const content = append ? (prev && !prev.endsWith("\n") ? `${prev}\n` : prev) + text + "\n" : text + "\n";
    say(`${append ? "appended to" : "wrote"} ${clean(target)}`, "info");
    return { lines: out, edits: [{ type: "write", path: clean(target), content }], ok: true };
  }

  const args = words.slice(1);
  const need = (n, usage) => (args.length < n ? (say(`usage: ${usage}`, "error"), true) : false);

  switch (name) {
    case "help":
      HELP.forEach((t) => say(t));
      return { lines: out, edits: [], ok: true };
    case "clear":
      return { lines: [], edits: [], clear: true, ok: true };
    case "pwd":
      say("/workspace");
      return { lines: out, edits: [], ok: true };
    case "echo":
      say(args.join(" "));
      return { lines: out, edits: [], ok: true };
    case "ls": {
      const dir = clean(args.find((a) => !a.startsWith("-")) || "");
      const prefix = dir ? `${dir}/` : "";
      const names = new Set();
      for (const f of ws) {
        if (!f.path.startsWith(prefix)) continue;
        const rest = f.path.slice(prefix.length);
        const [head, ...tail] = rest.split("/");
        names.add(tail.length ? `${head}/` : head);
      }
      if (!names.size) return fail(`ls: ${dir || "."}: no such folder`);
      [...names].sort().forEach((n) => say(n));
      return { lines: out, edits: [], ok: true };
    }
    case "tree":
      ws.map((f) => f.path).sort().forEach((p) => say(p));
      if (!ws.length) say("(empty workspace)");
      return { lines: out, edits: [], ok: true };
    case "cat": {
      if (need(1, "cat <file>")) return { lines: out, edits: [], ok: false };
      const f = byPath.get(clean(args[0]));
      if (!f) return fail(`cat: ${args[0]}: no such file`);
      linesOf(f.content).forEach((t) => say(t));
      return { lines: out, edits: [], ok: true };
    }
    case "head":
    case "tail": {
      let n = 10;
      const rest = [...args];
      const ni = rest.indexOf("-n");
      if (ni !== -1) {
        n = Math.max(1, parseInt(rest[ni + 1], 10) || 10);
        rest.splice(ni, 2);
      }
      const f = byPath.get(clean(rest[0] || ""));
      if (!f) return fail(`${name}: ${rest[0] || ""}: no such file`);
      const lines = linesOf(f.content);
      (name === "head" ? lines.slice(0, n) : lines.slice(-n)).forEach((t) => say(t));
      return { lines: out, edits: [], ok: true };
    }
    case "wc": {
      const f = byPath.get(clean(args[0] || ""));
      if (!f) return fail(`wc: ${args[0] || ""}: no such file`);
      const words2 = f.content.trim() ? f.content.trim().split(/\s+/).length : 0;
      say(`${linesOf(f.content).length} lines  ${words2} words  ${f.content.length} chars  ${f.path}`);
      return { lines: out, edits: [], ok: true };
    }
    case "grep": {
      const flags = args.filter((a) => /^-[a-z]+$/.test(a)).join("");
      const rest = args.filter((a) => !/^-[a-z]+$/.test(a));
      if (rest.length < 1) return fail("usage: grep [-i] [-n] <text> [dir|file]");
      const ci = flags.includes("i");
      const needle = ci ? rest[0].toLowerCase() : rest[0];
      const scope = clean(rest[1] || "");
      let hits = 0;
      for (const f of ws) {
        if (scope && f.path !== scope && !f.path.startsWith(`${scope}/`)) continue;
        f.content.split("\n").forEach((t, i) => {
          if ((ci ? t.toLowerCase() : t).includes(needle) && hits < 200) {
            hits += 1;
            say(`${f.path}:${flags.includes("n") ? `${i + 1}:` : ""}${t.trim().slice(0, 200)}`);
          }
        });
      }
      if (!hits) say("(no matches)");
      return { lines: out, edits: [], ok: true };
    }
    case "find": {
      if (need(1, "find <text>")) return { lines: out, edits: [], ok: false };
      const hits = ws.filter((f) => f.path.toLowerCase().includes(args[0].toLowerCase()));
      hits.forEach((f) => say(f.path));
      if (!hits.length) say("(nothing found)");
      return { lines: out, edits: [], ok: true };
    }
    case "status": {
      const ch = changedFiles(files, baseline);
      if (!ch.length) say("No changes since this workspace was loaded.");
      ch.forEach((c) => say(`${c.kind.padEnd(8)} ${c.path}`));
      return { lines: out, edits: [], ok: true };
    }
    case "diff": {
      const ch = changedFiles(files, baseline);
      const wanted = args[0] ? clean(args[0]) : null;
      const base = new Map(baseline.map((f) => [f.path, f.content]));
      const picked = ch.filter((c) => !wanted || c.path === wanted);
      if (!picked.length) say("No changes.");
      for (const c of picked) {
        say(`--- ${c.path} (${c.kind})`, "info");
        lineDiff(base.get(c.path) ?? "", byPath.get(c.path)?.content ?? "")
          .slice(0, 80)
          .forEach((t) => say(t, t.startsWith("+") ? "log" : "warn"));
      }
      return { lines: out, edits: [], ok: true };
    }
    case "run": {
      const p = clean(args[0] || "");
      if (!p || !byPath.has(p)) return fail(`run: ${args[0] || ""}: no such file`);
      if (!/\.(m?js|py|html?)$/i.test(p)) return fail("run: only .js, .py and .html files can run.");
      if (/\.html?$/i.test(p) && p !== "index.html") return fail("run: the web preview always renders index.html. Run index.html, or move this page there.");
      return { lines: out, edits: [], run: { path: p }, ok: true };
    }
    case "touch":
    case "mkdir":
    case "rm":
    case "mv":
    case "cp": {
      if (args.some(unsafe)) return fail(`${name}: paths must be inside the workspace (no ..).`);
      const edits = [];
      if (name === "touch") {
        if (need(1, "touch <file>")) return { lines: out, edits: [], ok: false };
        for (const a of args) if (!byPath.has(clean(a))) edits.push({ type: "write", path: clean(a), content: "" });
      } else if (name === "mkdir") {
        if (need(1, "mkdir <dir>")) return { lines: out, edits: [], ok: false };
        for (const a of args) edits.push({ type: "write", path: `${clean(a)}/.gitkeep`, content: "" });
      } else if (name === "rm") {
        if (need(1, "rm <file>")) return { lines: out, edits: [], ok: false };
        for (const a of args) {
          if (!byPath.has(clean(a))) return fail(`rm: ${a}: no such file`);
          edits.push({ type: "delete", path: clean(a) });
        }
      } else {
        if (need(2, `${name} <from> <to>`)) return { lines: out, edits: [], ok: false };
        const from = byPath.get(clean(args[0]));
        if (!from) return fail(`${name}: ${args[0]}: no such file`);
        if (clean(args[0]) === clean(args[1])) return fail(`${name}: source and destination are the same file.`);
        edits.push({ type: "write", path: clean(args[1]), content: from.content });
        if (name === "mv") edits.push({ type: "delete", path: from.path });
      }
      edits.forEach((e) => say(`${e.type === "delete" ? "removed" : "wrote"} ${e.path}`, "info"));
      return { lines: out, edits, ok: true };
    }
    default:
      return fail(`${name}: command not available here.`);
  }
}

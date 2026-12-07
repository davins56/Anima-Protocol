// Find-in-files for the Codespace search view. Pure, so it is easy to test.
import { isSecretPath } from "./secretPaths";
import { isSessionPath } from "./projectModel";

export const SEARCH_MAX_RESULTS = 200;

// A bounded snippet that always contains the match.
function around(line, at) {
  const start = Math.max(0, at - 40);
  const text = line.slice(start, start + 200).trim();
  return start > 0 ? `…${text}` : text;
}

/**
 * Search workspace files for a plain-text query.
 * Secret-looking files and saved session snapshots are never searched, so a
 * result can't quote them back. Files not loaded yet (live host tree) are
 * counted in `skipped` so the view can say so.
 */
export function searchFiles(files = [], query = "", { caseSensitive = false } = {}) {
  const q = String(query || "");
  if (!q.trim()) return { matches: [], skipped: 0, truncated: false };
  const needle = caseSensitive ? q : q.toLowerCase();
  const matches = [];
  let skipped = 0;
  let truncated = false;
  for (const f of files) {
    if (!f?.path || isSecretPath(f.path) || isSessionPath(String(f.path).trim().replace(/\\/g, "/"))) continue;
    if (f.loaded === false) { skipped += 1; continue; }
    if (truncated) continue; // keep counting unloaded files, but stop matching
    const lines = String(f.content ?? "").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
      if (!hay.includes(needle)) continue;
      if (matches.length >= SEARCH_MAX_RESULTS) { truncated = true; break; }
      matches.push({ path: f.path, line: i + 1, text: around(lines[i], hay.indexOf(needle)) });
    }
  }
  return { matches, skipped, truncated };
}

/** Group search matches by file, keeping first-seen order. */
export function groupMatches(matches = []) {
  const map = new Map();
  for (const m of matches) {
    if (!map.has(m.path)) map.set(m.path, []);
    map.get(m.path).push(m);
  }
  return [...map.entries()].map(([path, items]) => ({ path, items }));
}

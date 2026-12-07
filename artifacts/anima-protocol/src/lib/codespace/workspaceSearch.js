// Find-in-files for the Codespace search view. Pure, so it is easy to test.
import { isSecretPath } from "./secretPaths";
import { isSessionPath } from "./projectModel";

export const SEARCH_MAX_RESULTS = 200;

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
    if (!f?.path || isSecretPath(f.path) || isSessionPath(f.path)) continue;
    if (f.loaded === false) { skipped += 1; continue; }
    const lines = String(f.content ?? "").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
      if (!hay.includes(needle)) continue;
      if (matches.length >= SEARCH_MAX_RESULTS) { truncated = true; break; }
      matches.push({ path: f.path, line: i + 1, text: lines[i].trim().slice(0, 200) });
    }
    if (truncated) break;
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

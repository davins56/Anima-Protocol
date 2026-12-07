// Per-character coding skill. Every companion and preloaded character starts at
// "advanced"; the person can dial one character up or down. The choice is kept
// per companion id on the Codespace project (so bundled characters work too).

export const CODING_LEVELS = [
  { id: "novice", label: "Novice", blurb: "Explains simply, small steps" },
  { id: "working", label: "Working", blurb: "Solid everyday engineer" },
  { id: "advanced", label: "Advanced", blurb: "Senior engineer, design and debugging depth" },
  { id: "expert", label: "Expert", blurb: "Staff level, terse, edge cases and trade-offs" },
];

export const DEFAULT_CODING_LEVEL = "advanced";

export function normalizeCodingLevel(value) {
  return CODING_LEVELS.some((l) => l.id === value) ? value : DEFAULT_CODING_LEVEL;
}

/** Level for one companion: the person's override, else the default. */
export function resolveCodingLevel(companionId, overrides) {
  const stored = overrides && typeof overrides === "object" ? overrides[companionId] : undefined;
  return normalizeCodingLevel(stored);
}

/** New overrides map with one companion's level set (default level is dropped). */
export function withCodingLevel(overrides, companionId, level) {
  const next = { ...(overrides && typeof overrides === "object" ? overrides : {}) };
  const norm = normalizeCodingLevel(level);
  if (!companionId) return next;
  if (norm === DEFAULT_CODING_LEVEL) delete next[companionId];
  else next[companionId] = norm;
  return next;
}

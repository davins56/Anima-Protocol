/**
 * Errand Desk recipes: errands the person runs again and again (check one
 * page every morning, the same search, a saved webhook), kept on this device
 * per companion. Idea borrowed from Project AIRI's owner-approved routines.
 *
 * A recipe never runs anything. "Use" only fills the desk form; the person
 * still hands it to chat and presses send there (docs/tools-guardrails.md).
 */
import { buildErrandCommand, ERRAND_KIND_BY_ID, type ErrandFields, type ErrandKind } from "./errands";

export interface ErrandRecipe {
  id: string;
  label: string;
  kind: ErrandKind;
  fields: ErrandFields;
  /** The command this recipe builds, kept for display and de-duplication. */
  command: string;
  savedAt: number;
}

export const MAX_RECIPES = 12;
export const MAX_LABEL = 60;
const KEY_PREFIX = "anima.errandRecipes.v1:";

export type RecipeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function recipesKey(characterId: string): string {
  return `${KEY_PREFIX}${characterId}`;
}

function cleanLabel(raw: unknown, fallback: string): string {
  // Strings only: a tampered entry like { toString: null } must not throw.
  const s = (typeof raw === "string" ? raw : "")
    .replace(/\s+/g, " ")
    .trim();
  const label = s || fallback;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

/** A short default name, e.g. "Read example.com" or "Look up: rain tomorrow". */
export function defaultRecipeLabel(kind: ErrandKind, fields: ErrandFields): string {
  const raw = typeof fields.url === "string" ? fields.url.trim() : "";
  const host = (() => {
    // Same label with or without a scheme ("example.com/x" and "https://www.example.com/x").
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      return raw ? new URL(withScheme).hostname.replace(/^www\./, "") : "";
    } catch {
      return raw;
    }
  })();
  switch (kind) {
    case "read":
      return cleanLabel(`Read ${host}`, "Read a page");
    case "search":
      return cleanLabel(`Look up: ${fields.query ?? ""}`, "Look something up");
    case "webhook":
      return cleanLabel(`Webhook ${fields.name ?? ""}`, "Run a webhook");
    case "browse":
      return cleanLabel(`On ${host}: ${fields.note ?? ""}`, "Do something on a site");
    default:
      return "Errand";
  }
}

function onlyFields(raw: unknown): ErrandFields {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ErrandFields = {};
  for (const k of ["url", "query", "name", "note"] as const) {
    if (typeof f[k] === "string" && f[k]) out[k] = f[k] as string;
  }
  return out;
}

/** Rebuild a stored recipe from scratch, so a tampered or stale entry is dropped. */
function revive(raw: unknown): ErrandRecipe | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = r.kind as ErrandKind;
  if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(ERRAND_KIND_BY_ID, kind)) return null;
  const fields = onlyFields(r.fields);
  const built = buildErrandCommand(kind, fields);
  if (!built.ok) return null;
  const id = typeof r.id === "string" && r.id ? r.id : built.command;
  const savedAt = typeof r.savedAt === "number" && Number.isFinite(r.savedAt) ? r.savedAt : 0;
  return { id, kind, fields, command: built.command, label: cleanLabel(r.label, defaultRecipeLabel(kind, fields)), savedAt };
}

export function loadRecipes(storage: RecipeStorage | null, characterId: string | null): ErrandRecipe[] {
  if (!storage || !characterId) return [];
  try {
    const parsed = JSON.parse(storage.getItem(recipesKey(characterId)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids = new Set<string>();
    const out: ErrandRecipe[] = [];
    for (const raw of parsed) {
      let r: ErrandRecipe | null = null;
      try {
        r = revive(raw);
      } catch {
        r = null; // One bad entry never hides the rest.
      }
      // Unique commands and ids, so React keys and Remove stay one-to-one.
      if (!r || seen.has(r.command) || ids.has(r.id)) continue;
      seen.add(r.command);
      ids.add(r.id);
      out.push(r);
      if (out.length >= MAX_RECIPES) break;
    }
    return out;
  } catch {
    return [];
  }
}

function store(storage: RecipeStorage, characterId: string, list: ErrandRecipe[]): boolean {
  try {
    if (list.length === 0) storage.removeItem(recipesKey(characterId));
    else storage.setItem(recipesKey(characterId), JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export type SaveResult = { ok: true; recipes: ErrandRecipe[] } | { ok: false; reason: string; recipes: ErrandRecipe[] };

/**
 * Save the form as a recipe, newest first. Saving the same command again
 * renames it and moves it to the top instead of adding a copy.
 */
export function saveRecipe(
  storage: RecipeStorage | null,
  characterId: string | null,
  kind: ErrandKind,
  fields: ErrandFields,
  label?: string,
  now = Date.now(),
): SaveResult {
  const current = loadRecipes(storage, characterId);
  if (!storage || !characterId) return { ok: false, reason: "Recipes can't be saved on this device.", recipes: current };
  const clean = onlyFields(fields);
  const built = buildErrandCommand(kind, clean);
  if (!built.ok) return { ok: false, reason: "reason" in built ? built.reason : "That errand isn't complete yet.", recipes: current };
  const existing = current.find((r) => r.command === built.command);
  if (!existing && current.length >= MAX_RECIPES) {
    return { ok: false, reason: `You can keep ${MAX_RECIPES} recipes per Anima. Remove one first.`, recipes: current };
  }
  const recipe: ErrandRecipe = {
    id: existing?.id ?? `r${now.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    kind,
    fields: clean,
    command: built.command,
    label: cleanLabel(label, existing?.label ?? defaultRecipeLabel(kind, clean)),
    savedAt: now,
  };
  const next = [recipe, ...current.filter((r) => r.command !== built.command)];
  if (!store(storage, characterId, next)) return { ok: false, reason: "This device's storage is full or blocked.", recipes: current };
  return { ok: true, recipes: next };
}

/**
 * The list after removing `id`, or null when storage can't be read or written,
 * so the caller keeps the list it shows instead of blanking it.
 */
export function removeRecipe(storage: RecipeStorage | null, characterId: string | null, id: string): ErrandRecipe[] | null {
  if (!storage || !characterId) return null;
  try {
    storage.getItem(recipesKey(characterId)); // loadRecipes turns a read error into [], so probe first.
  } catch {
    return null;
  }
  const next = loadRecipes(storage, characterId).filter((r) => r.id !== id);
  return store(storage, characterId, next) ? next : null;
}

/** localStorage when the browser allows it (private modes may throw on access). */
export function browserRecipeStorage(): RecipeStorage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

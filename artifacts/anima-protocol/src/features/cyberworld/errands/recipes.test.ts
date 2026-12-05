import { describe, expect, it } from "vitest";
import { defaultRecipeLabel, loadRecipes, MAX_RECIPES, recipesKey, removeRecipe, saveRecipe, type RecipeStorage } from "./recipes";

function memory(): RecipeStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe("errand recipes", () => {
  it("saves a complete errand with a default label, newest first", () => {
    const s = memory();
    const a = saveRecipe(s, "c1", "read", { url: "https://www.example.com/news" }, undefined, 1);
    expect(a.ok).toBe(true);
    const b = saveRecipe(s, "c1", "search", { query: "rain tomorrow" }, undefined, 2);
    expect(b.recipes.map((r) => r.label)).toEqual(["Look up: rain tomorrow", "Read example.com"]);
    expect(loadRecipes(s, "c1").map((r) => r.command)).toEqual(["/search rain tomorrow", "/read https://www.example.com/news"]);
  });

  it("keeps recipes per companion", () => {
    const s = memory();
    saveRecipe(s, "c1", "search", { query: "x" });
    expect(loadRecipes(s, "c2")).toEqual([]);
  });

  it("refuses an incomplete errand", () => {
    const s = memory();
    const r = saveRecipe(s, "c1", "read", { url: "" });
    expect(r.ok).toBe(false);
    expect(s.data.size).toBe(0);
  });

  it("saving the same command again renames and moves it up instead of copying", () => {
    const s = memory();
    saveRecipe(s, "c1", "search", { query: "a" }, undefined, 1);
    saveRecipe(s, "c1", "search", { query: "b" }, undefined, 2);
    const r = saveRecipe(s, "c1", "search", { query: "a" }, "Morning check", 3);
    expect(r.recipes.map((x) => x.label)).toEqual(["Morning check", "Look up: b"]);
  });

  it("caps the list", () => {
    const s = memory();
    for (let i = 0; i < MAX_RECIPES; i++) expect(saveRecipe(s, "c1", "search", { query: `q${i}` }).ok).toBe(true);
    const over = saveRecipe(s, "c1", "search", { query: "one more" });
    expect(over.ok).toBe(false);
    expect(over.recipes).toHaveLength(MAX_RECIPES);
  });

  it("drops tampered or invalid stored entries and unknown fields", () => {
    const s = memory();
    s.setItem(
      recipesKey("c1"),
      JSON.stringify([
        { id: "1", kind: "read", fields: { url: "javascript:alert(1)" } },
        { id: "2", kind: "toString", fields: {} },
        { id: "3", kind: "search", fields: { query: "ok", evil: "x" }, label: "Fine" },
        "junk",
      ]),
    );
    const list = loadRecipes(s, "c1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "3", label: "Fine", command: "/search ok" });
    expect(list[0].fields).toEqual({ query: "ok" });
  });

  it("survives broken JSON and missing storage", () => {
    const s = memory();
    s.setItem(recipesKey("c1"), "{not json");
    expect(loadRecipes(s, "c1")).toEqual([]);
    expect(loadRecipes(null, "c1")).toEqual([]);
    expect(saveRecipe(null, "c1", "search", { query: "x" }).ok).toBe(false);
  });

  it("removes a recipe and clears the key when empty", () => {
    const s = memory();
    const { recipes } = saveRecipe(s, "c1", "search", { query: "x" });
    expect(removeRecipe(s, "c1", recipes[0].id)).toEqual([]);
    expect(s.data.has(recipesKey("c1"))).toBe(false);
  });

  it("returns null from remove when storage can't be read or written", () => {
    const s = memory();
    const { recipes } = saveRecipe(s, "c1", "search", { query: "x" });
    expect(removeRecipe(null, "c1", recipes[0].id)).toBeNull();
    const getItem = s.getItem;
    s.getItem = () => {
      throw new Error("SecurityError");
    };
    expect(removeRecipe(s, "c1", recipes[0].id)).toBeNull();
    s.getItem = getItem;
    s.removeItem = () => {
      throw new Error("SecurityError");
    };
    expect(removeRecipe(s, "c1", recipes[0].id)).toBeNull();
    expect(loadRecipes(s, "c1")).toHaveLength(1);
  });

  it("reports a storage failure without losing the list", () => {
    const s = memory();
    saveRecipe(s, "c1", "search", { query: "x" });
    s.setItem = () => {
      throw new Error("QuotaExceeded");
    };
    const r = saveRecipe(s, "c1", "search", { query: "y" });
    expect(r.ok).toBe(false);
    expect(r.recipes).toHaveLength(1);
  });

  it("labels each kind", () => {
    expect(defaultRecipeLabel("webhook", { name: "lights" })).toBe("Webhook lights");
    expect(defaultRecipeLabel("browse", { url: "https://shop.example.org/x", note: "reorder coffee" })).toBe("On shop.example.org: reorder coffee");
    expect(defaultRecipeLabel("search", { query: "z".repeat(200) }).length).toBe(60);
  });

  it("drops entries with duplicate ids or a non-string label without hiding the rest", () => {
    const s = memory();
    s.setItem(
      recipesKey("c1"),
      JSON.stringify([
        { id: "a", kind: "search", fields: { query: "one" }, label: { toString: null } },
        { id: "a", kind: "search", fields: { query: "two" } },
        { id: "b", kind: "search", fields: { query: "three" } },
      ]),
    );
    const list = loadRecipes(s, "c1");
    expect(list.map((r) => [r.id, r.label])).toEqual([
      ["a", "Look up: one"],
      ["b", "Look up: three"],
    ]);
  });

  it("labels a site the same with or without a scheme", () => {
    expect(defaultRecipeLabel("read", { url: "www.example.com/x" })).toBe("Read example.com");
    expect(defaultRecipeLabel("read", { url: "https://www.example.com/x" })).toBe("Read example.com");
  });
});

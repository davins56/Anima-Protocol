import { describe, expect, it, vi } from "vitest";
import { buildMenus } from "./menus";

describe("buildMenus", () => {
  it("has the VS Code menu titles in order", () => {
    expect(buildMenus().map((m) => m.label)).toEqual(
      ["File", "Edit", "View", "Go", "Run", "Terminal", "Help"],
    );
  });
  it("marks the open side view and panel tab", () => {
    const view = buildMenus({ sideView: "scm", sideOpen: true, panelOpen: true, panelTab: "terminal" })
      .find((m) => m.id === "view");
    const marked = view.items.filter((i) => i.mark).map((i) => i.label);
    expect(marked).toContain("Source Control");
    expect(marked).toContain("Terminal");
    expect(marked).not.toContain("Explorer");
  });
  it("disables actions that cannot run right now", () => {
    const menus = buildMenus({ busy: true, canUndo: false, canRepair: false, hasFile: false });
    const run = menus.find((m) => m.id === "run").items;
    expect(run.find((i) => i.label === "Run Active File").disabled).toBe(true);
    expect(run.find((i) => i.label === "Repair Last Failed Run").disabled).toBe(true);
    expect(menus.find((m) => m.id === "edit").items.find((i) => i.label?.startsWith("Undo")).disabled).toBe(true);
  });
  it("routes View items to showView", () => {
    const selectView = vi.fn();
    const view = buildMenus({}, { selectView }).find((m) => m.id === "view");
    view.items.find((i) => i.label === "Search").onSelect();
    expect(selectView).toHaveBeenCalledWith("search");
  });
});

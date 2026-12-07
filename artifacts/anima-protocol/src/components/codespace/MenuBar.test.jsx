import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MenuBar from "./MenuBar";

afterEach(cleanup);

describe("MenuBar", () => {
  it("opens a menu, runs an item and closes", () => {
    const onSelect = vi.fn();
    render(<MenuBar menus={[{ id: "file", label: "File", items: [{ label: "New File…", onSelect }] }]} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /New File/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
  it("does not run disabled items and closes on Escape", () => {
    const onSelect = vi.fn();
    render(<MenuBar menus={[{ id: "run", label: "Run", items: [{ label: "Go", onSelect, disabled: true }] }]} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Run" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Go/ }));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

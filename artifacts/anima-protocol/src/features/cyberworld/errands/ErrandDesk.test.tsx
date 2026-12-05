import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { applyToolFrame } from "@/lib/tools/toolFrames";

const navigate = vi.fn();
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
const sessions = vi.hoisted(() => ({
  filter: vi.fn(async () => [{ id: "s1", character_id: "c1", mode: "solo" }] as Array<Record<string, string>>),
  create: vi.fn(async () => ({ id: "new1" })),
}));
vi.mock("@/api/animaClient", () => ({ animaClient: { entities: { ChatSession: sessions } } }));
vi.mock("@/lib/tools/toolFrames", async (orig) => ({
  ...(await orig<typeof import("@/lib/tools/toolFrames")>()),
  toolsUiEnabled: () => true,
}));

const decide = vi.fn();
const FUTURE = new Date(Date.now() + 120_000).toISOString();
const actions = applyToolFrame({}, {
  action_id: "a1",
  seq: 1,
  event: "confirmation_required",
  tool: "browser",
  summary: "Buy 2 tickets",
  confirmation: { id: "k1", request_hash: "h", action_kind: "purchase", target: "tickets.example", amount: 30, currency: "USD", expires_at: FUTURE },
});
vi.mock("./useErrandLog", () => ({
  useErrandLog: () => ({
    actions,
    order: ["a1"],
    status: "ready",
    note: null,
    server: { killed: false, disabled: false },
    decide,
    stop: vi.fn(),
    stopAll: vi.fn(),
    preview: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const pastRefresh = vi.fn();
vi.mock("./usePastSearches", () => ({
  usePastSearches: (_who: string | null, on: boolean) => ({
    status: on ? "ready" : "idle",
    note: null,
    refresh: pastRefresh,
    searches: on
      ? [
          {
            id: "s1",
            query: "tide times",
            status: "ok",
            result_count: 1,
            created_at: "2026-12-05T10:00:00Z",
            results: [{ title: "Tides today", url: "https://tides.example/" }],
          },
          { id: "s2", query: "too many", status: "rate_limited", result_count: 0, created_at: "2026-12-05T09:00:00Z", results: [] },
        ]
      : [],
  }),
}));

import { ErrandDesk, errandSessionId } from "./ErrandDesk";

const animas = [{ id: "c1", name: "Nova" }];

describe("ErrandDesk", () => {
  beforeEach(() => {
    decide.mockReset();
    navigate.mockReset();
    window.localStorage.clear();
  });

  it("saves a recipe and Use only fills the form; nothing runs or opens", () => {
    const { unmount } = render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    expect(screen.queryByTestId("errand-recipes")).toBeNull();
    fireEvent.click(screen.getByText("Look something up"));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tide times" } });
    fireEvent.click(screen.getByTestId("errand-save-recipe"));
    unmount();

    render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    expect(screen.getByTestId("errand-recipes").textContent).toContain("Look up: tide times");
    expect(screen.queryByTestId("errand-command")).toBeNull();
    fireEvent.click(screen.getByTestId("errand-recipe-use"));
    expect(screen.getByTestId("errand-command").textContent).toBe("/search tide times");
    expect(navigate).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Remove recipe Look up: tide times"));
    expect(screen.queryByTestId("errand-recipes")).toBeNull();
  });

  it("keeps a recipe listed and says so when it can't be removed", () => {
    render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    fireEvent.click(screen.getByText("Look something up"));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tide times" } });
    fireEvent.click(screen.getByTestId("errand-save-recipe"));
    const proto = Object.getPrototypeOf(window.localStorage);
    const spy = vi.spyOn(proto, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      fireEvent.click(screen.getByLabelText("Remove recipe Look up: tide times"));
      expect(screen.getByTestId("errand-recipes").textContent).toContain("Look up: tide times");
      expect(screen.getByTestId("errand-recipe-note").textContent).toContain("Couldn't remove it");
    } finally {
      spy.mockRestore();
    }
  });

  it("shows only the picked Anima's recipes after a switch", () => {
    render(<ErrandDesk open animas={[...animas, { id: "c2", name: "Echo" }]} companionId="c1" onClose={() => {}} />);
    fireEvent.click(screen.getByText("Look something up"));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tide times" } });
    fireEvent.click(screen.getByTestId("errand-save-recipe"));
    expect(screen.getByTestId("errand-recipes")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Choose Anima"), { target: { value: "c2" } });
    expect(screen.queryByTestId("errand-recipes")).toBeNull();
  });

  it("hands a /read errand to chat without sending it", async () => {
    render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Web address"), { target: { value: "example.com" } });
    expect(screen.getByTestId("errand-command").textContent).toBe("/read https://example.com/");
    fireEvent.click(screen.getByTestId("errand-hand"));
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(navigate.mock.calls[0][0]).toBe("/chat/s1?compose=%2Fread+https%3A%2F%2Fexample.com%2F&character=c1");
    expect(decide).not.toHaveBeenCalled();
  });

  it("never reuses a group chat or another Anima's chat; makes one for the chosen Anima", async () => {
    sessions.filter.mockResolvedValueOnce([
      { id: "g1", character_id: "c1", mode: "group" },
      { id: "x1", character_id: "c2", mode: "solo" },
    ]);
    expect(await errandSessionId({ id: "c1", name: "Nova" })).toBe("new1");
    expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({ mode: "solo", character_id: "c1" }));
  });

  it("stays on the desk when no chat can be opened", async () => {
    sessions.filter.mockResolvedValueOnce([]);
    sessions.create.mockRejectedValueOnce(new Error("offline"));
    render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Web address"), { target: { value: "example.com" } });
    fireEvent.click(screen.getByTestId("errand-hand"));
    await screen.findByText(/Couldn't open a chat with Nova/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("drops a hand-off that finishes after another Anima was picked", async () => {
    let finish: (v: unknown) => void = () => {};
    sessions.filter.mockImplementationOnce(() => new Promise((r) => (finish = r)) as never);
    render(<ErrandDesk open animas={[...animas, { id: "c2", name: "Echo" }]} companionId="c1" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Web address"), { target: { value: "example.com" } });
    fireEvent.click(screen.getByTestId("errand-hand"));
    fireEvent.change(screen.getByLabelText("Choose Anima"), { target: { value: "c2" } });
    sessions.create.mockRejectedValueOnce(new Error("offline"));
    await act(async () => finish([]));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByText(/Couldn't open a chat/)).toBeNull();
  });

  it("needs a second, ticked approval before a purchase is confirmed", () => {
    render(<ErrandDesk open animas={animas} companionId="c1" onClose={() => {}} />);
    fireEvent.click(screen.getByText(/^Log/));
    fireEvent.click(screen.getByTestId("tool-confirm"));
    expect(decide).not.toHaveBeenCalled();
    const go = screen.getByTestId("errand-confirm-go") as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(screen.getByTestId("errand-confirm-review").textContent).toContain("tickets.example");
    fireEvent.click(screen.getByTestId("errand-confirm-tick"));
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    expect(decide).toHaveBeenCalledWith("a1", "confirm");
  });

  it("locks Confirm once the request expires while the review is open", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    try {
      render(<ErrandDesk open animas={animas} companionId="c1" onClose={() => {}} />);
      fireEvent.click(screen.getByText(/^Log/));
      fireEvent.click(screen.getByTestId("tool-confirm"));
      fireEvent.click(screen.getByTestId("errand-confirm-tick"));
      expect((screen.getByTestId("errand-confirm-go") as HTMLButtonElement).disabled).toBe(false);
      act(() => {
        vi.advanceTimersByTime(121_000);
      });
      expect((screen.getByTestId("errand-confirm-go") as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId("errand-confirm-blocked").textContent).toMatch(/expired/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes on Escape even while typing in a field", () => {
    const onClose = vi.fn();
    render(<ErrandDesk open animas={animas} companionId={null} onClose={onClose} />);
    fireEvent.keyDown(screen.getByLabelText("Web address"), { key: "Escape", code: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("lets No through at once", () => {
    render(<ErrandDesk open animas={animas} companionId="c1" onClose={() => {}} />);
    fireEvent.click(screen.getByText(/^Log/));
    fireEvent.click(screen.getByTestId("tool-deny"));
    expect(decide).toHaveBeenCalledWith("a1", "deny");
  });

  it("lists past searches read-only under Log, with safe links", () => {
    render(<ErrandDesk open animas={animas} companionId="c1" onClose={() => {}} />);
    expect(screen.queryByTestId("errand-past-searches")).toBeNull();
    fireEvent.click(screen.getByText(/^Log/));
    const box = screen.getByTestId("errand-past-searches");
    expect(box.textContent).toContain("tide times");
    expect(box.textContent).toContain("1 result");
    expect(box.textContent).toContain("daily limit reached");
    const link = screen.getByRole("link", { name: "Tides today" });
    expect(link.getAttribute("href")).toBe("https://tides.example/");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    fireEvent.click(screen.getByText("Refresh"));
    expect(pastRefresh).toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });
});

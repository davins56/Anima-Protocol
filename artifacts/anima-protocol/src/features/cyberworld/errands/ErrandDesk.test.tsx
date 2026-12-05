import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { applyToolFrame } from "@/lib/tools/toolFrames";

const navigate = vi.fn();
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
vi.mock("@/api/animaClient", () => ({
  animaClient: { entities: { ChatSession: { filter: vi.fn(async () => [{ id: "s1" }]) } } },
}));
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

import { ErrandDesk } from "./ErrandDesk";

const animas = [{ id: "c1", name: "Nova" }];

describe("ErrandDesk", () => {
  beforeEach(() => {
    decide.mockReset();
    navigate.mockReset();
  });

  it("hands a /read errand to chat without sending it", async () => {
    render(<ErrandDesk open animas={animas} companionId={null} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Web address"), { target: { value: "example.com" } });
    expect(screen.getByTestId("errand-command").textContent).toBe("/read https://example.com/");
    fireEvent.click(screen.getByTestId("errand-hand"));
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(navigate.mock.calls[0][0]).toMatch(/^\/chat\/s1\?compose=%2Fread/);
    expect(decide).not.toHaveBeenCalled();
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

  it("lets No through at once", () => {
    render(<ErrandDesk open animas={animas} companionId="c1" onClose={() => {}} />);
    fireEvent.click(screen.getByText(/^Log/));
    fireEvent.click(screen.getByTestId("tool-deny"));
    expect(decide).toHaveBeenCalledWith("a1", "deny");
  });
});

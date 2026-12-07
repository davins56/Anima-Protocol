import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AgentPanel from "./AgentPanel";
import { JULES_PERSONA } from "@/lib/codespace/julesApi";

describe("AgentPanel companion copy", () => {
  it("names the personal Anima in the header and empty copy", () => {
    render(
      <div style={{ height: 400 }}>
        <AgentPanel
          companion={{
            id: "anima-1",
            name: "Serenity",
            _isAnima: true,
            _companionKind: "anima",
          }}
          log={[]}
          running={false}
          onSend={() => {}}
          onStop={() => {}}
        />
      </div>,
    );

    expect(screen.getByText(/Serenity · Anima Agent/i)).toBeTruthy();
    expect(screen.getByText("Serenity")).toBeTruthy();
    expect(screen.getByText(/Give Serenity a build goal/i)).toBeTruthy();
    expect(screen.queryByText(/NetNavi/i)).toBeNull();
    expect(screen.queryByText(/Jules API Agent/i)).toBeNull();
    expect(screen.getByPlaceholderText(/Ask Serenity to build or debug/i)).toBeTruthy();
  });

  it("keeps Jules branding when Jules is selected", () => {
    render(
      <div style={{ height: 400 }}>
        <AgentPanel
          companion={JULES_PERSONA}
          log={[]}
          running={false}
          onSend={() => {}}
          onStop={() => {}}
        />
      </div>,
    );

    expect(screen.getByText(/Jules \(AI Engineer\) · Jules API Agent/i)).toBeTruthy();
    expect(screen.getByText("Jules AI Engineer API")).toBeTruthy();
    expect(screen.getByPlaceholderText(/troubleshoot with Jules/i)).toBeTruthy();
  });

  it("shows an approval card and reports the decision", () => {
    const decisions = [];
    render(
      <div style={{ height: 400 }}>
        <AgentPanel
          companion={{ id: "anima-1", name: "Serenity", _isAnima: true, _companionKind: "anima" }}
          log={[]}
          running
          onSend={() => {}}
          onStop={() => {}}
          pendingApproval={{ kind: "write", title: "Edit src/a.js", detail: "3 lines", preview: "x = 1" }}
          onDecide={(ok) => decisions.push(ok)}
        />
      </div>,
    );
    expect(screen.getByText(/Serenity needs your OK/i)).toBeTruthy();
    expect(screen.getByText("Edit src/a.js")).toBeTruthy();
    fireEvent.click(screen.getByText("Deny"));
    fireEvent.click(screen.getByText("Approve"));
    expect(decisions).toEqual([false, true]);
  });

  it("shows which engine answered and which file the companion is looking at", () => {
    render(
      <div style={{ height: 400 }}>
        <AgentPanel
          companion={JULES_PERSONA}
          log={[]}
          running={false}
          onSend={() => {}}
          onStop={() => {}}
          engine={{ provider: "workersai", brand: "workersai" }}
          activePath="src/app.js"
        />
      </div>,
    );
    expect(screen.getByText(/Workers AI/)).toBeTruthy();
    expect(screen.getByTestId("agent-context").textContent).toContain("src/app.js");
  });
});

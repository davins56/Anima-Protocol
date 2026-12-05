import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const stores = vi.hoisted(() => ({ Character: { update: vi.fn() }, Anima: { update: vi.fn() } }));
vi.mock("@/api/animaClient", () => ({ animaClient: { entities: stores } }));
vi.mock("@/lib/voice/elevenLabsVoices", () => ({
  fetchElevenLabsVoices: async () => ({ voices: [{ voice_id: "v1", name: "Rachel" }], error: null }),
}));
// Stand-in picker: one button per voice, so the test can "pick" one.
vi.mock("@/components/voice/VoicePicker", () => ({
  default: ({ onChange, emptyLabel }) => (
    <>
    <span data-testid="empty-label">{emptyLabel || "none"}</span>
    <button type="button" data-testid="pick-v1" onClick={() => onChange("v1")}>
      Rachel
    </button>
    </>
  ),
}));

import RosterVoiceButton from "./RosterVoiceButton";

const roots = [];
function render(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  act(() => root.render(ui));
  return el;
}

describe("RosterVoiceButton", () => {
  afterEach(() => {
    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = "";
  });

  it("saves the picked voice for the character straight from the roster", async () => {
    const update = vi.fn().mockResolvedValue({});
    const onSaved = vi.fn();
    const el = render(<RosterVoiceButton character={{ id: "c1", name: "Aeland" }} update={update} onSaved={onSaved} />);
    const toggle = el.querySelector("[data-testid='roster-voice-toggle']");
    expect(toggle.textContent).toContain("Add voice");
    act(() => toggle.click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), { elevenlabs_voice_id: "v1" });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", elevenlabs_voice_id: "v1" }));
  });

  it("shows the current voice's name", async () => {
    const el = render(<RosterVoiceButton character={{ id: "c1", name: "A", elevenlabs_voice_id: "v1" }} />);
    await act(async () => {});
    expect(el.textContent).toContain("Voice: Rachel");
  });

  it("does not let taps reach the card's long-press handlers", () => {
    const outer = vi.fn();
    const el = render(
      <div onMouseDown={outer}>
        <RosterVoiceButton character={{ id: "c1", name: "A" }} />
      </div>,
    );
    act(() => {
      el.querySelector("[data-testid='roster-voice-toggle']").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(outer).not.toHaveBeenCalled();
  });

  it("saves an Anima companion to the Anima store, not Character", async () => {
    stores.Anima.update.mockResolvedValue({});
    const el = render(<RosterVoiceButton character={{ id: "a1", name: "Serenity", _isAnima: true, _storeEntity: "Anima" }} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(stores.Anima.update).toHaveBeenCalledWith("a1", { elevenlabs_voice_id: "v1" });
    expect(stores.Character.update).not.toHaveBeenCalled();
  });

  it("shows no voice button on bundled starters that have no saved row", () => {
    const el = render(<RosterVoiceButton character={{ id: "s1", name: "Starter", _bundled: true }} />);
    expect(el.querySelector("[data-testid='roster-voice']")).toBeNull();
  });

  it("keeps a Character row with a stray _isAnima flag in the Character store", async () => {
    stores.Character.update.mockResolvedValue({});
    const el = render(<RosterVoiceButton character={{ id: "c9", name: "Old", _isAnima: true }} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(stores.Character.update).toHaveBeenCalledWith("c9", { elevenlabs_voice_id: "v1" });
  });

  it("shows an error and does not report a save when the update fails", async () => {
    const { toast } = await import("sonner");
    const update = vi.fn().mockRejectedValue(new Error("offline"));
    const onSaved = vi.fn();
    const el = render(<RosterVoiceButton character={{ id: "c1", name: "A" }} update={update} onSaved={onSaved} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(toast.error).toHaveBeenCalledWith("offline");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("does not save again when the same voice is picked", async () => {
    const update = vi.fn();
    const el = render(<RosterVoiceButton character={{ id: "c1", name: "A", elevenlabs_voice_id: "v1" }} update={update} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("ignores a second pick while the first save is still running", async () => {
    let finish;
    const update = vi.fn(() => new Promise((r) => { finish = r; }));
    const el = render(<RosterVoiceButton character={{ id: "c1", name: "A" }} update={update} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    await act(async () => {
      el.querySelector("[data-testid='pick-v1']").click();
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => finish({}));
  });

  it("shows a preloaded character's default voice", async () => {
    const el = render(<RosterVoiceButton character={{ id: "seed_x", name: "Korra", universe: "Avatar: Legend of Korra" }} />);
    await act(async () => {});
    expect(el.textContent).toContain("(default)");
    expect(el.textContent).not.toContain("Add voice");
  });

  it("offers 'Use default voice' instead of no voice for preloaded characters", () => {
    const el = render(<RosterVoiceButton character={{ id: "seed_x", name: "Korra", universe: "Avatar: Legend of Korra" }} />);
    act(() => el.querySelector("[data-testid='roster-voice-toggle']").click());
    expect(el.querySelector("[data-testid='empty-label']").textContent).toBe("Use default voice");
  });
});

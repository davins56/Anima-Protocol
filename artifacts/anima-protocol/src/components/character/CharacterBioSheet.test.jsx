import { describe, it, expect, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("framer-motion", async () => {
  const ReactActual = await import("react");
  const passthrough = ({ children, ...props }) =>
    ReactActual.createElement("div", props, children);
  return {
    motion: new Proxy(
      {},
      {
        get: () => passthrough,
      },
    ),
    AnimatePresence: ({ children }) => children,
  };
});

vi.mock("@/components/pdf/CompanionLoreFiles", () => ({
  default: () => null,
}));

vi.mock("@/api/pdfDocuments", () => ({
  listPdfDocuments: vi.fn(async () => []),
  uploadPdfDocument: vi.fn(),
  renamePdfDocument: vi.fn(),
  deletePdfDocument: vi.fn(),
}));

vi.mock("@/components/voice/RosterVoiceButton", () => ({
  default: ({ character, onSaved }) => (
    <button type="button" data-testid="bio-voice" onClick={() => onSaved?.({ ...character, elevenlabs_voice_id: "v1" })}>
      voice for {character.name}
    </button>
  ),
}));

import CharacterBioSheet from "./CharacterBioSheet";

const voiceHeading = () =>
  Array.from(document.body.querySelectorAll("h3")).find((h) => h.textContent.trim() === "Voice");

const sampleCharacter = {
  id: "char_1",
  name: "Korra",
  universe: "Avatar: Legend of Korra",
  category: "warrior",
  status: "online",
  avatar_url: "/seed-avatars/korra.jpg",
  tagline: "Avatar of the age",
  traits: "impulsive, compassionate, resilient",
  personality: "Fiercely passionate and deeply compassionate.",
  backstory: "The Avatar born into the Southern Water Tribe.",
  speaking_style: "Direct, energetic, and unpretentious.",
  creation_method: "ai_prompt",
  is_starter: true,
};

function renderSheet(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onClose = props.onClose || vi.fn();
  act(() => {
    root.render(
      <CharacterBioSheet
        character={sampleCharacter}
        open
        onClose={onClose}
        {...props}
      />,
    );
  });
  return { container, root, onClose };
}

describe("CharacterBioSheet", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders bio sections from character fields", () => {
    const { container } = renderSheet();
    expect(document.body.textContent).toContain("Bio Sheet");
    expect(document.body.textContent).toContain("Korra");
    expect(document.body.textContent).toContain("Biological Makeup");
    expect(document.body.textContent).toContain("Backstory");
    expect(document.body.textContent).toContain("Rap Sheet");
    expect(document.body.textContent).toContain("Uniques & Details");
    expect(document.body.textContent).toContain("Southern Water Tribe");
    expect(document.body.textContent).toContain("Behavioral Profile");
    expect(document.body.textContent).toContain("impulsive");
  });

  it("calls onClose when Close Dossier is pressed", () => {
    const { container, onClose } = renderSheet();
    const closeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Close Dossier"),
    );
    expect(closeBtn).toBeTruthy();
    act(() => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("returns nothing without a character", () => {
    const { container } = renderSheet({ character: null });
    expect(document.body.textContent).toBe("");
  });

  it("shows a Voice section and passes saves to the caller", () => {
    const onVoiceSaved = vi.fn();
    renderSheet({ onVoiceSaved });
    expect(voiceHeading()).toBeTruthy();
    const picker = document.body.querySelector("[data-testid='bio-voice']");
    expect(picker?.textContent).toContain("Korra");
    act(() => picker.click());
    expect(onVoiceSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "char_1", elevenlabs_voice_id: "v1" }));
  });

  it("hides the Voice section for bundled starters with no saved row", () => {
    renderSheet({ character: { ...sampleCharacter, _bundled: true }, onVoiceSaved: vi.fn() });
    expect(voiceHeading()).toBeUndefined();
    expect(document.body.querySelector("[data-testid='bio-voice']")).toBeNull();
  });

  it("hides the Voice section where the caller cannot apply a saved voice", () => {
    renderSheet();
    expect(voiceHeading()).toBeUndefined();
    expect(document.body.querySelector("[data-testid='bio-voice']")).toBeNull();
  });
});

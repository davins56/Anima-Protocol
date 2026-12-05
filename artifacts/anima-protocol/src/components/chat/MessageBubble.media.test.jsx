import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const speakWithEmotion = vi.fn();
const stop = vi.fn();
const voiceState = { isPlaying: false, isLoading: false };
const roots = [];

vi.mock("@/api/animaClient", () => ({
  animaClient: { entities: { WorldState: { list: vi.fn().mockResolvedValue([]) } } },
}));
vi.mock("@/hooks/useMemoryHighlight", () => ({
  useMemoryHighlight: () => ({ isMemoryReference: false, memoryDetail: null }),
}));
vi.mock("@/hooks/useLoreDetection", () => ({ useLoreDetection: () => ({ loreContext: [] }) }));
vi.mock("@/hooks/useEmotionalVoice", async (importOriginal) => ({
  // The real text cleaner, so the tests hide Voice exactly where production does.
  speakableText: (await importOriginal()).speakableText,
  useEmotionalVoice: () => ({ speakWithEmotion, stop, ...voiceState, error: null }),
}));
vi.mock("./MediaLightbox", () => ({ default: () => null }));

import MessageBubble from "./MessageBubble";

function render(props) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(<MessageBubble {...props} />);
  });
  return container;
}

const reply = {
  role: "assistant",
  character_name: "Serenity",
  content: "*laughs softly* Perhaps I've been too bold.",
};

describe("MessageBubble Animate and Voice row", () => {
  afterEach(() => {
    act(() => roots.splice(0).forEach((root) => root.unmount()));
    document.body.innerHTML = "";
    speakWithEmotion.mockClear();
    stop.mockClear();
    voiceState.isPlaying = false;
    voiceState.isLoading = false;
  });

  it("stops the voice on a second tap while it plays", () => {
    voiceState.isPlaying = true;
    const container = render({ message: reply });
    const voice = container.querySelector("[data-testid='voice-reply']");
    expect(voice.textContent).toContain("Stop");
    act(() => voice.click());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(speakWithEmotion).not.toHaveBeenCalled();
  });

  it("hides Voice on an actions-only reply with nothing to say", () => {
    const container = render({ message: { ...reply, content: "*smiles*" } });
    expect(container.querySelector("[data-testid='voice-reply']")).toBeNull();
  });

  it("shows a visible Voice button under her reply that reads the line", () => {
    const container = render({
      message: reply,
      character: { id: "c1", name: "Serenity", elevenlabs_voice_id: "v1" },
      characterEmotion: "playful",
      characterEmotionIntensity: 6,
    });
    const voice = container.querySelector("[data-testid='voice-reply']");
    expect(voice).toBeTruthy();
    expect(voice.textContent).toContain("Voice");
    expect(voice.className).toContain("min-h-[44px]");
    act(() => voice.click());
    expect(speakWithEmotion).toHaveBeenCalledWith(reply.content, "v1", "c1", "playful", 6);
    // No Animate without a photo.
    expect(container.querySelector("[data-testid='animate-reply']")).toBeNull();
  });

  it("renders the roleplay action in italics", () => {
    const container = render({ message: reply });
    expect(container.querySelector("em")?.textContent).toBe("laughs softly");
  });

  it("animates the reply photo only after Animate is tapped, and can stop", () => {
    const container = render({
      message: {
        ...reply,
        attachments: [{ type: "image", url: "/p.png", source: "companion_photo" }],
      },
    });
    const img = () => container.querySelector("[data-testid='companion-photo'] img");
    expect(img().className).not.toContain("anima-living-photo");
    const animate = container.querySelector("[data-testid='animate-reply']");
    expect(animate.textContent).toContain("Animate");
    act(() => animate.click());
    expect(img().className).toContain("anima-living-photo");
    expect(animate.getAttribute("aria-pressed")).toBe("true");
    act(() => animate.click());
    expect(img().className).not.toContain("anima-living-photo");
  });

  it("never shows the row on his own messages", () => {
    const container = render({ message: { role: "user", content: "hi" } });
    expect(container.querySelector("[data-testid='reply-media-actions']")).toBeNull();
  });
});

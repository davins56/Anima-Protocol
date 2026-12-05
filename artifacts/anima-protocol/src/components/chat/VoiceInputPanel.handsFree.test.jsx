import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const speech = {
  isListening: true,
  transcript: "",
  interimTranscript: "",
  isSupported: true,
  startListening: vi.fn(),
  stopListening: vi.fn(),
  resetTranscript: vi.fn(),
};
vi.mock("@/hooks/useSpeechRecognition", () => ({ useSpeechRecognition: () => speech }));

const detector = { update: vi.fn(), reset: vi.fn(), dispose: vi.fn() };
let detectorOpts = null;
vi.mock("@/lib/voice/turnEnd", () => ({
  createTurnEndDetector: (opts) => {
    detectorOpts = opts;
    return detector;
  },
}));

import VoiceInputPanel from "./VoiceInputPanel";

describe("VoiceInputPanel hands-free", () => {
  beforeEach(() => {
    localStorage.clear();
    detectorOpts = null;
    vi.clearAllMocks();
    speech.transcript = "";
  });

  it("is off by default and sends nothing on its own", () => {
    vi.useFakeTimers();
    try {
      const onSubmit = vi.fn();
      speech.transcript = "I am done talking. ";
      render(<VoiceInputPanel isOpen onClose={() => {}} onSubmit={onSubmit} isLoading={false} />);
      expect(screen.getByTestId("voice-hands-free").checked).toBe(false);
      expect(detectorOpts).toBeNull();
      act(() => vi.advanceTimersByTime(10_000));
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("when on, feeds the transcript to the detector and sends when it says they are done", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<VoiceInputPanel isOpen onClose={() => {}} onSubmit={onSubmit} isLoading={false} />);
    fireEvent.click(screen.getByTestId("voice-hands-free"));
    expect(localStorage.getItem("anima.voiceInput.handsFree")).toBe("1");
    speech.transcript = "I had a long day ";
    rerender(<VoiceInputPanel isOpen onClose={() => {}} onSubmit={onSubmit} isLoading={false} />);
    expect(detector.update).toHaveBeenLastCalledWith("I had a long day ");
    act(() => detectorOpts.onFinished("I had a long day"));
    expect(speech.stopListening).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith("I had a long day");
  });
});

describe("VoiceInputPanel hands-free switched on mid-sentence", () => {
  it("feeds the words already said to the new detector", () => {
    localStorage.clear();
    vi.clearAllMocks();
    speech.transcript = "I already said this ";
    render(<VoiceInputPanel isOpen onClose={() => {}} onSubmit={vi.fn()} isLoading={false} />);
    fireEvent.click(screen.getByTestId("voice-hands-free"));
    expect(detector.update).toHaveBeenLastCalledWith("I already said this ");
  });
});

describe("VoiceInputPanel closed", () => {
  it("stops the microphone and drops what it heard", () => {
    vi.clearAllMocks();
    render(<VoiceInputPanel isOpen={false} onClose={() => {}} onSubmit={vi.fn()} isLoading={false} />);
    expect(speech.stopListening).toHaveBeenCalled();
    expect(speech.resetTranscript).toHaveBeenCalled();
  });
});

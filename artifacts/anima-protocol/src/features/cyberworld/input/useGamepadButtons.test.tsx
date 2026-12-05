import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { useGamepadButtons } from "./useGamepadButtons";

function pad(down: number[]) {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), touched: false, value: down.includes(i) ? 1 : 0 }));
  return { axes: [0, 0], buttons, connected: true, mapping: "standard" } as unknown as Gamepad;
}

function Probe({ onPress }: { onPress: (c: string) => void }) {
  useGamepadButtons(onPress);
  return <input aria-label="field" />;
}

describe("useGamepadButtons", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fires once per press and skips actions while typing, except Back", () => {
    let pads: Gamepad[] = [pad([0])];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => pads });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const step = () => frames.shift()?.(0);
    const onPress = vi.fn();
    const { getByLabelText, unmount } = render(<Probe onPress={onPress} />);
    step();
    step();
    expect(onPress.mock.calls).toEqual([["KeyE"]]);
    pads = [pad([])];
    step();
    (getByLabelText("field") as HTMLInputElement).focus();
    pads = [pad([2, 1])];
    step();
    expect(onPress.mock.calls).toEqual([["KeyE"], ["Escape"]]);
    unmount();
  });

  it("sleeps with no pad and wakes on gamepadconnected", () => {
    let pads: Gamepad[] = [];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => pads });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const onPress = vi.fn();
    const { unmount } = render(<Probe onPress={onPress} />);
    frames.shift()?.(0);
    expect(frames).toHaveLength(0); // Asleep.
    pads = [pad([9])];
    window.dispatchEvent(new Event("gamepadconnected"));
    frames.shift()?.(0);
    expect(onPress.mock.calls).toEqual([["KeyL"]]);
    unmount();
  });

  it("keeps later presses when one handler throws, and sleeps for non-standard pads", () => {
    let pads: Gamepad[] = [pad([0, 3])];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => pads });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const onPress = vi.fn((c: string) => {
      if (c === "KeyE") throw new Error("boom");
    });
    const { unmount } = render(<Probe onPress={onPress} />);
    frames.shift()?.(0);
    expect(onPress.mock.calls).toEqual([["KeyE"], ["KeyF"]]);
    expect(err).toHaveBeenCalledTimes(1);
    pads = [{ ...pad([]), mapping: "" } as unknown as Gamepad];
    frames.shift()?.(0);
    expect(frames).toHaveLength(0); // Asleep: nothing reads a non-standard pad.
    unmount();
  });

  it("forgets held buttons when the last pad disconnects between frames", () => {
    let pads: Gamepad[] = [pad([0])];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => pads });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const onPress = vi.fn();
    const { unmount } = render(<Probe onPress={onPress} />);
    frames.shift()?.(0);
    pads = [];
    window.dispatchEvent(new Event("gamepaddisconnected"));
    pads = [pad([0])];
    window.dispatchEvent(new Event("gamepadconnected"));
    frames.shift()?.(0);
    expect(onPress.mock.calls).toEqual([["KeyE"], ["KeyE"]]);
    unmount();
  });
});

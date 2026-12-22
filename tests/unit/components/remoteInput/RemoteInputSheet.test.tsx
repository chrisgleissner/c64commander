/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const tierState = {
  tier: "full" as "full" | "kernal-fallback" | "auth-required",
  loading: false,
  resolved: true,
  status: undefined as string | undefined,
};

const setOutputModeMock = vi.fn();
const setHeldJoystickInputsMock = vi.fn();
const setHeldKeyboardInputsMock = vi.fn();
const setPortMock = vi.fn();
const setAutofireEnabledMock = vi.fn();
const sendCharMock = vi.fn();
const sendKeyboardInputsMock = vi.fn();
const sendCursorMock = vi.fn();
const sendSpecialKeyMock = vi.fn();
const releaseAllMock = vi.fn();
const releaseHeldInputsMock = vi.fn();

let initialSessionOutputMode: "joystick" | "type" = "joystick";
let initialSessionHeldJoystickInputs: ReadonlySet<string> = new Set();
let initialSessionHeldKeyboardInputs: ReadonlySet<string> = new Set();
let initialConnectionStatus: "idle" | "error" = "idle";

vi.mock("@/hooks/useRemoteInputCapabilityTier", () => ({
  useRemoteInputCapabilityTier: () => tierState,
}));

// Uses real React state for outputMode and heldJoystickInputs (unlike a plain
// module-variable mock) so that calling setOutputMode/setHeldJoystickInputs
// actually re-renders the sheet, matching the real hook - needed to test
// effects that react to those changing (and, for held inputs, the E2
// merge-not-replace fix in recomputePhysicalHeldSet).
vi.mock("@/hooks/useRemoteInputSession", () => ({
  useRemoteInputSession: () => {
    const [outputMode, setOutputModeState] = useState<"joystick" | "type">(initialSessionOutputMode);
    const [heldJoystickInputs, setHeldJoystickInputsState] = useState<ReadonlySet<string>>(
      initialSessionHeldJoystickInputs,
    );
    const [heldKeyboardInputs, setHeldKeyboardInputsState] = useState<ReadonlySet<string>>(
      initialSessionHeldKeyboardInputs,
    );
    // Mirrors useRemoteInputSession.releaseAllEpoch: bumped by releaseAll (and the
    // setOutputMode that internally calls it) so the sheet resets its physical-key
    // refs on the EXPLICIT signal, not on an empty shared set.
    const [releaseAllEpoch, setReleaseAllEpoch] = useState(0);
    return {
      outputMode,
      setOutputMode: (mode: "joystick" | "type") => {
        if (mode === outputMode) return;
        // Mirrors the real hook's setOutputMode, which calls releaseAll()
        // (clearing the held sets + bumping the epoch) before applying the mode -
        // the E2 test below depends on this being faithful to the real hook.
        setHeldJoystickInputsState(new Set());
        setHeldKeyboardInputsState(new Set());
        setReleaseAllEpoch((epoch) => epoch + 1);
        setOutputModeState(mode);
        setOutputModeMock(mode);
      },
      port: 2,
      setPort: setPortMock,
      heldJoystickInputs,
      setHeldJoystickInputs: (next: ReadonlySet<string>) => {
        setHeldJoystickInputsState(next);
        setHeldJoystickInputsMock(next);
      },
      heldKeyboardInputs,
      setHeldKeyboardInputs: (next: ReadonlySet<string>) => {
        setHeldKeyboardInputsState(next);
        setHeldKeyboardInputsMock(next);
      },
      autofireEnabled: false,
      setAutofireEnabled: setAutofireEnabledMock,
      autofireRateHz: 10,
      setAutofireRateHz: vi.fn(),
      connectionStatus: initialConnectionStatus,
      sendChar: sendCharMock,
      sendKeyboardInputs: sendKeyboardInputsMock,
      sendCursor: sendCursorMock,
      sendSpecialKey: sendSpecialKeyMock,
      // Mirrors the real hook's releaseAll, which clears BOTH held sets AND bumps
      // releaseAllEpoch (the panic button / backgrounding path). The epoch bump is
      // what lets the HARD21-006 test exercise the sheet's effect that resets its
      // physical-key refs on an explicit release-all.
      releaseAll: () => {
        setHeldJoystickInputsState(new Set());
        setHeldKeyboardInputsState(new Set());
        setReleaseAllEpoch((epoch) => epoch + 1);
        releaseAllMock();
      },
      // Mirrors the real hook's releaseHeldInputs: the same local clearing, but the
      // device only hears releases for what this phone held (sheet close).
      releaseHeldInputs: () => {
        setHeldJoystickInputsState(new Set());
        setHeldKeyboardInputsState(new Set());
        setReleaseAllEpoch((epoch) => epoch + 1);
        releaseHeldInputsMock();
      },
      releaseAllEpoch,
    };
  },
}));

import { RemoteInputSheet } from "@/components/remoteInput/RemoteInputSheet";

describe("RemoteInputSheet", () => {
  beforeEach(() => {
    tierState.tier = "full";
    tierState.loading = false;
    tierState.resolved = true;
    tierState.status = undefined;
    initialSessionOutputMode = "joystick";
    initialSessionHeldJoystickInputs = new Set();
    initialSessionHeldKeyboardInputs = new Set();
    initialConnectionStatus = "idle";
    vi.clearAllMocks();
  });

  it("switches output mode when the Keys button is pressed", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-mode-type"));
    expect(setOutputModeMock).toHaveBeenCalledWith("type");
  });

  it("shows Reconnecting… on the connection indicator once the session reports an error", () => {
    initialConnectionStatus = "error";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const indicator = screen.getByTestId("remote-input-connection-indicator");
    expect(indicator).toHaveAttribute("data-status", "error");
    expect(indicator).toHaveTextContent("Reconnecting");
  });

  it("disables Joystick mode and shows the unavailable hint on the kernal-fallback tier", () => {
    tierState.tier = "kernal-fallback";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const joystickToggle = screen.getByTestId("remote-input-mode-joystick");
    expect(joystickToggle).toBeDisabled();
    expect(joystickToggle).toHaveAttribute("title", expect.stringMatching(/joystick relay requires/i));
  });

  it("shows why Joystick is unavailable as visible text in Type mode, not only in a title", () => {
    tierState.tier = "kernal-fallback";
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    const reason = screen.getByTestId("remote-input-joystick-unavailable-reason");
    expect(reason).toBeVisible();
    expect(reason).toHaveTextContent(
      "Joystick relay requires Ultimate firmware with machine:input support. The Keys tab still works.",
    );
    expect(reason).toHaveClass("text-sm");
    expect(screen.getByTestId("remote-input-mode-joystick")).toHaveAccessibleDescription(reason.textContent ?? "");
  });

  it("does not blame the firmware for the missing joystick on a cartridge", () => {
    tierState.tier = "kernal-fallback";
    tierState.status = "unsupported-family";
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId("remote-input-joystick-unavailable-reason")).toHaveTextContent(
      "This device has no joystick relay. The Keys tab still works.",
    );
  });

  it("shows no Joystick unavailable reason on a joystick-capable device or while the probe is running", () => {
    initialSessionOutputMode = "type";
    const { rerender } = render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.queryByTestId("remote-input-joystick-unavailable-reason")).not.toBeInTheDocument();

    tierState.tier = "kernal-fallback";
    tierState.loading = true;
    tierState.resolved = false;
    rerender(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.queryByTestId("remote-input-joystick-unavailable-reason")).not.toBeInTheDocument();
  });

  // Lead F3: the generic "Keys tab still works" hint is wrong on this tier -
  // the fallback injection needs the same password the probe already failed
  // without, so a distinct, accurate hint must be shown instead.
  it("shows the auth-required-specific hint (not the generic 'Keys tab still works' one) on the auth-required tier", () => {
    tierState.tier = "auth-required";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.getByTestId("remote-input-mode-joystick")).toBeDisabled();
    expect(screen.getAllByText(/password/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/type mode still works/i)).not.toBeInTheDocument();
  });

  it("calls releaseAll when the panic button is pressed", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-panic-button"));
    expect(releaseAllMock).toHaveBeenCalledTimes(1);
  });

  it("releases only this phone's inputs and closes via the sheet's top-right X (the sole Close affordance)", () => {
    const onOpenChange = vi.fn();
    render(<RemoteInputSheet open onOpenChange={onOpenChange} />);
    // The header X is the only Close. Closing releases what this phone holds on
    // the device and leaves another client's held inputs alone.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(releaseHeldInputsMock).toHaveBeenCalledTimes(1);
    expect(releaseAllMock).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("routes a physical D-pad key press to the joystick held set while in Joystick mode, not focus navigation", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });

    expect(setHeldJoystickInputsMock).toHaveBeenCalledWith(new Set(["up"]));
  });

  it("releases the physical direction on key up", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
    setHeldJoystickInputsMock.mockClear();
    fireEvent.keyUp(sheet, { code: "ArrowUp", key: "ArrowUp" });

    expect(setHeldJoystickInputsMock).toHaveBeenCalledWith(new Set());
  });

  it("relays physical F1 as a held literal C64 key on the full input tier", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "F1", key: "F1" });
    expect(setHeldKeyboardInputsMock).toHaveBeenCalledWith(new Set(["f1"]));
    fireEvent.keyUp(sheet, { code: "F1", key: "F1" });
    expect(setHeldKeyboardInputsMock).toHaveBeenLastCalledWith(new Set());
    expect(sendSpecialKeyMock).not.toHaveBeenCalled();
  });

  it("injects physical F3 once through the KERNAL fallback and ignores its key-up and repeat", () => {
    tierState.tier = "kernal-fallback";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "F3", key: "F3" });
    fireEvent.keyDown(sheet, { code: "F3", key: "F3", repeat: true });
    fireEvent.keyUp(sheet, { code: "F3", key: "F3" });

    expect(sendSpecialKeyMock).toHaveBeenCalledTimes(1);
    expect(sendSpecialKeyMock).toHaveBeenCalledWith("f3");
    expect(setHeldKeyboardInputsMock).not.toHaveBeenCalled();
  });

  it("does not relay physical function keys while authentication is required", () => {
    tierState.tier = "auth-required";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    fireEvent.keyDown(screen.getByTestId("remote-input-sheet"), { code: "F1", key: "F1" });

    expect(sendSpecialKeyMock).not.toHaveBeenCalled();
    expect(setHeldKeyboardInputsMock).not.toHaveBeenCalled();
  });

  it("ignores physical direction keys while in Type mode (no joystick relay)", () => {
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });

    expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
  });

  it("does not repeatedly re-add a held direction on OS key-repeat", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");

    fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
    setHeldJoystickInputsMock.mockClear();
    fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp", repeat: true });

    expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
  });

  it("drops the tab-bar clearance in normal mode but keeps the keys above the navigation bar", () => {
    // With pb-0 the cursor-key row rested under the Android navigation bar's buttons on a Pixel 4.
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");
    expect(sheet.className).toContain("pb-[var(--safe-area-inset-bottom)]");
    expect(sheet.className).not.toContain("app-sheet-bottom-clearance");
  });

  it("pins the Joystick/Keys toggle outside the scrollable body so it never scrolls away", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const toggle = screen.getByTestId("remote-input-output-mode-toggle");
    const body = screen.getByTestId("remote-input-sheet").querySelector(".overflow-y-auto");
    expect(body).not.toBeNull();
    // The toggle must live OUTSIDE the scroll container (a sibling above it),
    // so scrolling the joystick/keyboard content can never hide it.
    expect(body?.contains(toggle)).toBe(false);
  });

  /*
   * Game Mode kept 5rem below its controls on top of the navigation bar's inset. The action zone
   * already reserves the controls' height, so on a 320 x 427 screen those 80px came out of the
   * picture, which was left with none.
   */
  it("clears only the navigation bar below the controls in game mode, as it does outside it", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const sheet = screen.getByTestId("remote-input-sheet");
    expect(sheet.className).toContain("pb-[var(--safe-area-inset-bottom)]");

    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    expect(sheet.className).toContain("pb-[var(--safe-area-inset-bottom)]");
    expect(sheet.className).not.toContain("app-sheet-bottom-clearance");
  });

  it("puts the port switch in the action zone in game mode instead of a row above it", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    const zone = screen.getByTestId("remote-input-joystick-action-zone");
    expect(zone.contains(screen.getByTestId("remote-input-port-toggle"))).toBe(true);
  });

  it("collapses ALL chrome on entering game mode, with no separate Hide-controls step", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));

    // One action, not two: the pinned toolbar and the sheet Close are already gone,
    // the joystick action zone survives, and a single restore handle takes their place.
    expect(screen.queryByTestId("remote-input-close")).not.toBeInTheDocument();
    expect(screen.queryByTestId("remote-input-mirror-controls")).not.toBeInTheDocument();
    expect(screen.getByTestId("remote-input-joystick-action-zone")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-restore-chrome")).toBeInTheDocument();
    // The button that used to be the second step no longer exists anywhere.
    expect(screen.queryByTestId("remote-input-collapse-chrome")).not.toBeInTheDocument();
  });

  it("keeps the sheet's accessible name in game mode, where its header is hidden", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));

    expect(screen.getByRole("dialog", { name: "Remote Input" })).toBe(screen.getByTestId("remote-input-sheet"));
  });

  it("brings the chrome, and its Close, back through the floating handle", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    fireEvent.click(screen.getByTestId("remote-input-restore-chrome"));

    expect(screen.queryByTestId("remote-input-restore-chrome")).not.toBeInTheDocument();
    expect(screen.getByTestId("remote-input-close")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-immersive-toggle")).toBeInTheDocument();
  });

  it("puts the restored chrome away again once it has been left alone", () => {
    vi.useFakeTimers();
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    fireEvent.click(screen.getByTestId("remote-input-restore-chrome"));
    expect(screen.getByTestId("remote-input-close")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(7000);
    });
    expect(screen.getByTestId("remote-input-restore-chrome")).toBeInTheDocument();
    vi.useRealTimers();
  });

  // The toolbar carries Watch, Listen, the orientation control and the way out. Reaching
  // across it took longer than the idle period, so it vanished under the user's thumb.
  it("keeps the restored chrome up while it is still being used", () => {
    vi.useFakeTimers();
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    fireEvent.click(screen.getByTestId("remote-input-restore-chrome"));

    for (let elapsed = 0; elapsed < 15000; elapsed += 4000) {
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      fireEvent.pointerDown(screen.getByTestId("remote-input-size-stepper"));
    }

    expect(screen.getByTestId("remote-input-close")).toBeInTheDocument();
    expect(screen.queryByTestId("remote-input-restore-chrome")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("restores the ordinary chrome when leaving game mode", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle")); // enter game mode
    // The toggle is inside the chrome, so come back to it the way a touch user would.
    fireEvent.click(screen.getByTestId("remote-input-restore-chrome"));
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle")); // exit game mode
    expect(screen.queryByTestId("remote-input-restore-chrome")).not.toBeInTheDocument();
    expect(screen.getByTestId("remote-input-mode-joystick")).toBeInTheDocument();
  });

  it("shifts a key only while SHIFT is held on the on-screen keyboard, and never latches a bare tap", () => {
    // Full tier relays keyboard input via the held-keyboard-inputs set (real
    // press/release), not the one-shot sendKeyboardInputs tap prop - that
    // prop is reserved for the kernal-fallback tier. There is no latch: SHIFT
    // shifts the next key only while it is physically held.
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const snapshotsOf = (mock: typeof setHeldKeyboardInputsMock) =>
      mock.mock.calls.map(([next]) => [...(next as ReadonlySet<string>)].sort());
    const shift = screen.getByTestId("remote-input-key-shift");

    fireEvent.pointerDown(shift, { pointerId: 1 });
    fireEvent.click(screen.getByTestId("remote-input-key-a"));
    expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a", "left_shift"]);
    fireEvent.pointerUp(shift, { pointerId: 1 });
    expect(snapshotsOf(setHeldKeyboardInputsMock).at(-1)).toEqual([]);
    expect(sendKeyboardInputsMock).not.toHaveBeenCalled();

    // Regression: a bare SHIFT tap must NOT latch onto the next key.
    setHeldKeyboardInputsMock.mockClear();
    fireEvent.click(shift);
    fireEvent.click(screen.getByTestId("remote-input-key-a"));
    expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a"]);
    expect(snapshotsOf(setHeldKeyboardInputsMock)).not.toContainEqual(["a", "left_shift"]);
  });

  it("routes the quick-keys bar's SPACE/RUN-STOP through the held-keyboard-inputs set on the full tier", () => {
    // Full tier relays these via real press/release (see
    // useKeyboardHoldDispatch), not the one-shot sendChar/sendSpecialKey tap
    // props - those are reserved for the kernal-fallback tier (see the
    // "falls back to sendChar/sendSpecialKey" test below).
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    const snapshotsOf = (mock: typeof setHeldKeyboardInputsMock) =>
      mock.mock.calls.map(([next]) => [...(next as ReadonlySet<string>)].sort());

    fireEvent.click(screen.getAllByTestId("remote-input-key-space")[0]);
    expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["space"]);
    expect(sendCharMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByTestId("remote-input-key-run-stop")[0]);
    expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["run_stop"]);
    expect(sendSpecialKeyMock).not.toHaveBeenCalled();
  });

  it("falls back to sendChar/sendSpecialKey for the quick-keys bar on the kernal-fallback tier", () => {
    tierState.tier = "kernal-fallback";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    fireEvent.click(screen.getAllByTestId("remote-input-key-space")[0]);
    expect(sendCharMock).toHaveBeenCalledWith(" ");
  });

  // HARD13-004: RUN/STOP and RESTORE have no kernal keyboard-buffer equivalent,
  // so on the fallback tier the session drops them silently. The buttons must be
  // explicitly disabled (like CTRL/C=), not left live-looking dead controls.
  it("disables RUN/STOP and RESTORE on the kernal-fallback tier (no fallback equivalent)", () => {
    tierState.tier = "kernal-fallback";
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    const runStopButtons = screen.getAllByTestId("remote-input-key-run-stop");
    expect(runStopButtons.length).toBeGreaterThan(0);
    runStopButtons.forEach((button) => expect(button).toBeDisabled());
    expect(screen.getByTestId("remote-input-key-restore")).toBeDisabled();
  });

  // HARD13 accessibility: adjustable control size, persisted, so big fingers on
  // small screens get usable controls.
  it("adjusts and persists the control size via the size stepper", () => {
    localStorage.clear();
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId("remote-input-size-label").textContent).toBe("L"); // default (above the old cramped M)

    fireEvent.click(screen.getByTestId("remote-input-size-increase"));
    expect(screen.getByTestId("remote-input-size-label").textContent).toBe("XL");
    expect(localStorage.getItem("c64u_remote_input_control_size")).toBe("XL");

    fireEvent.click(screen.getByTestId("remote-input-size-decrease"));
    fireEvent.click(screen.getByTestId("remote-input-size-decrease"));
    expect(screen.getByTestId("remote-input-size-label").textContent).toBe("M");
    expect(screen.getByTestId("remote-input-size-decrease")).toBeDisabled(); // clamped at min
  });

  // HARD13 accessibility: immersive "game mode" strips everything but the
  // joystick action controls for no-look play.
  it("game mode hides the mode toggle and quick-keys bar, keeping only joystick controls", () => {
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.getByTestId("remote-input-output-mode-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-quick-keys-bar")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-panic-button")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));

    expect(screen.queryByTestId("remote-input-output-mode-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("remote-input-quick-keys-bar")).not.toBeInTheDocument();
    // Release All is deliberately hidden in game mode (no-look play); Exit game
    // mode and hardware Back both release input on the way out.
    expect(screen.queryByTestId("remote-input-panic-button")).not.toBeInTheDocument();
    expect(screen.getByTestId("remote-input-virtual-joystick")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-fire-button")).toBeInTheDocument();

    // Game mode hides the chrome that carries the toggle, so leaving goes through
    // the floating handle first — the same route a touch user takes.
    fireEvent.click(screen.getByTestId("remote-input-restore-chrome"));
    fireEvent.click(screen.getByTestId("remote-input-immersive-toggle"));
    expect(screen.getByTestId("remote-input-output-mode-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("remote-input-panic-button")).toBeInTheDocument();
  });

  it("offers game mode only in Joystick mode on a joystick-capable tier", () => {
    initialSessionOutputMode = "type";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.queryByTestId("remote-input-immersive-toggle")).not.toBeInTheDocument();
  });

  it("does not offer game mode on the kernal-fallback tier", () => {
    tierState.tier = "kernal-fallback";
    render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
    expect(screen.queryByTestId("remote-input-immersive-toggle")).not.toBeInTheDocument();
  });

  describe("Joystick vs Type interaction separation", () => {
    // The Type-tab Cursor Pad and the Joystick D-pad share a visual component
    // but must NEVER share action semantics: the Cursor Pad emits keyboard
    // cursor movement, the D-pad emits joystick directions, and neither leaks
    // into the other's channel.
    it("routes the Type-tab cursor pad to keyboard cursor movement, never the joystick held set", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      fireEvent.click(screen.getByTestId("remote-input-key-cursor-up"));

      expect(sendCursorMock).toHaveBeenCalledWith("up");
      expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
    });

    it("routes the Joystick D-pad to the joystick held set, never keyboard cursor movement", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      fireEvent.click(screen.getByTestId("remote-input-movement-style-dpad"));
      fireEvent.pointerDown(screen.getByTestId("remote-input-dpad-up"));

      expect(setHeldJoystickInputsMock).toHaveBeenCalledWith(new Set(["up"]));
      expect(sendCursorMock).not.toHaveBeenCalled();
    });

    it("keeps Release All and the X close reachable in Type mode alongside the keyboard", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      expect(screen.getByTestId("remote-input-type-keyboard")).toBeInTheDocument();
      expect(screen.getByTestId("remote-input-panic-button")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    });

    it("hides the joystick-only size stepper and quick-keys bar in Type mode", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      expect(screen.queryByTestId("remote-input-size-stepper")).not.toBeInTheDocument();
      expect(screen.queryByTestId("remote-input-quick-keys-bar")).not.toBeInTheDocument();
    });

    // Smart default: a keyboard-only device (no machine:input support) should
    // open straight into Type mode once the capability probe has settled, rather
    // than presenting a disabled Joystick tab.
    it("defaults to Type mode after the probe settles on a keyboard-only device", () => {
      tierState.tier = "kernal-fallback";
      tierState.loading = true; // probe in flight when the sheet opens
      tierState.resolved = false;
      const { rerender } = render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      // Still probing → do not switch yet.
      expect(setOutputModeMock).not.toHaveBeenCalled();

      // Probe resolves to a tier without joystick support → auto-switch to Type.
      tierState.loading = false;
      tierState.resolved = true;
      rerender(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      expect(setOutputModeMock).toHaveBeenCalledWith("type");
    });

    it("never bounces a full-tier device off Joystick during the capability probe", () => {
      tierState.tier = "full";
      tierState.loading = true;
      tierState.resolved = false;
      const { rerender } = render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      tierState.loading = false;
      tierState.resolved = true;
      rerender(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      expect(setOutputModeMock).not.toHaveBeenCalledWith("type");
    });

    // HARD15-006: a transient connection blip resets the tier hook to the
    // default kernal-fallback/unresolved shape mid-session - indistinguishable
    // from "not yet probed" by tier/loading alone. `resolved` lets the sheet
    // tell the two apart, so the blip disables the Joystick tab instead of
    // yanking the user into Keys mode, and re-enables it once the tier
    // resolves again on reconnect.
    it("does not bounce out of Joystick mode on a transient connection blip, and recovers on reconnect", () => {
      const { rerender } = render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      expect(screen.getByTestId("remote-input-mode-joystick")).toBeEnabled();

      // The tier hook's disconnect-reset path: kernal-fallback/not-loading/
      // unresolved - the same shape a genuine unsupported-device probe would
      // leave, MINUS `resolved`.
      tierState.tier = "kernal-fallback";
      tierState.loading = false;
      tierState.resolved = false;
      rerender(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      expect(setOutputModeMock).not.toHaveBeenCalledWith("type");
      expect(screen.getByTestId("remote-input-mode-joystick")).toBeDisabled();

      // Reconnect: the tier re-resolves to full.
      tierState.tier = "full";
      tierState.resolved = true;
      rerender(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      expect(screen.getByTestId("remote-input-mode-joystick")).toBeEnabled();
    });
  });

  describe("HARD14 naming, tab order, and key-label polish", () => {
    it("titles the modal 'Remote Input' with no 'Couch remote' descriptor", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      expect(screen.getByText("Remote Input")).toBeInTheDocument();
      expect(screen.queryByText(/couch/i)).not.toBeInTheDocument();
    });

    it("orders the mode tabs Joystick then Keys, and never labels a tab 'Type'", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const joystick = screen.getByTestId("remote-input-mode-joystick");
      const keys = screen.getByTestId("remote-input-mode-type");
      expect(joystick).toHaveTextContent("Joystick");
      expect(keys).toHaveTextContent("Keys");
      expect(keys.textContent).not.toMatch(/Type/);
      expect(screen.queryByRole("button", { name: /^Type$/ })).not.toBeInTheDocument();
      // Visual order: Joystick precedes Keys in the DOM.
      expect(joystick.compareDocumentPosition(keys) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("places Release All in the pinned header and offers the X as the sole Close (no duplicate footer Close)", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      // Release All lives in the pinned chrome, to the right of the toggle.
      const releaseAll = screen.getByTestId("remote-input-panic-button");
      const toggle = screen.getByTestId("remote-input-output-mode-toggle");
      expect(releaseAll).toBeInTheDocument();
      expect(toggle.compareDocumentPosition(releaseAll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Only the header X remains as a Close affordance (aria-label "Close").
      expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
      expect(screen.queryByTestId("remote-input-exit-button")).not.toBeInTheDocument();
    });

    it("shows the Commodore key as 'C=' and the cursor keys as arrows (no 'CUR' text)", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      expect(screen.getByTestId("remote-input-key-commodore")).toHaveTextContent("C=");
      const cursorUp = screen.getByTestId("remote-input-key-cursor-up");
      expect(cursorUp.textContent ?? "").not.toMatch(/CUR/i);
      // Rendered as an icon, not text.
      expect(cursorUp.querySelector("svg")).toBeTruthy();
    });

    it("prints the shifted secondary legend above the main label on number keys", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      // Secondary "!" comes first in DOM order (rendered on top), then the digit "1".
      expect(screen.getByTestId("remote-input-key-1").textContent).toBe("!1");
    });
  });

  describe("SHIFT LOCK (persistent shift toggle)", () => {
    it("latches shift persistently across multiple keys until toggled off", () => {
      // Full tier relays via the held-keyboard-inputs set (real press/release),
      // not the one-shot sendKeyboardInputs tap prop.
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const snapshotsOf = (mock: typeof setHeldKeyboardInputsMock) =>
        mock.mock.calls.map(([next]) => [...(next as ReadonlySet<string>)].sort());

      const shiftLock = screen.getByTestId("remote-input-key-shift-lock");
      expect(shiftLock).toHaveTextContent(/SHIFT\s*LOCK/);
      fireEvent.click(shiftLock);
      expect(shiftLock).toHaveAttribute("aria-pressed", "true");
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["left_shift"]);

      // Every subsequent key carries left_shift — and the lock does NOT clear.
      setHeldKeyboardInputsMock.mockClear();
      fireEvent.click(screen.getByTestId("remote-input-key-a"));
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a", "left_shift"]);
      expect(snapshotsOf(setHeldKeyboardInputsMock).at(-1)).toEqual(["left_shift"]); // lock survives

      setHeldKeyboardInputsMock.mockClear();
      fireEvent.click(screen.getByTestId("remote-input-key-b"));
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["b", "left_shift"]);
      expect(snapshotsOf(setHeldKeyboardInputsMock).at(-1)).toEqual(["left_shift"]);

      // Toggling it off returns to unshifted output.
      setHeldKeyboardInputsMock.mockClear();
      fireEvent.click(shiftLock);
      expect(shiftLock).toHaveAttribute("aria-pressed", "false");
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual([]);

      setHeldKeyboardInputsMock.mockClear();
      fireEvent.click(screen.getByTestId("remote-input-key-a"));
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a"]);
    });

    it("is distinct from a plain SHIFT, which only shifts while held and never latches", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const snapshotsOf = (mock: typeof setHeldKeyboardInputsMock) =>
        mock.mock.calls.map(([next]) => [...(next as ReadonlySet<string>)].sort());
      const shift = screen.getByTestId("remote-input-key-shift");

      // Held plain SHIFT shifts the key pressed while it is down, then releases.
      fireEvent.pointerDown(shift, { pointerId: 1 });
      fireEvent.click(screen.getByTestId("remote-input-key-a"));
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a", "left_shift"]);
      fireEvent.pointerUp(shift, { pointerId: 1 });
      expect(snapshotsOf(setHeldKeyboardInputsMock).at(-1)).toEqual([]);

      // A bare tap of plain SHIFT does not linger onto the next key (unlike the
      // persistent SHIFT LOCK above).
      setHeldKeyboardInputsMock.mockClear();
      fireEvent.click(shift);
      fireEvent.click(screen.getByTestId("remote-input-key-a"));
      expect(snapshotsOf(setHeldKeyboardInputsMock)).toContainEqual(["a"]);
      expect(snapshotsOf(setHeldKeyboardInputsMock)).not.toContainEqual(["a", "left_shift"]);
    });

    it("never goes through the one-shot tap props when toggled (it presses left_shift on the held set instead)", () => {
      initialSessionOutputMode = "type";
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);

      fireEvent.click(screen.getByTestId("remote-input-key-shift-lock"));
      expect(sendKeyboardInputsMock).not.toHaveBeenCalled();
      expect(sendCharMock).not.toHaveBeenCalled();
      expect(sendSpecialKeyMock).not.toHaveBeenCalled();
      // Engaging the lock DOES press left_shift for real, immediately.
      expect(setHeldKeyboardInputsMock).toHaveBeenCalledWith(new Set(["left_shift"]));
    });
  });

  describe("edge cases and stress (physical key storms, T9, diagonals)", () => {
    // Joystick movement must work via all four paths: hardware D-pad, a
    // regular keyboard's cursor/arrow keys, the virtual stick/D-pad/swipe on
    // touch, or the physical T9 keypad. This proves the keyboard path
    // specifically - it shares the same code with the hardware D-pad (both
    // resolve through the same semantic-action keymap), which is intentional:
    // a USB/Bluetooth keyboard's arrow keys and a physical D-pad emit the
    // identical `code` values, so one mapping correctly serves both.
    it("drives the joystick via a regular keyboard's cursor/arrow keys, all four directions", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      (
        [
          ["ArrowUp", "up"],
          ["ArrowDown", "down"],
          ["ArrowLeft", "left"],
          ["ArrowRight", "right"],
        ] as const
      ).forEach(([code, direction]) => {
        fireEvent.keyDown(sheet, { code, key: code });
        expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set([direction]));
        fireEvent.keyUp(sheet, { code, key: code });
        expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set());
      });
    });

    it("combines two simultaneously-held direction keys into a diagonal held set", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      fireEvent.keyDown(sheet, { code: "ArrowLeft", key: "ArrowLeft" });

      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["up", "left"]));
    });

    it("releases keys in a different order than they were pressed, leaving only the still-held one", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      fireEvent.keyDown(sheet, { code: "ArrowLeft", key: "ArrowLeft" });
      fireEvent.keyDown(sheet, { code: "Digit5", key: "5" }); // T9 fire
      setHeldJoystickInputsMock.mockClear();

      // Release the FIRST-pressed key last, and an unrelated key never pressed at all.
      fireEvent.keyUp(sheet, { code: "ArrowLeft", key: "ArrowLeft" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["up", "fire"]));

      fireEvent.keyUp(sheet, { code: "Digit9", key: "9" }); // spurious, never held
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["up", "fire"]));

      fireEvent.keyUp(sheet, { code: "ArrowUp", key: "ArrowUp" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["fire"]));
    });

    it("drives the joystick via T9 numeric-keypad digits, including diagonals", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "Digit7", key: "7" }); // down-left diagonal
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["down", "left"]));

      fireEvent.keyUp(sheet, { code: "Digit7", key: "7" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set());
    });

    it("reports every press and release when alternating direction keys are pressed again after their release", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");
      const directions = [
        ["ArrowUp", "up"],
        ["ArrowDown", "down"],
        ["ArrowLeft", "left"],
        ["ArrowRight", "right"],
      ] as const;
      const twoRounds = [...directions, ...directions];
      setHeldJoystickInputsMock.mockClear();

      for (const [code] of twoRounds) {
        fireEvent.keyDown(sheet, { code, key: code });
        fireEvent.keyUp(sheet, { code, key: code });
      }

      const reported = setHeldJoystickInputsMock.mock.calls.map(([held]) => [...held]);
      expect(reported).toEqual(twoRounds.flatMap(([, direction]) => [[direction], []]));
    });

    it("does not double-count OS key-repeat as multiple presses across a long repeat storm", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      const callsAfterFirstPress = setHeldJoystickInputsMock.mock.calls.length;
      for (let i = 0; i < 50; i += 1) {
        fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp", repeat: true });
      }

      expect(setHeldJoystickInputsMock.mock.calls.length).toBe(callsAfterFirstPress);
    });

    it("stops relaying physical keys as joystick input once switched to Type mode mid-hold", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      fireEvent.click(screen.getByTestId("remote-input-mode-type"));
      setHeldJoystickInputsMock.mockClear();

      // A new physical key press in Type mode must never be treated as joystick input.
      fireEvent.keyDown(sheet, { code: "ArrowRight", key: "ArrowRight" });
      expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
    });

    // Regression: a direction held while switching to Type mode (a real-world
    // race - the user's thumb never lifts, so no keyup ever arrives for it)
    // used to stay recorded in the sheet's own physical-key tracking ref.
    // Switching back to Joystick mode later and pressing a genuinely NEW key
    // then resurrected the stale direction as phantom-held alongside it.
    it("does not resurrect a direction left held across a Type-mode round-trip (phantom stuck input)", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" }); // never released
      fireEvent.click(screen.getByTestId("remote-input-mode-type"));
      fireEvent.click(screen.getByTestId("remote-input-mode-joystick"));
      setHeldJoystickInputsMock.mockClear();

      fireEvent.keyDown(sheet, { code: "ArrowRight", key: "ArrowRight" });

      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["right"]));
    });

    // HARD18-004: closing the sheet while a physical key is still down (e.g.
    // Android back / the X, no keyup ever arrives) cleared heldPhysicalKeysRef
    // but left previousPhysicalInputsRef stale. The sheet component stays
    // mounted (Home/Play render it persistently), so on reopen a later
    // touch-held input of the SAME name was wrongly stripped by
    // recomputePhysicalHeldSet's merge, which only knows to remove what it
    // itself last contributed.
    it("HARD18-004: does not wrongly release a touch-held input after closing the sheet while a physical key was down", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      // Physical RIGHT held, then the sheet closes without a keyup.
      fireEvent.keyDown(sheet, { code: "ArrowRight", key: "ArrowRight" });
      fireEvent.click(screen.getByRole("button", { name: "Close" }));

      // Reopen and touch-hold RIGHT via the Stick control - a genuinely new
      // hold, unrelated to the stale physical-key bookkeeping from before
      // the close.
      const zone = screen.getByTestId("remote-input-stick-zone");
      fireEvent.pointerDown(zone, { pointerId: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(zone, { pointerId: 1, clientX: 140, clientY: 100 }); // right
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["right"]));

      // A NEW physical key (FIRE) merges in - the stale previousPhysicalInputsRef
      // must not still think it owns "right" and delete it out from under the
      // live touch hold.
      fireEvent.keyDown(sheet, { code: "Digit5", key: "5" }); // T9 fire
      const heldAfterFire = setHeldJoystickInputsMock.mock.calls.at(-1)?.[0] as Set<string>;
      expect(heldAfterFire.has("right")).toBe(true);
      expect(heldAfterFire.has("fire")).toBe(true);
    });

    // HARD13 residual E2: recomputePhysicalHeldSet used to REPLACE the whole
    // held set from physical keys only, dropping a concurrently touch-held
    // input (e.g. fire held via the on-screen button) on a device with both.
    it("merges a physical key press with an already touch-held input instead of replacing the held set", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.pointerDown(screen.getByTestId("remote-input-fire-button"));
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["fire"]));

      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      const heldAfterPhysicalPress = setHeldJoystickInputsMock.mock.calls.at(-1)?.[0] as Set<string>;
      expect(heldAfterPhysicalPress.has("fire")).toBe(true);
      expect(heldAfterPhysicalPress.has("up")).toBe(true);

      fireEvent.keyUp(sheet, { code: "ArrowUp", key: "ArrowUp" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["fire"]));
    });

    // HARD21-006: the mode-change (line 149) and sheet-close (HARD18-004)
    // cleanups reset the physical-key refs on their triggers, but Release All
    // (panic) and backgrounding clear the session's shared held set while the
    // sheet stays mounted and DID NOT touch these refs. Holding a physical
    // direction, tapping Release All, then pressing a NEW direction used to
    // resurrect the panic-cleared direction as phantom-held alongside it.
    it("HARD21-006: does not resurrect a physical direction held across Release All (panic)", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      // Physical UP held (no keyup — the user reaches for panic with another hand).
      fireEvent.keyDown(sheet, { code: "ArrowUp", key: "ArrowUp" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["up"]));

      // Panic clears the session's shared held set out from under the sheet.
      fireEvent.click(screen.getByTestId("remote-input-panic-button"));
      expect(releaseAllMock).toHaveBeenCalledTimes(1);
      setHeldJoystickInputsMock.mockClear();

      // A NEW direction must assert ONLY itself (pre-fix: {up, right}).
      fireEvent.keyDown(sheet, { code: "ArrowRight", key: "ArrowRight" });
      expect(setHeldJoystickInputsMock).toHaveBeenLastCalledWith(new Set(["right"]));
    });

    it("a key that maps to no joystick or semantic action at all is ignored without side effects", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      expect(() => fireEvent.keyDown(sheet, { code: "Unidentified", key: "Unidentified" })).not.toThrow();
      expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
    });

    it("a non-joystick semantic action key (e.g. star/hash) in Joystick mode does not touch the held set", () => {
      render(<RemoteInputSheet open onOpenChange={vi.fn()} />);
      const sheet = screen.getByTestId("remote-input-sheet");

      fireEvent.keyDown(sheet, { code: "NumpadMultiply", key: "*" });
      expect(setHeldJoystickInputsMock).not.toHaveBeenCalled();
    });
  });
});

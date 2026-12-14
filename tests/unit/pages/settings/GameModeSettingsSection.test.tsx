/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { GameModeSettingsSection } from "@/pages/settings/GameModeSettingsSection";
import { ScreenActivityProvider } from "@/hooks/useScreenActivity";
import { isCapturingKeyBinding } from "@/lib/input/keyCaptureState";
import {
  loadCustomBinding,
  loadJoystickLayout,
  saveCustomBinding,
  saveJoystickLayout,
} from "@/lib/remoteInput/joystickKeyBindings";
import { loadGameModeJoystick, saveGameModeJoystick } from "@/lib/remoteInput/gameModeJoystick";
import { loadGameModeOnLaunch } from "@/lib/remoteInput/gameModeLaunch";

describe("GameModeSettingsSection", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows the binding editor only for a custom layout", () => {
    render(<GameModeSettingsSection />);
    expect(screen.queryByTestId("settings-joystick-bindings")).not.toBeInTheDocument();

    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);
    expect(screen.getAllByTestId("settings-joystick-bindings").length).toBeGreaterThan(0);
  });

  // GM-15: press-to-bind is the only route that works on a handset with no
  // touchscreen, and the only one that is correct when the app cannot predict
  // what a key reports.
  it("captures the next physical key into the focused slot", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-up"));
    expect(screen.getByTestId("settings-joystick-bind-up")).toHaveTextContent("Press a key…");

    fireEvent.keyDown(window, { code: "Digit5", key: "5" });

    expect(loadCustomBinding()).toEqual({ up: "digit5" });
    expect(screen.getByTestId("settings-joystick-bind-up")).toHaveTextContent("5");
  });

  it("rejects a reserved action with a message naming what the key already does", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-fire"));
    fireEvent.keyDown(window, { key: "#" });

    expect(screen.getByTestId("settings-joystick-bind-rejection")).toHaveTextContent(
      /quick keys and the Live View switches/i,
    );
    expect(loadCustomBinding()).toEqual({});
    // Still capturing, so the user can simply press a different key.
    expect(screen.getByTestId("settings-joystick-bind-fire")).toHaveTextContent("Press a key…");
  });

  it("moves an action to its new slot rather than steering two directions at once", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-up"));
    fireEvent.keyDown(window, { code: "Digit5", key: "5" });
    fireEvent.click(screen.getByTestId("settings-joystick-bind-down"));
    fireEvent.keyDown(window, { code: "Digit5", key: "5" });

    expect(loadCustomBinding()).toEqual({ down: "digit5" });
  });

  it("clears a slot", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-left"));
    fireEvent.keyDown(window, { code: "Digit7", key: "7" });
    fireEvent.click(screen.getByTestId("settings-joystick-clear-left"));

    expect(loadCustomBinding()).toEqual({});
  });

  it("abandons capture on Back rather than binding it", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-up"));
    fireEvent.keyDown(window, { code: "GoBack" });

    expect(screen.getByTestId("settings-joystick-bind-up")).toHaveTextContent("Not set");
    expect(loadCustomBinding()).toEqual({});
  });

  it("abandons capture on Android's Back key, an Escape that reports no key code", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-up"));
    fireEvent.keyDown(window, { key: "Escape", code: "", keyCode: 0 });

    expect(screen.getByTestId("settings-joystick-bind-up")).toHaveTextContent("Not set");
    expect(screen.queryByTestId("settings-joystick-bind-rejection")).not.toBeInTheDocument();
    expect(isCapturingKeyBinding()).toBe(false);
  });

  it("abandons capture on the left soft key instead of rejecting it as a reserved key", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);

    fireEvent.click(screen.getByTestId("settings-joystick-bind-up"));
    fireEvent.keyDown(window, { key: "SoftLeft", code: "SoftLeft" });

    expect(screen.getByTestId("settings-joystick-bind-up")).toHaveTextContent("Not set");
    expect(screen.queryByTestId("settings-joystick-bind-rejection")).not.toBeInTheDocument();
  });

  it("declares that Back cancels while a slot is being captured, and only then", () => {
    saveJoystickLayout("custom");
    render(<GameModeSettingsSection />);
    const slot = screen.getByTestId("settings-joystick-bind-up");
    expect(slot).not.toHaveAttribute("data-back-action");

    fireEvent.click(slot);

    expect(slot).toHaveAttribute("data-back-action", "cancel");
    expect(screen.getByTestId("settings-joystick-bind-down")).not.toHaveAttribute("data-back-action");
  });

  it.each([
    ["the device Back key", { key: "Escape", code: "", keyCode: 0 }],
    ["the left soft key", { key: "SoftLeft", code: "SoftLeft" }],
  ])("lets %s cancel the capture without the ring navigating away first", (_name, key) => {
    saveJoystickLayout("custom");
    const onNavigateBack = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
        <GameModeSettingsSection />
      </FocusNavigationProvider>,
    );
    const slot = screen.getByTestId("settings-joystick-bind-up");
    fireEvent.click(slot);
    slot.focus();

    fireEvent.keyDown(slot, key);

    expect(slot).toHaveTextContent("Not set");
    expect(onNavigateBack).not.toHaveBeenCalled();
  });

  it("ends a capture and lets keys through again when the user leaves the Settings tab", () => {
    saveJoystickLayout("custom");
    const settingsTab = (active: boolean) => (
      <ScreenActivityProvider active={active}>
        <GameModeSettingsSection />
      </ScreenActivityProvider>
    );
    const view = render(settingsTab(true));
    fireEvent.click(screen.getByTestId("settings-joystick-bind-fire"));
    fireEvent.keyDown(window, { key: "#" });
    expect(isCapturingKeyBinding()).toBe(true);
    expect(screen.getByTestId("settings-joystick-bind-rejection")).toBeInTheDocument();

    view.rerender(settingsTab(false));

    expect(isCapturingKeyBinding()).toBe(false);
    const keyOnAnotherPage = createEvent.keyDown(window, { code: "Digit5", key: "5" });
    fireEvent(window, keyOnAnotherPage);
    expect(keyOnAnotherPage.defaultPrevented).toBe(false);
    expect(loadCustomBinding()).toEqual({});

    view.rerender(settingsTab(true));
    expect(screen.getByTestId("settings-joystick-bind-fire")).toHaveTextContent("Not set");
    expect(screen.queryByTestId("settings-joystick-bind-rejection")).not.toBeInTheDocument();
  });

  it("persists the auto-enter switch", () => {
    render(<GameModeSettingsSection />);
    const before = loadGameModeOnLaunch();

    fireEvent.click(screen.getByTestId("settings-game-mode-on-launch"));
    expect(loadGameModeOnLaunch()).toBe(!before);
  });

  it("starts from the stored preferences", () => {
    expect(loadJoystickLayout()).toBe("classicT9");
    expect(loadGameModeJoystick()).toBe("auto");
    render(<GameModeSettingsSection />);
    expect(screen.getByTestId("settings-joystick-key-layout")).toHaveTextContent("Classic T9");
    expect(screen.getByTestId("settings-game-mode-joystick")).toHaveTextContent("Auto");
  });
});

/**
 * The layout picker is the control that makes the assignment configurable, and it is the one
 * route by which a user reaches the 8-centered diamond on an edition that does not ship it as
 * the default. Asserted through the select rather than through `saveJoystickLayout`, because
 * writing storage proves nothing about whether anybody can reach it.
 */
describe("choosing between the shipped layouts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const chooseLayout = async (label: string) => {
    fireEvent.click(screen.getByTestId("settings-joystick-key-layout"));
    const option = await screen.findByRole("option", { name: label });
    fireEvent.click(option);
  };

  it("offers both defaults and Custom, named the way the manual names them", () => {
    render(<GameModeSettingsSection />);
    fireEvent.click(screen.getByTestId("settings-joystick-key-layout"));
    expect(screen.getByRole("option", { name: "Diamond (8-centered)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Classic T9" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Custom" })).toBeInTheDocument();
  });

  it("names the D-pad center key in American English in a custom binding", () => {
    saveJoystickLayout("custom");
    saveCustomBinding({ fire: "center" });
    render(<GameModeSettingsSection />);
    expect(screen.getByTestId("settings-joystick-bind-fire")).toHaveTextContent("D-pad center");
  });

  it("stores the 8-centered diamond when it is chosen", async () => {
    render(<GameModeSettingsSection />);
    await chooseLayout("Diamond (8-centered)");
    expect(loadJoystickLayout()).toBe("diamond8");
  });

  it("switches back to Classic T9", async () => {
    saveJoystickLayout("diamond8");
    render(<GameModeSettingsSection />);
    await chooseLayout("Classic T9");
    expect(loadJoystickLayout()).toBe("classicT9");
  });

  it("says which keys each preset uses, so the choice can be made without trying it", () => {
    render(<GameModeSettingsSection />);
    const section = screen.getByTestId("settings-game-mode-section");
    expect(section).toHaveTextContent("the keys around 8 (8 = fire)");
    expect(section).toHaveTextContent("2/4/6/8 (5 = fire)");
  });
});

/**
 * AC-5: "Add a setting to hide all on-screen keyboard and joystick controls in Remote
 * Input if set to Game mode." Asserted through the select, like the layout picker above —
 * writing storage with `saveGameModeJoystick` proves the persistence layer works but
 * nothing about whether the control that is supposed to reach it actually does.
 */
describe("choosing the on-screen joystick visibility setting", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const chooseVisibility = async (label: string) => {
    fireEvent.click(screen.getByTestId("settings-game-mode-joystick"));
    const option = await screen.findByRole("option", { name: label });
    fireEvent.click(option);
  };

  it("names Game Mode with its capitals, as the rest of the app does", () => {
    render(<GameModeSettingsSection />);
    expect(screen.getByText("On-screen joystick in Game Mode")).toBeInTheDocument();
  });

  it("offers Auto, Visible and Hidden", () => {
    render(<GameModeSettingsSection />);
    fireEvent.click(screen.getByTestId("settings-game-mode-joystick"));
    expect(screen.getByRole("option", { name: "Auto" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Visible" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Hidden" })).toBeInTheDocument();
  });

  it("stores Hidden when it is chosen — the c64u-remote default, reachable by every variant", async () => {
    render(<GameModeSettingsSection />);
    await chooseVisibility("Hidden");
    expect(loadGameModeJoystick()).toBe("hidden");
    expect(screen.getByTestId("settings-game-mode-joystick")).toHaveTextContent("Hidden");
  });

  it("switches back to Visible", async () => {
    saveGameModeJoystick("hidden");
    render(<GameModeSettingsSection />);
    await chooseVisibility("Visible");
    expect(loadGameModeJoystick()).toBe("visible");
  });

  it("returns to Auto", async () => {
    saveGameModeJoystick("hidden");
    render(<GameModeSettingsSection />);
    await chooseVisibility("Auto");
    expect(loadGameModeJoystick()).toBe("auto");
  });
});

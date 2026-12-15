/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  useRemoteInputKeypadControls,
  type RemoteInputKeypadControlsOptions,
} from "@/hooks/useRemoteInputKeypadControls";

const SKIP = "data-key-nav-skip";
const OWNS_KEYS = "data-key-nav-owns-keys";
const SOFT_KEY_MENU = "data-key-nav-soft-key-menu";

const baseOptions: RemoteInputKeypadControlsOptions = {
  open: true,
  outputMode: "joystick",
  keypadDrivesTheC64: true,
  joystickAvailable: true,
  gameModeAvailable: true,
  immersive: false,
  optionsFolded: false,
  viewAdjustable: false,
  screenshotAvailable: false,
  onAdjustView: vi.fn(),
  onSaveScreenshot: vi.fn(),
  onBasicCommand: vi.fn(),
  onOutputModeChange: vi.fn(),
  onOpenOptions: vi.fn(),
  onEnterGameMode: vi.fn(),
  onExitGameMode: vi.fn(),
  onReleaseAll: vi.fn(),
  onClose: vi.fn(),
};

const softRight = () =>
  ({ key: "SoftRight", code: "SoftRight", preventDefault: vi.fn() }) as unknown as ReactKeyboardEvent<HTMLElement>;

const choose = (items: readonly { id: string; onSelect: () => void }[], id: string) =>
  act(() => items.find((item) => item.id === id)?.onSelect());

describe("useRemoteInputKeypadControls", () => {
  it("starts driving again with the menu shut when the sheet closes while the keypad operated it", () => {
    const { result, rerender } = renderHook(
      (options: RemoteInputKeypadControlsOptions) => useRemoteInputKeypadControls(options),
      { initialProps: baseOptions },
    );
    act(() => void result.current.interceptKeyDown(softRight()));
    choose(result.current.menu.items, "controls");
    expect(result.current.sheetProps).not.toHaveProperty(SKIP);

    rerender({ ...baseOptions, open: false });

    expect(result.current.sheetProps).toHaveProperty(SKIP);
    expect(result.current.menu.open).toBe(false);
  });

  it("leaves Back to close the sheet while driving", () => {
    const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));
    const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });

    result.current.sheetProps.onEscapeKeyDown(escape);

    expect(escape.defaultPrevented).toBe(false);
  });

  it("declares that Back returns to driving, not out of the sheet, while the sheet's controls are operated", () => {
    const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));
    expect(result.current.sheetProps).not.toHaveProperty("data-back-action");

    choose(result.current.menu.items, "controls");

    expect(result.current.sheetProps).toMatchObject({ "data-back-action": "back" });
  });

  it("stops declaring it once Back has returned to driving", () => {
    const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));
    choose(result.current.menu.items, "controls");

    act(() =>
      result.current.sheetProps.onEscapeKeyDown(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
    );

    expect(result.current.sheetProps).not.toHaveProperty("data-back-action");
  });

  it("moves to the sheet's first control when it has no close button, as in Game Mode", () => {
    const sheet = document.createElement("div");
    sheet.setAttribute("data-testid", "remote-input-sheet");
    const handle = document.createElement("button");
    sheet.append(handle);
    document.body.append(sheet);
    try {
      const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));
      choose(result.current.menu.items, "controls");

      act(() => result.current.menu.onClosed());

      expect(document.activeElement).toBe(handle);
    } finally {
      sheet.remove();
    }
  });

  it("restores no focus when the menu closes after the sheet has gone", () => {
    const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));
    const before = document.activeElement;

    act(() => result.current.menu.onClosed());

    expect(document.activeElement).toBe(before);
  });

  it("names the key that opens the menu, and owns the D-pad and OK only while the keys go to the C64", () => {
    const { result, rerender } = renderHook(
      (options: RemoteInputKeypadControlsOptions) => useRemoteInputKeypadControls(options),
      { initialProps: { ...baseOptions, outputMode: "type" as const } },
    );
    expect(result.current.sheetProps).toMatchObject({ [SOFT_KEY_MENU]: "back", [OWNS_KEYS]: "" });

    rerender({ ...baseOptions, outputMode: "type", keypadDrivesTheC64: false });
    expect(result.current.sheetProps).toMatchObject({ [SOFT_KEY_MENU]: "softRight" });
    expect(result.current.sheetProps).not.toHaveProperty(OWNS_KEYS);
  });

  it("opens the controls menu on the menu key too, and offers Adjust view only while the picture is on", () => {
    const onAdjustView = vi.fn();
    const menuKey = { key: "ContextMenu", code: "ContextMenu", preventDefault: vi.fn() };
    const { result, rerender } = renderHook(
      (options: RemoteInputKeypadControlsOptions) => useRemoteInputKeypadControls(options),
      { initialProps: baseOptions },
    );
    expect(result.current.menu.items.map((item) => item.id)).not.toContain("adjust-view");

    act(() => void result.current.interceptKeyDown(menuKey as unknown as ReactKeyboardEvent<HTMLElement>));
    expect(result.current.menu.open).toBe(true);

    rerender({ ...baseOptions, viewAdjustable: true, onAdjustView });
    choose(result.current.menu.items, "adjust-view");
    expect(onAdjustView).toHaveBeenCalledTimes(1);
  });

  it("offers Save screenshot beside Adjust view, only while the picture is on, and saves when chosen", () => {
    const onSaveScreenshot = vi.fn();
    const { result, rerender } = renderHook(
      (options: RemoteInputKeypadControlsOptions) => useRemoteInputKeypadControls(options),
      { initialProps: baseOptions },
    );
    expect(result.current.menu.items.map((item) => item.id)).not.toContain("screenshot");

    rerender({ ...baseOptions, viewAdjustable: true, screenshotAvailable: true, onSaveScreenshot });
    const ids = result.current.menu.items.map((item) => item.id);
    expect(ids.indexOf("screenshot")).toBe(ids.indexOf("adjust-view") + 1);
    choose(result.current.menu.items, "screenshot");

    expect(onSaveScreenshot).toHaveBeenCalledTimes(1);
  });

  it("does not offer Save screenshot while the picture can be adjusted but no frame is live yet", () => {
    const { result } = renderHook(
      (options: RemoteInputKeypadControlsOptions) => useRemoteInputKeypadControls(options),
      { initialProps: { ...baseOptions, viewAdjustable: true, screenshotAvailable: false } },
    );

    const ids = result.current.menu.items.map((item) => item.id);
    expect(ids).toContain("adjust-view");
    expect(ids).not.toContain("screenshot");
  });

  it("offers each BASIC command in Keys mode, and sends the one chosen", () => {
    const onBasicCommand = vi.fn();
    const { result } = renderHook(() =>
      useRemoteInputKeypadControls({ ...baseOptions, outputMode: "type", onBasicCommand }),
    );

    const ids = result.current.menu.items.map((item) => item.id).filter((id) => id.startsWith("basic-"));
    expect(ids).toEqual(["basic-list", "basic-run", "basic-load-directory", "basic-load-first-program"]);
    choose(result.current.menu.items, "basic-load-directory");

    expect(onBasicCommand).toHaveBeenCalledWith({ id: "load-directory", text: 'LOAD"$",8' });
  });

  it("leaves the BASIC commands out of the menu in Joystick mode", () => {
    const { result } = renderHook(() => useRemoteInputKeypadControls(baseOptions));

    expect(result.current.menu.items.some((item) => item.id.startsWith("basic-"))).toBe(false);
  });
});

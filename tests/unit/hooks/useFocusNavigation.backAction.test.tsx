/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { __resetDeviceBackStateForTests } from "@/lib/input/deviceBackButton";

const DEVICE_BACK = { key: "Escape", code: "", keyCode: 0 };
const SOFT_LEFT = { key: "SoftLeft", code: "SoftLeft" };

beforeEach(() => __resetDeviceBackStateForTests());

const Toast = ({ onDismiss }: { onDismiss: () => void }) => (
  <li data-testid="app-toast" data-state="open">
    Playback next failed
    <button type="button" data-testid="app-toast-close" onClick={onDismiss}>
      Close
    </button>
  </li>
);

describe("the left soft key and notifications", () => {
  it("closes the newest notification on the left soft key, as the Back key does", () => {
    const onDismiss = vi.fn();
    const onNavigateBack = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
        <Toast onDismiss={onDismiss} />
      </FocusNavigationProvider>,
    );

    fireEvent.keyDown(document.body, SOFT_LEFT);

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onNavigateBack).not.toHaveBeenCalled();
  });

  it("closes the notification before leaving a focused page field, which is the order the key bar names", () => {
    const onDismiss = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad">
        <input aria-label="Filter" />
        <Toast onDismiss={onDismiss} />
      </FocusNavigationProvider>,
    );
    const field = screen.getByLabelText("Filter");
    field.focus();

    fireEvent.keyDown(field, DEVICE_BACK);

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
  });
});

describe("an element that declares it handles Back itself", () => {
  const Chip = ({ onEscape, declared = "done" }: { onEscape: () => void; declared?: string }) => (
    <div
      data-testid="chip"
      data-back-action={declared}
      onKeyDown={(event) => {
        if (event.key === "Escape") onEscape();
      }}
    >
      <button type="button">Toggle</button>
    </div>
  );

  it("hands the device Back key to the element without the ring navigating the route first", () => {
    const onEscape = vi.fn();
    const onNavigateBack = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
        <Chip onEscape={onEscape} />
      </FocusNavigationProvider>,
    );
    const toggle = screen.getByRole("button", { name: "Toggle" });
    toggle.focus();

    fireEvent.keyDown(toggle, DEVICE_BACK);

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onNavigateBack).not.toHaveBeenCalled();
  });

  it("turns the left soft key into the Escape the element listens for, once per press", () => {
    const onEscape = vi.fn();
    const onNavigateBack = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
        <Chip onEscape={onEscape} />
      </FocusNavigationProvider>,
    );
    const toggle = screen.getByRole("button", { name: "Toggle" });
    toggle.focus();

    fireEvent.keyDown(toggle, SOFT_LEFT);
    fireEvent.keyDown(toggle, { ...SOFT_LEFT, repeat: true });

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onNavigateBack).not.toHaveBeenCalled();
  });

  it("leaves the ring's own Back untouched for an element that declares only back", () => {
    const onEscape = vi.fn();
    const onNavigateBack = vi.fn();
    render(
      <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
        <Chip onEscape={onEscape} declared="back" />
      </FocusNavigationProvider>,
    );
    const toggle = screen.getByRole("button", { name: "Toggle" });
    toggle.focus();

    fireEvent.keyDown(toggle, DEVICE_BACK);

    expect(onNavigateBack).toHaveBeenCalledTimes(1);
  });
});

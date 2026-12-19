/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearToastStateForTests, toast } from "@/hooks/use-toast";
import { Toaster } from "@/components/ui/toaster";
import { ToastAction } from "@/components/ui/toast";
import { selfClosingDurationMs } from "@/lib/ui/toastPersistence";
import { saveNotificationDurationMs, saveNotificationVisibility } from "@/lib/config/appSettings";

const drawn = () => screen.queryAllByTestId("app-toast");
const drawnTitles = () => drawn().map((element) => within(element).queryByTestId("app-toast-title")?.textContent);
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("toasts follow the snackbar guidance", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    __clearToastStateForTests();
    saveNotificationVisibility("all");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws one toast at a time and draws the error again when the newer notice has gone", () => {
    render(<Toaster />);
    act(() => void toast({ title: "Mount failed", variant: "destructive" }));
    act(() => void toast({ title: "Saved" }));

    expect(drawnTitles()).toEqual(["Saved"]);

    advance(6_000);
    advance(1_000);

    expect(drawnTitles()).toEqual(["Mount failed"]);
  });

  it("closes a notice without an action after the default 6 s and not before", () => {
    render(<Toaster />);
    act(() => void toast({ title: "Saved" }));

    advance(5_900);
    expect(drawnTitles()).toEqual(["Saved"]);

    advance(200);
    expect(drawn()).toHaveLength(0);
  });

  it("lets a notice live for a 10 s setting instead of cutting it off at 8 s", () => {
    saveNotificationDurationMs(10_000);
    render(<Toaster />);
    act(() => void toast({ title: "Saved" }));

    advance(9_000);
    expect(drawnTitles()).toEqual(["Saved"]);

    advance(1_100);
    expect(drawn()).toHaveLength(0);
  });

  const raiseUndo = (onUndo = vi.fn()) => {
    act(
      () =>
        void toast({
          title: "Removed 1 item",
          action: (
            <ToastAction altText="Undo removal" onClick={onUndo}>
              Undo
            </ToastAction>
          ),
        }),
    );
    return onUndo;
  };

  it.each([
    ["10 s by default, 4 s more than a notice without one", undefined, 10_000],
    ["8 s when Settings says 4 s", 4_000, 8_000],
    ["10 s, the limit, when Settings says 10 s", 10_000, 10_000],
  ])("closes a toast with an action by itself after %s", (_name, setting, durationMs) => {
    if (setting !== undefined) saveNotificationDurationMs(setting);
    render(<Toaster />);
    const onUndo = raiseUndo();

    advance(durationMs - 100);
    expect(drawnTitles()).toEqual(["Removed 1 item"]);

    advance(200);
    expect(drawn()).toHaveLength(0);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("gives a longer message 0.3 s more per word beyond eight, and never more than 10 s", () => {
    const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

    expect(selfClosingDurationMs({ title: words(8) }, 6_000)).toBe(6_000);
    expect(selfClosingDurationMs({ title: words(2), description: words(10) }, 6_000)).toBe(7_200);
    expect(selfClosingDurationMs({ title: words(2), description: words(10), action: {} }, 4_000)).toBe(9_200);
    expect(selfClosingDurationMs({ title: words(60), action: {} }, 10_000)).toBe(10_000);
  });

  it("runs the action of a toast that is still open", () => {
    render(<Toaster />);
    const onUndo = raiseUndo();

    advance(5_000);
    act(() => screen.getByRole("button", { name: "Undo" }).click());
    advance(1_000);

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(drawn()).toHaveLength(0);
  });

  it("keeps a toast with an action while the Quick Menu that offers it is open, then closes it", () => {
    render(<Toaster />);
    raiseUndo();
    const menu = document.createElement("div");
    menu.dataset.testid = "keypad-quick-menu";
    menu.dataset.state = "open";
    document.body.append(menu);

    advance(30_000);
    expect(drawnTitles()).toEqual(["Removed 1 item"]);

    menu.remove();
    advance(1_000);
    expect(drawn()).toHaveLength(0);
  });

  it("keeps a toast with an action while its button has focus, then closes it", () => {
    render(<Toaster />);
    raiseUndo();
    const undo = screen.getByRole("button", { name: "Undo" });
    act(() => undo.focus());

    advance(30_000);
    expect(drawnTitles()).toEqual(["Removed 1 item"]);

    act(() => undo.blur());
    advance(1_000);
    expect(drawn()).toHaveLength(0);
  });

  it("draws a covered toast with an action again after the newer notice, and then closes it by itself", () => {
    render(<Toaster />);
    raiseUndo();
    act(() => void toast({ title: "Saved" }));
    expect(drawnTitles()).toEqual(["Saved"]);

    advance(6_000);
    advance(1_000);
    expect(drawnTitles()).toEqual(["Removed 1 item"]);

    advance(10_100);
    expect(drawn()).toHaveLength(0);
  });

  it("keeps an error until it is closed", () => {
    render(<Toaster />);
    act(() => void toast({ title: "Mount failed", variant: "destructive" }));

    advance(120_000);
    expect(drawnTitles()).toEqual(["Mount failed"]);

    act(() => screen.getByTestId("app-toast-close").click());
    advance(1_000);
    expect(drawn()).toHaveLength(0);
  });

  it("gives an error one action, its own, and gives the other toasts none that opens the error log", () => {
    render(<Toaster />);
    act(() => void toast({ title: "Mount failed", variant: "destructive" }));
    expect(screen.getAllByTestId("app-toast-details")).toHaveLength(1);

    act(() => __clearToastStateForTests());
    act(
      () =>
        void toast({
          title: "Mount failed",
          variant: "destructive",
          action: (
            <ToastAction altText="Retry" onClick={() => undefined}>
              Retry
            </ToastAction>
          ),
        }),
    );
    expect(screen.queryByTestId("app-toast-details")).toBeNull();
    expect(within(screen.getByTestId("app-toast-action")).getAllByRole("button")).toHaveLength(1);

    act(() => __clearToastStateForTests());
    act(() => void toast({ title: "Saved" }));
    expect(screen.queryByTestId("app-toast-details")).toBeNull();
    expect(screen.queryByTestId("app-toast-close")).toBeNull();
  });

  it("closes a notice after the duration although an error was closed under the pointer before it", () => {
    render(<Toaster />);
    act(() => void toast({ title: "Mount failed", variant: "destructive" }));
    const wrapper = document.querySelector("ol")!.parentElement!;
    fireEvent.pointerMove(wrapper);

    act(() => screen.getByTestId("app-toast-close").click());
    advance(1_000);
    expect(drawn()).toHaveLength(0);

    act(() => void toast({ title: "Saved" }));
    expect(drawnTitles()).toEqual(["Saved"]);

    advance(6_100);
    expect(drawn()).toHaveLength(0);
  });
});

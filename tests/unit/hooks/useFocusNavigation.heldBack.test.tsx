/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FocusNavigationProvider } from "@/hooks/useFocusNavigation";
import { __resetDeviceBackStateForTests } from "@/lib/input/deviceBackButton";
import { resetHeldBackGuardForTests } from "@/lib/input/heldBackGuard";

const DEVICE_BACK = { key: "Escape", code: "", keyCode: 0 };

beforeEach(() => {
  __resetDeviceBackStateForTests();
  resetHeldBackGuardForTests();
});

const renderPage = (onNavigateBack: () => void, withOverlay: boolean) => (
  <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
    <button type="button">On the page</button>
    {withOverlay ? <div role="dialog" aria-label="Menu" /> : null}
  </FocusNavigationProvider>
);

describe("a held Back key that closed an overlay", () => {
  it("does not go on to leave the page with its auto-repeat keydowns", () => {
    const onNavigateBack = vi.fn();
    const { rerender } = render(renderPage(onNavigateBack, true));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();

    fireEvent.keyDown(onPage, DEVICE_BACK);
    rerender(renderPage(onNavigateBack, false));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

    expect(onNavigateBack).not.toHaveBeenCalled();
  });

  it("lets the next fresh press leave the page", () => {
    const onNavigateBack = vi.fn();
    const { rerender } = render(renderPage(onNavigateBack, true));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();
    fireEvent.keyDown(onPage, DEVICE_BACK);
    rerender(renderPage(onNavigateBack, false));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

    fireEvent.keyDown(onPage, DEVICE_BACK);

    expect(onNavigateBack).toHaveBeenCalledTimes(1);
  });

  it("does not go on to leave the page when an overlay opened during the hold and a repeat closed it", () => {
    const onNavigateBack = vi.fn();
    const { rerender } = render(renderPage(onNavigateBack, false));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();
    fireEvent.keyDown(onPage, DEVICE_BACK);
    expect(onNavigateBack).toHaveBeenCalledTimes(1);

    rerender(renderPage(onNavigateBack, true));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    rerender(renderPage(onNavigateBack, false));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

    expect(onNavigateBack).toHaveBeenCalledTimes(1);
  });

  it("lets a separate Back press leave the page after such a hold ended", () => {
    const onNavigateBack = vi.fn();
    const { rerender } = render(renderPage(onNavigateBack, false));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();
    fireEvent.keyDown(onPage, DEVICE_BACK);
    rerender(renderPage(onNavigateBack, true));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    rerender(renderPage(onNavigateBack, false));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    expect(onNavigateBack).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(onPage, DEVICE_BACK);

    expect(onNavigateBack).toHaveBeenCalledTimes(2);
  });

  it("lets a later hold repeat on the page again after an earlier hold closed an overlay", () => {
    const onNavigateBack = vi.fn();
    const { rerender } = render(renderPage(onNavigateBack, true));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();
    fireEvent.keyDown(onPage, DEVICE_BACK);
    rerender(renderPage(onNavigateBack, false));
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
    expect(onNavigateBack).not.toHaveBeenCalled();

    fireEvent.keyDown(onPage, DEVICE_BACK);
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

    expect(onNavigateBack).toHaveBeenCalledTimes(2);
  });

  describe("with two overlays stacked", () => {
    const StackedOverlays = ({
      onClosed,
      onNavigateBack,
    }: {
      onClosed: (name: string) => void;
      onNavigateBack: () => void;
    }) => {
      const [open, setOpen] = useState(["search", "question"]);
      useEffect(() => {
        const closeTopmost = (event: KeyboardEvent) => {
          if (event.key !== "Escape") return;
          setOpen((names) => {
            if (names.length === 0) return names;
            onClosed(names[names.length - 1]);
            return names.slice(0, -1);
          });
        };
        document.addEventListener("keydown", closeTopmost);
        return () => document.removeEventListener("keydown", closeTopmost);
      }, [onClosed]);
      return (
        <FocusNavigationProvider profileId="keypad" onNavigateBack={onNavigateBack}>
          <button type="button">On the page</button>
          {open.map((name) => (
            <div key={name} role="dialog" aria-label={name} />
          ))}
        </FocusNavigationProvider>
      );
    };

    it("closes only the topmost overlay for one held press, and the next press closes the one beneath", () => {
      const closed: string[] = [];
      const onNavigateBack = vi.fn();
      render(<StackedOverlays onClosed={(name) => closed.push(name)} onNavigateBack={onNavigateBack} />);
      const onPage = screen.getByRole("button", { name: "On the page" });
      onPage.focus();

      fireEvent.keyDown(onPage, DEVICE_BACK);
      fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });
      fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

      expect(closed).toEqual(["question"]);
      fireEvent.keyDown(onPage, DEVICE_BACK);
      expect(closed).toEqual(["question", "search"]);
      expect(onNavigateBack).not.toHaveBeenCalled();
    });
  });

  it("still lets a held Back repeat on a page that had no overlay open", () => {
    const onNavigateBack = vi.fn();
    render(renderPage(onNavigateBack, false));
    const onPage = screen.getByRole("button", { name: "On the page" });
    onPage.focus();

    fireEvent.keyDown(onPage, DEVICE_BACK);
    fireEvent.keyDown(onPage, { ...DEVICE_BACK, repeat: true });

    expect(onNavigateBack).toHaveBeenCalledTimes(2);
  });
});

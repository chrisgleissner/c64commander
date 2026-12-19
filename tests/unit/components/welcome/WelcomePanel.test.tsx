/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useDisplayProfile", () => ({ useDisplayProfile: () => ({ profile: "medium" }) }));

import { InterstitialStateProvider, useRegisterInterstitial } from "@/components/ui/interstitial-state";
import { WelcomePanel } from "@/components/welcome/WelcomePanel";

const panel = (backAction: "none" | "back" | "close", onEscape: () => void = vi.fn()) => (
  <WelcomePanel
    step="connect"
    title="Connect your C64"
    stepNumber={1}
    stepCount={1}
    backAction={backAction}
    onEscape={onEscape}
    footer={{
      onSkip: vi.fn(),
      onBack: vi.fn(),
      backDisabled: false,
      primaryLabel: "Try again",
      onPrimary: vi.fn(),
    }}
  >
    <p>Body</p>
  </WelcomePanel>
);

describe("WelcomePanel", () => {
  it("declares the Back action it was given, and none when Back closes it", () => {
    const view = render(panel("back"));
    expect(screen.getByTestId("welcome-overlay")).toHaveAttribute("data-back-action", "back");
    view.rerender(panel("close"));
    expect(screen.getByTestId("welcome-overlay")).not.toHaveAttribute("data-back-action");
  });

  it("gives the app back its focus, and makes it reachable again, when it closes", () => {
    document.body.innerHTML = '<div id="root"><button id="opener">Open</button></div>';
    const opener = document.getElementById("opener") as HTMLButtonElement;
    opener.focus();

    const view = render(panel("close"));
    expect(document.getElementById("root")).toHaveAttribute("inert");
    view.unmount();

    expect(document.getElementById("root")).not.toHaveAttribute("inert");
    expect(document.activeElement).toBe(opener);
  });

  describe("Escape", () => {
    it("closes it when focus is still on the control that opened it", () => {
      document.body.innerHTML = '<div id="root"><button id="opener">Open</button></div>';
      const opener = document.getElementById("opener") as HTMLButtonElement;
      const onEscape = vi.fn();
      render(panel("close", onEscape));

      fireEvent.keyDown(opener, { key: "Escape" });

      expect(onEscape).toHaveBeenCalledTimes(1);
    });

    it("closes it when a tap on its text left focus on the page", () => {
      const onEscape = vi.fn();
      render(panel("close", onEscape));

      fireEvent.keyDown(document.body, { key: "Escape" });

      expect(onEscape).toHaveBeenCalledTimes(1);
    });

    it("closes it once when focus is inside it", () => {
      const onEscape = vi.fn();
      render(panel("close", onEscape));

      fireEvent.keyDown(screen.getByTestId("welcome-next"), { key: "Escape" });

      expect(onEscape).toHaveBeenCalledTimes(1);
    });

    it("closes it for an Escape that arrives right after it is put on the page, before its passive effects have run", async () => {
      document.body.innerHTML = '<div id="root"></div><div id="host"></div>';
      const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
      const wasActEnvironment = globals.IS_REACT_ACT_ENVIRONMENT;
      globals.IS_REACT_ACT_ENVIRONMENT = false;
      const onEscape = vi.fn();
      const root = createRoot(document.getElementById("host") as HTMLElement);
      const onPage = new Promise<void>((resolve) => {
        new MutationObserver((_records, observer) => {
          if (!document.querySelector('[data-testid="welcome-overlay"]')) return;
          observer.disconnect();
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          resolve();
        }).observe(document.body, { childList: true, subtree: true });
      });

      root.render(panel("close", onEscape));
      await onPage;

      expect(onEscape).toHaveBeenCalledTimes(1);
      root.unmount();
      globals.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment;
    });

    it("leaves Escape to a dialog opened above it", () => {
      const onEscape = vi.fn();
      render(
        <>
          {panel("close", onEscape)}
          <div role="alertdialog">
            <button data-testid="above">Above</button>
          </div>
        </>,
      );

      fireEvent.keyDown(screen.getByTestId("above"), { key: "Escape" });

      expect(onEscape).not.toHaveBeenCalled();
    });

    it("leaves an Escape at the page to a dialog opened above it, which the page's interstitial stack lists", () => {
      const onEscape = vi.fn();
      function UpperDialog() {
        useRegisterInterstitial("modal");
        return null;
      }
      render(
        <InterstitialStateProvider>
          {panel("close", onEscape)}
          <UpperDialog />
        </InterstitialStateProvider>,
      );

      fireEvent.keyDown(document.body, { key: "Escape" });

      expect(onEscape).not.toHaveBeenCalled();
    });

    it("leaves an Escape that something else already handled", () => {
      const onEscape = vi.fn();
      render(panel("close", onEscape));
      const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      handled.preventDefault();

      document.body.dispatchEvent(handled);

      expect(onEscape).not.toHaveBeenCalled();
    });

    it("stops listening when it closes", () => {
      const onEscape = vi.fn();
      const view = render(panel("close", onEscape));
      view.unmount();

      fireEvent.keyDown(document.body, { key: "Escape" });

      expect(onEscape).not.toHaveBeenCalled();
    });
  });
});

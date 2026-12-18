/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useDisplayProfile", () => ({ useDisplayProfile: () => ({ profile: "medium" }) }));

import { WelcomePanel } from "@/components/welcome/WelcomePanel";

const panel = (backAction: "none" | "back" | "close") => (
  <WelcomePanel
    step="connect"
    title="Connect your C64"
    stepNumber={1}
    stepCount={1}
    backAction={backAction}
    onEscape={vi.fn()}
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
});

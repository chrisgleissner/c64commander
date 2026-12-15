/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let neverConnected = true;
vi.mock("@/lib/connection/demoOfferMemory", () => ({ hasNeverConnectedDevice: () => neverConnected }));
const flowLoad = vi.hoisted(() => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  return { released, release };
});
vi.mock("@/components/welcome/WelcomeFlow", async () => {
  await flowLoad.released;
  return { default: () => <div data-testid="welcome-flow-stub" /> };
});

import { WelcomeHost } from "@/components/welcome/WelcomeHost";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { isWelcomeActive, resetWelcomeSessionForTests, skipWelcome } from "@/lib/welcome/welcomeSession";
import { saveWelcomeState } from "@/lib/welcome/welcomeState";

describe("WelcomeHost", () => {
  beforeEach(() => {
    localStorage.clear();
    resetWelcomeSessionForTests();
    saveStartupModeByUser("default");
    neverConnected = true;
  });

  it("covers the app with an opaque screen while the flow loads, and swaps it for the flow", async () => {
    render(<WelcomeHost />);
    expect(screen.getByTestId("welcome-loading")).toHaveClass("bg-background", "fixed", "inset-0");
    expect(screen.queryByTestId("welcome-flow-stub")).toBeNull();

    flowLoad.release();
    expect(await screen.findByTestId("welcome-flow-stub")).toBeInTheDocument();
    expect(screen.queryByTestId("welcome-loading")).toBeNull();
  });

  it("opens the welcome on a new installation, in the same commit as the first render", async () => {
    render(<WelcomeHost />);
    expect(isWelcomeActive()).toBe(true);
    expect(await screen.findByTestId("welcome-flow-stub")).toBeInTheDocument();
  });

  it.each([
    ["a device has connected before", () => (neverConnected = false)],
    ["the start-up mode is not the default", () => saveStartupModeByUser("demo")],
    ["the welcome was answered", () => saveWelcomeState({ completedAt: 1, skippedAt: null, choice: "demo" })],
    ["the welcome was skipped", () => saveWelcomeState({ completedAt: null, skippedAt: 1, choice: null })],
  ])("stays closed when %s", (_label, arrange) => {
    arrange();
    render(<WelcomeHost />);
    expect(isWelcomeActive()).toBe(false);
    expect(screen.queryByTestId("welcome-flow-stub")).toBeNull();
    expect(screen.queryByTestId("welcome-loading")).toBeNull();
  });

  it("goes away when the welcome ends", async () => {
    render(<WelcomeHost />);
    await screen.findByTestId("welcome-flow-stub");
    act(() => skipWelcome());
    expect(screen.queryByTestId("welcome-flow-stub")).toBeNull();
  });
});

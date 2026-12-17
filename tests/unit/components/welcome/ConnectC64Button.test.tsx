/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectC64Button, connectC64Label } from "@/components/welcome/ConnectC64Button";
import { getWelcomeMode, isWelcomeActive, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";

let connectionState = "OFFLINE_NO_DEMO";
vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => ({ state: connectionState }),
}));

describe("ConnectC64Button", () => {
  beforeEach(() => {
    connectionState = "OFFLINE_NO_DEMO";
    resetWelcomeSessionForTests();
  });

  it.each([
    [false, "Connect your C64"],
    [true, "Connect another C64"],
  ])("labels itself for connected=%s", (connected, label) => {
    expect(connectC64Label(connected)).toBe(label);
  });

  it.each(["OFFLINE_NO_DEMO", "DEMO_ACTIVE", "DISCOVERING"])("reads Connect your C64 in state %s", (state) => {
    connectionState = state;
    render(<ConnectC64Button testId="entry" />);
    expect(screen.getByTestId("entry")).toHaveTextContent("Connect your C64");
  });

  it("reads Connect another C64 while a C64 is connected", () => {
    connectionState = "REAL_CONNECTED";
    render(<ConnectC64Button testId="entry" />);
    expect(screen.getByTestId("entry")).toHaveTextContent("Connect another C64");
  });

  it("closes the surface it sits on first, then opens the wizard by hand", () => {
    const order: string[] = [];
    render(
      <ConnectC64Button testId="entry" beforeOpen={() => order.push(`closed, wizard open: ${isWelcomeActive()}`)} />,
    );

    fireEvent.click(screen.getByTestId("entry"));

    expect(order).toEqual(["closed, wizard open: false"]);
    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
  });
});

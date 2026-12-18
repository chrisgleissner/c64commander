/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DemoConnectCard } from "@/pages/home/components/DemoConnectCard";
import { getWelcomeMode, isWelcomeActive, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";

let connectionState = "DEMO_ACTIVE";
vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => ({ state: connectionState }),
}));

describe("the Connect your C64 card Home shows in Demo Mode", () => {
  beforeEach(() => {
    connectionState = "DEMO_ACTIVE";
    resetWelcomeSessionForTests();
  });

  it("offers Connect your C64 and opens the wizard by hand", () => {
    render(<DemoConnectCard />);

    const connect = screen.getByTestId("home-connect-c64-demo-wizard");
    expect(connect).toHaveTextContent("Connect your C64");
    fireEvent.click(connect);
    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
  });

  it.each(["REAL_CONNECTED", "OFFLINE_NO_DEMO", "DISCOVERING"])("shows nothing in state %s", (state) => {
    connectionState = state;
    render(<DemoConnectCard />);
    expect(screen.queryByTestId("home-connect-c64-demo")).toBeNull();
  });
});

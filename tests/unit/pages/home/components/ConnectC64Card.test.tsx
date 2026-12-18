/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { subscribeModeDialog, type ModeDialogKind } from "@/lib/appMode/modeDialogRequests";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConnectC64Card } from "@/pages/home/components/ConnectC64Card";
import { resetSavedDevicesCacheForTests } from "@/lib/savedDevices/store";
import {
  recordManualHost,
  recordProbeOutcome,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";
import { subscribeSectionOpenRequest } from "@/lib/ui/collapsibleSectionStore";
import { getWelcomeMode, isWelcomeActive, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";

const seedSelectedDevice = (lastSuccessfulConnectionAt: string | null) => {
  localStorage.setItem(
    "c64u_saved_devices:v1",
    JSON.stringify({
      version: 1,
      selectedDeviceId: "home",
      devices: [{ id: "home", host: "192.0.2.146", httpPort: 80, lastSuccessfulConnectionAt }],
      summaries: {},
      summaryLru: [],
    }),
  );
  resetSavedDevicesCacheForTests();
};

const CurrentPath = () => <span data-testid="current-path">{useLocation().pathname}</span>;

const renderCard = () =>
  render(
    <MemoryRouter initialEntries={["/"]}>
      <ConnectC64Card />
      <CurrentPath />
    </MemoryRouter>,
  );

describe("the card Home shows while no C64 Ultimate is connected", () => {
  beforeEach(() => {
    localStorage.clear();
    resetConnectionHelpStateForTests();
    resetWelcomeSessionForTests();
  });
  afterEach(() => resetSavedDevicesCacheForTests());

  it("shows what is wrong in place of its general advice once connection help knows, so Home shows one card", async () => {
    seedSelectedDevice(null);
    recordManualHost("192.0.2.5");
    recordProbeOutcome("192.0.2.5", "refused", null);
    renderCard();

    expect(await screen.findByTestId("home-connection-help-card")).toHaveAttribute(
      "data-situation",
      "c64-remote-control-off",
    );
    expect(screen.queryByText(/same network, with its network services on/)).toBeNull();
    expect(screen.getByTestId("home-connect-c64-wizard")).toBeInTheDocument();
  });

  it("asks a user without a working device to connect one, as the main button", () => {
    seedSelectedDevice(null);
    renderCard();

    expect(screen.getByRole("heading")).toHaveTextContent("Connect a C64 Ultimate");
    const connect = screen.getByTestId("home-connect-c64-wizard");
    expect(connect).toHaveTextContent("Connect your C64");
    expect(connect.className).toContain("bg-primary");
    expect(screen.queryByTestId("home-connect-c64-setup")).toBeNull();
    expect(screen.queryByText("Set up a device")).toBeNull();
  });

  it("opens the connection wizard by hand from the card", () => {
    seedSelectedDevice(null);
    renderCard();

    fireEvent.click(screen.getByTestId("home-connect-c64-wizard"));

    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
  });

  // Out and about with a device that has connected before, "Set up a device" read as if it had been lost.
  it("tells a user whose device has connected before that it is out of reach and reconnects by itself", () => {
    seedSelectedDevice("2026-09-15T10:00:00.000Z");
    renderCard();

    expect(screen.getByRole("heading")).toHaveTextContent("C64 Ultimate out of reach");
    expect(screen.getByText(/connects again by itself/)).toBeInTheDocument();
    expect(screen.getByTestId("home-connect-c64-setup")).toHaveTextContent("Connection settings");
    expect(screen.getByTestId("home-connect-c64-wizard")).toHaveTextContent("Connect your C64");
  });

  it("SPM-HOME-04 offline Full App offers Use SID Player, which opens the Enter confirmation", () => {
    seedSelectedDevice(null);
    const seen: ModeDialogKind[] = [];
    const unsubscribe = subscribeModeDialog((kind) => seen.push(kind));
    renderCard();

    fireEvent.click(screen.getByTestId("home-connect-c64-use-sid-player"));
    unsubscribe();
    expect(screen.getByTestId("home-connect-c64-use-sid-player")).toHaveTextContent("Use SID Player");
    expect(seen).toEqual(["enter"]);
  });

  it("SPM-HOME-04 a user with a known device that is away is offered it too, as a secondary button", () => {
    seedSelectedDevice("2026-09-15T10:00:00.000Z");
    renderCard();

    expect(screen.getByTestId("home-connect-c64-use-sid-player")).toBeInTheDocument();
    expect(screen.getByTestId("home-connect-c64-setup")).toBeInTheDocument();
  });

  it("opens the Connection section of Settings when a user whose device is away asks for its settings", () => {
    seedSelectedDevice("2026-09-15T10:00:00.000Z");
    const requested: string[] = [];
    const unsubscribe = subscribeSectionOpenRequest((scope, id) => requested.push(`${scope}:${id}`));
    renderCard();

    fireEvent.click(screen.getByTestId("home-connect-c64-setup"));
    unsubscribe();

    expect(screen.getByTestId("current-path")).toHaveTextContent("/settings");
    expect(requested).toEqual(["settings:connection"]);
  });
});

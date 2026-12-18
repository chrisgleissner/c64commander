/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let connectionState = "OFFLINE_NO_DEMO";
const probeState = { state: "OFFLINE_NO_DEMO", deviceInfo: null };
vi.mock("@/hooks/useConnectionState", () => ({
  useConnectionState: () => ({ state: connectionState }),
  useConnectionProbeState: () => probeState,
}));

let audioState = "off";
let videoState = "off";
vi.mock("@/hooks/useAvMirror", () => ({
  useAvMirror: () => ({ audio: { state: audioState }, video: { state: videoState } }),
}));

const discoverConnection = vi.fn(async () => undefined);
vi.mock("@/lib/connection/connectionManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connection/connectionManager")>()),
  discoverConnection: (...args: unknown[]) => discoverConnection(...(args as [])),
}));

import { ConnectionHelpSheet } from "@/components/connection/ConnectionHelpSheet";
import { BadgeExplanation } from "@/components/connection/BadgeExplanation";
import { HomeConnectionHelpCard } from "@/components/connection/HomeConnectionHelpCard";
import { LiveViewConnectionHelpCard } from "@/components/connection/LiveViewConnectionHelpCard";
import { DiagnosticsConnectionHelpCard } from "@/components/diagnostics/DiagnosticsConnectionHelpCard";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { getWelcomeMode, isWelcomeActive, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { registerRepairActionHandler } from "@/lib/connection/connectionHelpActions";
import { liveViewRequirements } from "@/lib/connection/liveViewRequirements";
import { variant } from "@/generated/variant";
import { appDeviceName } from "@/lib/docs/deviceNames";
import { BADGE_EXPLANATION } from "@/lib/connection/connectionHelpMessages";
import {
  closeConnectionHelp,
  getConnectionHelpSheet,
  openConnectionHelp,
  resetConnectionHelpSheetForTests,
} from "@/lib/connection/connectionHelpSheet";
import {
  recordManualHost,
  recordNetworkServices,
  recordProbeOutcome,
  recordRepairing,
  recordStreamStartResult,
  recordStreamStopped,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";

const noCable = Object.assign(new Error("HTTP 500"), {
  c64uHttpStatus: 500,
  c64uResponseBodyIsJson: true,
  c64uFirmwareErrors: ["No Operational Network Interface"],
});

const refuseAt = (host: string) => {
  recordManualHost(host);
  recordProbeOutcome(host, "refused", null);
};

beforeEach(() => {
  connectionState = "OFFLINE_NO_DEMO";
  probeState.state = "OFFLINE_NO_DEMO";
  audioState = "off";
  videoState = "off";
  discoverConnection.mockClear();
  resetConnectionHelpStateForTests();
  resetConnectionHelpSheetForTests();
  saveStartupModeByUser("default");
});

describe("ConnectionHelpSheet", () => {
  it("renders nothing while closed", () => {
    render(<ConnectionHelpSheet />);
    expect(screen.queryByTestId("connection-help-sheet")).toBeNull();
  });

  it("shows the card for the diagnosed situation, with its title in the sheet header", () => {
    refuseAt("192.0.2.5");
    render(<ConnectionHelpSheet />);

    act(() => openConnectionHelp());

    expect(screen.getByTestId("connection-help-sheet-title")).toHaveTextContent(
      "Your C64 is there, but remote control is off",
    );
    expect(screen.getByTestId("connection-help-card")).toHaveAttribute("data-situation", "c64-remote-control-off");
    expect(screen.getAllByRole("heading", { name: /remote control is off/ })).toHaveLength(1);
  });

  it("shows the situation the caller named instead of the diagnosis", () => {
    refuseAt("192.0.2.5");
    render(<ConnectionHelpSheet />);

    act(() => openConnectionHelp("c64-not-answering"));

    expect(screen.getByTestId("connection-help-card")).toHaveAttribute("data-situation", "c64-not-answering");
    expect(screen.getByTestId("connection-help-sheet-title")).toHaveTextContent("Can't reach the C64");
  });

  it("shows that everything works when nothing is wrong", () => {
    render(<ConnectionHelpSheet />);
    act(() => openConnectionHelp());
    expect(screen.getByTestId("connection-help-card")).toHaveAttribute("data-situation", "all-good");
  });

  it("shows repair progress only on guidance with a repair action", () => {
    render(<ConnectionHelpSheet />);
    act(() => openConnectionHelp("finish-setup"));
    const progress = "Turning on access and checking that it works…";
    expect(screen.queryByText(progress)).toBeNull();

    act(() => recordRepairing(true));
    expect(screen.getByText(progress)).toBeVisible();
    expect(screen.getByTestId("connection-help-primary")).toBeDisabled();

    act(() => openConnectionHelp("c64-not-answering"));
    expect(screen.queryByText(progress)).toBeNull();
    expect(screen.getByTestId("connection-help-primary")).toBeEnabled();
  });

  it("closes from its close button", () => {
    render(<ConnectionHelpSheet />);
    act(() => openConnectionHelp("c64-not-answering"));

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(getConnectionHelpSheet().open).toBe(false);
  });

  it("closes when a card button says not now", () => {
    registerRepairActionHandler(vi.fn());
    render(<ConnectionHelpSheet />);
    act(() => openConnectionHelp("finish-setup"));

    fireEvent.click(screen.getByTestId("connection-help-secondary"));

    expect(getConnectionHelpSheet().open).toBe(false);
  });

  it("retries through a manual rediscovery", () => {
    render(<ConnectionHelpSheet />);
    act(() => openConnectionHelp("c64-not-answering"));

    fireEvent.click(screen.getByTestId("connection-help-primary"));

    expect(discoverConnection).toHaveBeenCalledWith("manual");
  });
});

describe("HomeConnectionHelpCard", () => {
  it("shows the card while no C64 answers", async () => {
    refuseAt("192.0.2.5");
    render(<HomeConnectionHelpCard />);
    expect(await screen.findByTestId("home-connection-help-card")).toHaveAttribute(
      "data-situation",
      "c64-remote-control-off",
    );
  });

  it.each(["REAL_CONNECTED", "DEMO_ACTIVE"])("is absent while the connection is %s", (state) => {
    refuseAt("192.0.2.5");
    connectionState = state;
    render(<HomeConnectionHelpCard />);
    expect(screen.queryByTestId("home-connection-help-card")).toBeNull();
  });

  it("is absent in SID Player", () => {
    refuseAt("192.0.2.5");
    saveStartupModeByUser("sid-player");
    try {
      render(<HomeConnectionHelpCard />);
      expect(screen.queryByTestId("home-connection-help-card")).toBeNull();
    } finally {
      saveStartupModeByUser("default");
    }
  });

  it("is absent when there is nothing to report yet", () => {
    render(<HomeConnectionHelpCard />);
    expect(screen.queryByTestId("home-connection-help-card")).toBeNull();
  });
});

describe("LiveViewConnectionHelpCard", () => {
  it("shows the cable card when the stream start was refused for want of an Ethernet link", () => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    videoState = "error";
    recordStreamStartResult("video", noCable);
    render(<LiveViewConnectionHelpCard />);

    expect(screen.getByTestId("live-view-connection-help-card")).toHaveAttribute(
      "data-situation",
      "live-view-needs-cable",
    );
  });

  it("explains a stream start refused by a firmware without the route, without the requirements list", () => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    videoState = "error";
    recordStreamStartResult("video", Object.assign(new Error("HTTP 404"), { c64uHttpStatus: 404 }));
    render(<LiveViewConnectionHelpCard />);

    expect(screen.getByTestId("live-view-connection-help-card")).toHaveAttribute(
      "data-situation",
      "live-view-needs-firmware",
    );
    expect(screen.getByTestId("live-view-connection-help-card")).toHaveTextContent("Updating its firmware adds it.");
    expect(screen.queryByTestId("live-view-requirements")).toBeNull();
  });

  it("explains a stream that stopped arriving, followed by what Live View needs", () => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    audioState = "error";
    recordStreamStopped("audio", true);
    render(<LiveViewConnectionHelpCard />);

    expect(screen.getByTestId("live-view-connection-help-card")).toHaveAttribute(
      "data-situation",
      "live-view-stream-stopped",
    );
    const requirements = screen.getByTestId("live-view-requirements");
    expect(requirements).toHaveTextContent("What Live View needs");
    const expected = liveViewRequirements(appDeviceName(variant.appId));
    expect(screen.getAllByTestId(/^live-view-requirement-/).map((item) => item.getAttribute("data-testid"))).toEqual(
      expected.map((item) => `live-view-requirement-${item.id}`),
    );
    for (const item of expected) {
      expect(requirements).toHaveTextContent(item.title);
      expect(requirements).toHaveTextContent(item.detail);
    }
  });

  it("shows what Live View needs under the cable card too", () => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    videoState = "error";
    recordStreamStartResult("video", noCable);
    render(<LiveViewConnectionHelpCard />);
    expect(screen.getByTestId("live-view-requirements")).toBeInTheDocument();
  });

  it("is absent while neither feed is in error", () => {
    recordStreamStartResult("video", noCable);
    render(<LiveViewConnectionHelpCard />);
    expect(screen.queryByTestId("live-view-connection-help-card")).toBeNull();
  });

  it("is absent for a failure that is not about the cable or the phone", () => {
    audioState = "error";
    recordStreamStartResult("video", new Error("something else"));
    render(<LiveViewConnectionHelpCard />);
    expect(screen.queryByTestId("live-view-connection-help-card")).toBeNull();
  });

  it("clears once a stream started", () => {
    videoState = "error";
    recordStreamStartResult("video", noCable);
    const { rerender } = render(<LiveViewConnectionHelpCard />);
    expect(screen.getByTestId("live-view-connection-help-card")).toBeInTheDocument();

    act(() => recordStreamStartResult("video", null));
    rerender(<LiveViewConnectionHelpCard />);

    expect(screen.queryByTestId("live-view-connection-help-card")).toBeNull();
  });
});

describe("BadgeExplanation", () => {
  it("shows the badge sentence", () => {
    render(<BadgeExplanation />);
    expect(screen.getByTestId("badge-explanation")).toHaveTextContent(BADGE_EXPLANATION);
  });
});

describe("DiagnosticsConnectionHelpCard", () => {
  const servicesOn = { wrc: true, ftp: true, telnet: true, dma: false, ident: false } as const;
  const connectWith = (services: { ftp: boolean; telnet: boolean }) => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    recordNetworkServices(getC64APIConfigSnapshot().deviceHost, { ...servicesOn, ...services });
  };

  it("shows nothing when nothing is wrong, because the health panel below already says so", () => {
    connectWith({ ftp: true, telnet: true });
    const { container } = render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows what is wrong while no C64 answers, without a setup offer", () => {
    refuseAt("192.0.2.5");
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(screen.getByTestId("diagnostics-connection-help-card")).toHaveAttribute(
      "data-situation",
      "c64-remote-control-off",
    );
    expect(screen.queryByTestId("diagnostics-connection-help-setup")).toBeNull();
  });

  it("offers Connect your C64 beside what is wrong while no C64 answers, and opens the wizard by hand", () => {
    refuseAt("192.0.2.5");
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    const connect = screen.getByTestId("diagnostics-connect-c64");
    expect(connect).toHaveTextContent("Connect your C64");

    fireEvent.click(connect);

    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
    resetWelcomeSessionForTests();
  });

  it("closes the Diagnostics sheet before it opens the wizard, so the sheet cannot keep pointer and focus", () => {
    refuseAt("192.0.2.5");
    const seen: boolean[] = [];
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => seen.push(isWelcomeActive())} />);

    fireEvent.click(screen.getByTestId("diagnostics-connect-c64"));

    expect(seen).toEqual([false]);
    expect(isWelcomeActive()).toBe(true);
    resetWelcomeSessionForTests();
  });

  it("offers Connect your C64 alone while nothing is connected and nothing is diagnosed yet", () => {
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(screen.getByTestId("diagnostics-connect-c64")).toHaveTextContent("Connect your C64");
  });

  it("does not offer Connect your C64 while a C64 is connected", () => {
    connectWith({ ftp: false, telnet: true });
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(screen.queryByTestId("diagnostics-connect-c64")).toBeNull();
  });

  it("offers to turn on file access, by name, only when file access is off", () => {
    connectWith({ ftp: false, telnet: true });
    const handler = vi.fn();
    const release = registerRepairActionHandler(handler);
    try {
      render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
      const offer = screen.getByTestId("diagnostics-connection-help-setup");
      expect(offer).toHaveTextContent("Turn on file access");
      expect(screen.getByText("File access is switched off.")).toBeInTheDocument();
      fireEvent.click(offer);
      expect(handler).toHaveBeenCalledWith("turn-on-files", "all-good");
    } finally {
      release();
    }
  });

  it("offers to turn on menu access, by name, only when menu access is off", () => {
    connectWith({ ftp: true, telnet: false });
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(screen.getByTestId("diagnostics-connection-help-setup")).toHaveTextContent("Turn on menu access");
  });

  it("offers both by name when both are off", () => {
    connectWith({ ftp: false, telnet: false });
    render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
    expect(screen.getByTestId("diagnostics-connection-help-setup")).toHaveTextContent("Turn on file and menu access");
  });

  it("shows nothing in SID Player", () => {
    saveStartupModeByUser("sid-player");
    try {
      const { container } = render(<DiagnosticsConnectionHelpCard onBeforeConnect={() => undefined} />);
      expect(container).toBeEmptyDOMElement();
    } finally {
      saveStartupModeByUser("default");
    }
  });
});

describe("closeConnectionHelp", () => {
  it("is safe to call when the sheet is already closed", () => {
    closeConnectionHelp();
    expect(getConnectionHelpSheet().open).toBe(false);
  });
});

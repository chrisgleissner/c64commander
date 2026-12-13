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

import { ConnectionDoctorSheet } from "@/components/connection/ConnectionDoctorSheet";
import { BadgeExplanation } from "@/components/connection/BadgeExplanation";
import { HomeDoctorCard } from "@/components/connection/HomeDoctorCard";
import { LiveViewDoctorCard } from "@/components/connection/LiveViewDoctorCard";
import { DiagnosticsDoctorCard } from "@/components/diagnostics/DiagnosticsDoctorCard";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { registerRepairActionHandler } from "@/lib/connection/connectionDoctorActions";
import { BADGE_EXPLANATION } from "@/lib/connection/connectionDoctorCopy";
import {
  closeConnectionDoctor,
  getConnectionDoctorSheet,
  openConnectionDoctor,
  resetConnectionDoctorSheetForTests,
} from "@/lib/connection/connectionDoctorSheet";
import {
  recordManualHost,
  recordProbeOutcome,
  recordStreamStartResult,
  resetDoctorStateForTests,
} from "@/lib/connection/doctorState";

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
  resetDoctorStateForTests();
  resetConnectionDoctorSheetForTests();
  saveStartupModeByUser("default");
});

describe("ConnectionDoctorSheet", () => {
  it("renders nothing while closed", () => {
    render(<ConnectionDoctorSheet />);
    expect(screen.queryByTestId("connection-doctor-sheet")).toBeNull();
  });

  it("shows the card for the diagnosed situation, with its title in the sheet header", () => {
    refuseAt("192.0.2.5");
    render(<ConnectionDoctorSheet />);

    act(() => openConnectionDoctor());

    expect(screen.getByTestId("connection-doctor-sheet-title")).toHaveTextContent(
      "Your C64 is there, but remote control is off",
    );
    expect(screen.getByTestId("connection-doctor-card")).toHaveAttribute("data-situation", "c64-remote-control-off");
    expect(screen.getAllByRole("heading", { name: /remote control is off/ })).toHaveLength(1);
  });

  it("shows the situation the caller named instead of the diagnosis", () => {
    refuseAt("192.0.2.5");
    render(<ConnectionDoctorSheet />);

    act(() => openConnectionDoctor("c64-not-answering"));

    expect(screen.getByTestId("connection-doctor-card")).toHaveAttribute("data-situation", "c64-not-answering");
    expect(screen.getByTestId("connection-doctor-sheet-title")).toHaveTextContent("Your C64 isn't answering yet");
  });

  it("shows that everything works when nothing is wrong", () => {
    render(<ConnectionDoctorSheet />);
    act(() => openConnectionDoctor());
    expect(screen.getByTestId("connection-doctor-card")).toHaveAttribute("data-situation", "all-good");
  });

  it("closes from its close button", () => {
    render(<ConnectionDoctorSheet />);
    act(() => openConnectionDoctor("c64-not-answering"));

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(getConnectionDoctorSheet().open).toBe(false);
  });

  it("closes when a card button says not now", () => {
    registerRepairActionHandler(vi.fn());
    render(<ConnectionDoctorSheet />);
    act(() => openConnectionDoctor("finish-setup"));

    fireEvent.click(screen.getByTestId("connection-doctor-secondary"));

    expect(getConnectionDoctorSheet().open).toBe(false);
  });

  it("retries through a manual rediscovery", () => {
    render(<ConnectionDoctorSheet />);
    act(() => openConnectionDoctor("c64-not-answering"));

    fireEvent.click(screen.getByTestId("connection-doctor-primary"));

    expect(discoverConnection).toHaveBeenCalledWith("manual");
  });
});

describe("HomeDoctorCard", () => {
  it("shows the card while no C64 answers", () => {
    refuseAt("192.0.2.5");
    render(<HomeDoctorCard />);
    expect(screen.getByTestId("home-connection-doctor-card")).toHaveAttribute(
      "data-situation",
      "c64-remote-control-off",
    );
  });

  it.each(["REAL_CONNECTED", "DEMO_ACTIVE"])("is absent while the connection is %s", (state) => {
    refuseAt("192.0.2.5");
    connectionState = state;
    render(<HomeDoctorCard />);
    expect(screen.queryByTestId("home-connection-doctor-card")).toBeNull();
  });

  it("is absent in SID Player", () => {
    refuseAt("192.0.2.5");
    saveStartupModeByUser("sid-player");
    try {
      render(<HomeDoctorCard />);
      expect(screen.queryByTestId("home-connection-doctor-card")).toBeNull();
    } finally {
      saveStartupModeByUser("default");
    }
  });

  it("is absent when there is nothing to report yet", () => {
    render(<HomeDoctorCard />);
    expect(screen.queryByTestId("home-connection-doctor-card")).toBeNull();
  });
});

describe("LiveViewDoctorCard", () => {
  it("shows the cable card when the stream start was refused for want of an Ethernet link", () => {
    connectionState = "REAL_CONNECTED";
    probeState.state = "REAL_CONNECTED";
    videoState = "error";
    recordStreamStartResult(noCable);
    render(<LiveViewDoctorCard />);

    expect(screen.getByTestId("live-view-connection-doctor-card")).toHaveAttribute(
      "data-situation",
      "live-view-needs-cable",
    );
  });

  it("is absent while neither feed is in error", () => {
    recordStreamStartResult(noCable);
    render(<LiveViewDoctorCard />);
    expect(screen.queryByTestId("live-view-connection-doctor-card")).toBeNull();
  });

  it("is absent for a failure that is not about the cable or the phone", () => {
    audioState = "error";
    recordStreamStartResult(new Error("something else"));
    render(<LiveViewDoctorCard />);
    expect(screen.queryByTestId("live-view-connection-doctor-card")).toBeNull();
  });

  it("clears once a stream started", () => {
    videoState = "error";
    recordStreamStartResult(noCable);
    const { rerender } = render(<LiveViewDoctorCard />);
    expect(screen.getByTestId("live-view-connection-doctor-card")).toBeInTheDocument();

    act(() => recordStreamStartResult(null));
    rerender(<LiveViewDoctorCard />);

    expect(screen.queryByTestId("live-view-connection-doctor-card")).toBeNull();
  });
});

describe("BadgeExplanation", () => {
  it("shows the badge sentence", () => {
    render(<BadgeExplanation />);
    expect(screen.getByTestId("badge-explanation")).toHaveTextContent(BADGE_EXPLANATION);
  });
});

describe("DiagnosticsDoctorCard", () => {
  it("says everything is working when nothing is wrong", () => {
    render(<DiagnosticsDoctorCard />);
    expect(screen.getByRole("heading", { name: "Everything is working" })).toBeInTheDocument();
    expect(screen.queryByTestId("diagnostics-doctor-setup")).toBeNull();
  });

  it("shows what is wrong while no C64 answers, without the setup button", () => {
    refuseAt("192.0.2.5");
    render(<DiagnosticsDoctorCard />);
    expect(screen.getByTestId("diagnostics-connection-doctor-card")).toHaveAttribute(
      "data-situation",
      "c64-remote-control-off",
    );
    expect(screen.queryByTestId("diagnostics-doctor-setup")).toBeNull();
  });

  it("offers Set up for me while a real C64 is connected and hands it to the repair handler", () => {
    connectionState = "REAL_CONNECTED";
    const handler = vi.fn();
    const release = registerRepairActionHandler(handler);
    try {
      render(<DiagnosticsDoctorCard />);

      fireEvent.click(screen.getByTestId("diagnostics-doctor-setup"));

      expect(screen.getByTestId("diagnostics-doctor-setup")).toHaveTextContent("Set up for me");
      expect(handler).toHaveBeenCalledWith("set-up", "all-good");
    } finally {
      release();
    }
  });

  it("shows nothing in SID Player", () => {
    saveStartupModeByUser("sid-player");
    try {
      const { container } = render(<DiagnosticsDoctorCard />);
      expect(container).toBeEmptyDOMElement();
    } finally {
      saveStartupModeByUser("default");
    }
  });
});

describe("closeConnectionDoctor", () => {
  it("is safe to call when the sheet is already closed", () => {
    closeConnectionDoctor();
    expect(getConnectionDoctorSheet().open).toBe(false);
  });
});

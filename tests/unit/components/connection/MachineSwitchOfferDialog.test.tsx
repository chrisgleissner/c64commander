/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectionState: "OFFLINE_NO_DEMO",
  saved: {
    selectedDeviceId: "desk",
    devices: [
      { id: "desk", name: "Desk", host: "192.0.2.10" },
      { id: "attic", name: "Attic", host: "192.0.2.20" },
    ],
  },
  welcomeActive: false,
  appMode: "full",
  playbackActive: false,
  mirrorLive: false,
  playbackListeners: new Set<() => void>(),
  switchSavedDevice: vi.fn(async (_id: string): Promise<unknown> => ({ ok: true })),
  reportUserError: vi.fn(),
  addLog: vi.fn(),
}));

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => ({ state: mocks.connectionState }) }));
vi.mock("@/hooks/useSavedDevices", () => ({ useSavedDevices: () => mocks.saved }));
vi.mock("@/hooks/useWelcomeActive", () => ({ useWelcomeActive: () => mocks.welcomeActive }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchSavedDevice }));
vi.mock("@/lib/appMode/appModeStore", () => ({ useAppMode: () => mocks.appMode }));
vi.mock("@/lib/connection/deviceRetarget", () => ({
  readAvMirrorRetargetState: () => ({ videoWasLive: mocks.mirrorLive, audioWasLive: false }),
  hasLiveAvMirror: (state: { videoWasLive: boolean; audioWasLive: boolean }) =>
    state.videoWasLive || state.audioWasLive,
}));
vi.mock("@/lib/playback/activePlaybackSession", () => ({
  isAnyPlaybackActive: () => mocks.playbackActive,
  subscribeActivePlayback: (listener: () => void) => {
    mocks.playbackListeners.add(listener);
    return () => mocks.playbackListeners.delete(listener);
  },
}));
vi.mock("@/lib/streams/avMirrorSession", () => ({ avMirrorSession: { subscribe: () => () => undefined } }));
vi.mock("@/lib/savedDevices/store", () => ({
  getSavedDevicesSnapshot: () => ({ devices: [], verifiedByDeviceId: {} }),
  buildSavedDevicePrimaryLabel: (device: { name: string }) => device.name,
}));
vi.mock("@/lib/uiErrors", () => ({ reportUserError: mocks.reportUserError }));
vi.mock("@/lib/logging", () => ({
  addLog: mocks.addLog,
  buildErrorLogDetails: (error: Error) => ({ error: error.message }),
}));

import { MachineSwitchOfferDialog } from "@/components/connection/MachineSwitchOfferDialog";
import {
  getMachineSwitchOffer,
  offerMachineSwitch,
  resetMachineSwitchOfferForTests,
} from "@/lib/connection/machineSwitchOffer";

const offerAttic = () =>
  act(() => {
    offerMachineSwitch({ deviceId: "attic", fromDeviceId: "desk", machineKey: "attic1" });
  });

describe("MachineSwitchOfferDialog", () => {
  beforeEach(() => {
    resetMachineSwitchOfferForTests();
    mocks.connectionState = "OFFLINE_NO_DEMO";
    mocks.saved = { ...mocks.saved, selectedDeviceId: "desk" };
    mocks.welcomeActive = false;
    mocks.appMode = "full";
    mocks.playbackActive = false;
    mocks.mirrorLive = false;
    mocks.playbackListeners.clear();
    mocks.switchSavedDevice.mockReset();
    mocks.switchSavedDevice.mockResolvedValue({ ok: true });
    mocks.reportUserError.mockClear();
    mocks.addLog.mockClear();
  });

  it("names both C64s and offers Stay and Switch", async () => {
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    expect(await screen.findByTestId("machine-switch-offer-dialog")).toHaveTextContent(
      "Desk did not answer, but Attic did.",
    );
    expect(screen.getByTestId("machine-switch-offer-stay")).toHaveTextContent("Stay");
    expect(screen.getByTestId("machine-switch-offer-switch")).toHaveTextContent("Switch");
  });

  it("stays closed while a tune plays on the phone, and opens when it stops", async () => {
    mocks.playbackActive = true;
    render(<MachineSwitchOfferDialog />);
    offerAttic();
    expect(screen.queryByTestId("machine-switch-offer-dialog")).toBeNull();

    mocks.playbackActive = false;
    act(() => mocks.playbackListeners.forEach((listener) => listener()));

    expect(await screen.findByTestId("machine-switch-offer-dialog")).toBeInTheDocument();
  });

  it("stays closed while Live View runs", () => {
    mocks.mirrorLive = true;
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    expect(screen.queryByTestId("machine-switch-offer-dialog")).toBeNull();
    expect(getMachineSwitchOffer()).not.toBeNull();
  });

  it.each([
    ["the welcome is open", () => (mocks.welcomeActive = true)],
    ["SID Player is the app mode", () => (mocks.appMode = "sid-player")],
    ["a search is running", () => (mocks.connectionState = "DISCOVERING")],
  ])("stays closed while %s", (_name, arrange) => {
    arrange();
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    expect(screen.queryByTestId("machine-switch-offer-dialog")).toBeNull();
  });

  it("drops the question once the selected C64 is connected again", async () => {
    const view = render(<MachineSwitchOfferDialog />);
    offerAttic();
    expect(await screen.findByTestId("machine-switch-offer-dialog")).toBeInTheDocument();

    mocks.connectionState = "REAL_CONNECTED";
    view.rerender(<MachineSwitchOfferDialog />);

    await waitFor(() => expect(getMachineSwitchOffer()).toBeNull());
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
  });

  it("drops the question when the user selected another C64 meanwhile", async () => {
    const view = render(<MachineSwitchOfferDialog />);
    offerAttic();
    mocks.saved = { ...mocks.saved, selectedDeviceId: "attic" };
    view.rerender(<MachineSwitchOfferDialog />);

    await waitFor(() => expect(getMachineSwitchOffer()).toBeNull());
  });

  it("switches to the C64 that answered when Switch is pressed", async () => {
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    fireEvent.click(await screen.findByTestId("machine-switch-offer-switch"));

    await waitFor(() => expect(mocks.switchSavedDevice).toHaveBeenCalledWith("attic"));
    expect(mocks.switchSavedDevice).toHaveBeenCalledTimes(1);
    expect(getMachineSwitchOffer()).toBeNull();
    expect(mocks.reportUserError).not.toHaveBeenCalled();
  });

  it("reports a switch that fails instead of dropping it silently", async () => {
    mocks.switchSavedDevice.mockResolvedValue({ ok: false, error: "No answer from Attic" });
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    fireEvent.click(await screen.findByTestId("machine-switch-offer-switch"));

    await waitFor(() =>
      expect(mocks.reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "MACHINE_SWITCH_OFFER", description: "No answer from Attic" }),
      ),
    );
    expect(mocks.addLog).toHaveBeenCalledWith("warn", "Switching to the C64 that answered failed", expect.anything());
  });

  it("keeps the selected C64 and does not ask again for that machine when Stay is pressed", async () => {
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    fireEvent.click(await screen.findByTestId("machine-switch-offer-stay"));

    await waitFor(() => expect(getMachineSwitchOffer()).toBeNull());
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("c64u_machine_switch_declined_by_device") ?? "{}")).toEqual({
      desk: [{ from: "", machine: "attic1" }],
    });
  });

  it("closes on Escape without remembering Stay, and does not ask again until the app restarts", async () => {
    render(<MachineSwitchOfferDialog />);
    offerAttic();
    await screen.findByTestId("machine-switch-offer-dialog");

    fireEvent.keyDown(screen.getByTestId("machine-switch-offer-dialog"), { key: "Escape" });

    await waitFor(() => expect(getMachineSwitchOffer()).toBeNull());
    expect(mocks.switchSavedDevice).not.toHaveBeenCalled();
    expect(localStorage.getItem("c64u_machine_switch_declined_by_device")).toBeNull();
    offerAttic();
    expect(getMachineSwitchOffer()).toBeNull();
  });

  it("opens with focus on Stay, the choice that changes nothing", async () => {
    render(<MachineSwitchOfferDialog />);
    offerAttic();

    await screen.findByTestId("machine-switch-offer-dialog");

    await waitFor(() => expect(screen.getByTestId("machine-switch-offer-stay")).toHaveFocus());
  });
});

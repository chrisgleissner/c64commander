/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/native/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native/platform")>()),
  getPlatform: () => "android",
}));

import { useConnectionHelp } from "@/hooks/useConnectionHelp";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { recordProbeOutcome, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import {
  noteWifiSettingsFailedToOpen,
  recordNetworkStatus,
  resetNetworkStatusWatchForTests,
} from "@/lib/connection/networkStatusWatch";

const report = (
  transport: "wifi" | "ethernet" | "cellular" | "unknown",
  wifiWithoutInternet = false,
  linkWithoutInternet?: "wifi" | "ethernet",
) =>
  act(() =>
    recordNetworkStatus({ online: true, supported: true, transport, wifiWithoutInternet, linkWithoutInternet }),
  );

describe("useConnectionHelp network type", () => {
  beforeEach(() => {
    resetNetworkStatusWatchForTests();
    resetConnectionHelpStateForTests();
    recordProbeOutcome(getC64APIConfigSnapshot().deviceHost ?? "", "timeout", null);
  });

  it("moves to the phone-off-network situation when the network type becomes mobile data, and back on Wi-Fi", () => {
    report("wifi");
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("c64-not-answering");

    report("cellular");
    expect(result.current.diagnosis.id).toBe("phone-off-network");

    report("wifi");
    expect(result.current.diagnosis.id).toBe("c64-not-answering");
  });

  it("does not take a network of unknown type for mobile data", () => {
    report("cellular");
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("phone-off-network");

    report("unknown");
    expect(result.current.diagnosis.id).toBe("c64-not-answering");
  });

  it("names a Wi-Fi without internet that the app does not use, and drops it when mobile data stops being used", () => {
    report("cellular", true);
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("wifi-not-used");
    expect(result.current.copy.title).toBe("The app is not using your Wi-Fi");

    report("wifi", true);
    expect(result.current.diagnosis.id).toBe("c64-not-answering");
    expect(result.current.copy.notes[0]).toBe("Your Wi-Fi has no internet. That does not matter for your C64.");

    report("wifi", false);
    expect(result.current.copy.notes[0]).not.toContain("no internet");
  });

  it("calls an Ethernet network without internet a wired network, never Wi-Fi", () => {
    report("cellular", true, "ethernet");
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("wifi-not-used");
    expect(result.current.copy.title).toBe("The app is not using your wired network");

    report("ethernet", true);
    expect(result.current.diagnosis.id).toBe("c64-not-answering");
    expect(result.current.copy.notes[0]).toBe("Your wired network has no internet. That does not matter for your C64.");
  });

  it("shows the sentence instead of the settings button when a device policy forbids changing Wi-Fi", () => {
    const send = (wifiSettingsAllowed: boolean) =>
      act(() => recordNetworkStatus({ online: true, supported: true, transport: "cellular", wifiSettingsAllowed }));
    send(true);
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.copy.primary?.id).toBe("open-wifi-settings");

    send(false);
    expect(result.current.copy.primary?.id).toBe("retry");
    expect(result.current.copy.notes).toEqual(["Open your phone's own settings and choose Wi-Fi."]);

    send(true);
    expect(result.current.copy.primary?.id).toBe("open-wifi-settings");
  });

  it("shows the sentence once the settings screen failed to open", () => {
    report("cellular");
    const { result } = renderHook(() => useConnectionHelp());

    act(() => noteWifiSettingsFailedToOpen());

    expect(result.current.copy.notes).toEqual(["Open your phone's own settings and choose Wi-Fi."]);
  });

  it("learns the first network type that is recorded after it was rendered with none", () => {
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("c64-not-answering");

    report("cellular");

    expect(result.current.diagnosis.id).toBe("phone-off-network");
  });
});

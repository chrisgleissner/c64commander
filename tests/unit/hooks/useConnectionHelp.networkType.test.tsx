/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useConnectionHelp } from "@/hooks/useConnectionHelp";
import { getC64APIConfigSnapshot } from "@/lib/c64api";
import { recordProbeOutcome, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";
import { recordNetworkStatus, resetNetworkStatusWatchForTests } from "@/lib/connection/networkStatusWatch";

const report = (transport: "wifi" | "cellular" | "unknown", wifiWithoutInternet = false) =>
  act(() => recordNetworkStatus({ online: true, supported: true, transport, wifiWithoutInternet }));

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
});

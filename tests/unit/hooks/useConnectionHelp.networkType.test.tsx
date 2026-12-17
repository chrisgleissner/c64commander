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

const report = (transport: "wifi" | "cellular" | "unknown") =>
  act(() => recordNetworkStatus({ online: true, supported: true, transport }));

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

  it("learns the first network type that is recorded after it was rendered with none", () => {
    const { result } = renderHook(() => useConnectionHelp());
    expect(result.current.diagnosis.id).toBe("c64-not-answering");

    report("cellular");

    expect(result.current.diagnosis.id).toBe("phone-off-network");
  });
});

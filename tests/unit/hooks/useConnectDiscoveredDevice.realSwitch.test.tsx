/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
}));

vi.mock("@/lib/connection/connectionManager", () => ({
  verifyCurrentConnectionTarget: (...args: unknown[]) => mocks.verify(...args),
  setSavedDeviceSwitchProbeWindow: vi.fn(),
}));
vi.mock("@/lib/playback/activePlaybackSession", () => ({
  hasActivePlaybackToStop: () => false,
  stopActivePlaybackBeforeDeviceSwitch: vi.fn(),
}));
vi.mock("@/lib/ftp/ftpConfig", () => ({ setStoredFtpPort: vi.fn() }));
vi.mock("@/lib/telnet/telnetConfig", () => ({ setStoredTelnetPort: vi.fn() }));
vi.mock("@/lib/deviceInteraction/deviceInteractionManager", () => ({ resetInteractionState: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("@/lib/uiErrors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/uiErrors")>()),
  reportUserError: vi.fn(),
}));

const found = {
  id: "id:AAAAAA",
  address: "192.0.2.10",
  httpPort: 80,
  source: ["lan-scan"],
  product: "C64 Ultimate",
  hostname: "c64u-aaaaaa",
  uniqueId: "AAAAAA",
  requiresPassword: false,
} as unknown as DeviceDiscoveryCandidate;

const answer = { ok: true, deviceInfo: { product: "C64 Ultimate", hostname: "c64u-aaaaaa", unique_id: "AAAAAA" } };

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  </MemoryRouter>
);

describe("connecting to a found C64 with the real saved-device switch", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    mocks.verify.mockReset();
  });

  const startConnection = async (isCurrent: () => boolean) => {
    const store = await import("@/lib/savedDevices/store");
    const { useConnectDiscoveredDevice } = await import("@/hooks/useConnectDiscoveredDevice");
    let finishVerification!: (value: unknown) => void;
    mocks.verify.mockReturnValue(
      new Promise((resolve) => {
        finishVerification = resolve;
      }),
    );
    const onConnected = vi.fn();
    const { result } = renderHook(() => useConnectDiscoveredDevice(onConnected), { wrapper });
    let outcome: Promise<boolean>;
    await act(async () => {
      outcome = result.current.connectCandidate(found, undefined, { isCurrent });
    });
    await waitFor(() => expect(mocks.verify).toHaveBeenCalledTimes(1));
    return { store, onConnected, finishVerification, outcome: outcome! };
  };

  it("records the identity and the time of the connection when the attempt is still wanted", async () => {
    const { store, onConnected, finishVerification, outcome } = await startConnection(() => true);

    await act(async () => {
      finishVerification(answer);
      await outcome;
    });

    await expect(outcome).resolves.toBe(true);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(store.getSelectedSavedDevice()).toMatchObject({ lastKnownUniqueId: "AAAAAA" });
    expect(store.getSelectedSavedDevice()?.lastSuccessfulConnectionAt).not.toBeNull();
  });

  it("neither verifies the saved entry nor reports a connection when the attempt was given up before the answer came", async () => {
    let current = true;
    const { store, onConnected, finishVerification, outcome } = await startConnection(() => current);
    const entryBefore = JSON.stringify(store.getSelectedSavedDevice());
    const summaryBefore = JSON.stringify(store.getSavedDevicesSnapshot().summaries);
    current = false;

    await act(async () => {
      finishVerification(answer);
      await outcome;
    });

    await expect(outcome).resolves.toBe(true);
    expect(onConnected).not.toHaveBeenCalled();
    expect(JSON.stringify(store.getSelectedSavedDevice())).toBe(entryBefore);
    expect(JSON.stringify(store.getSavedDevicesSnapshot().summaries)).toBe(summaryBefore);
  });
});

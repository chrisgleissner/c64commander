/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DeviceSwitchLabPage from "@/pages/DeviceSwitchLabPage";

const mocks = vi.hoisted(() => ({ state: "UNKNOWN", switchDevice: vi.fn(async (_id: string) => undefined) }));

vi.mock("@/hooks/useConnectionState", () => ({ useConnectionState: () => ({ state: mocks.state }) }));
vi.mock("@/hooks/useSavedDeviceSwitching", () => ({ useSavedDeviceSwitching: () => mocks.switchDevice }));
vi.mock("@/hooks/useSavedDevices", () => {
  const device = (id: string) => ({ id, name: id, host: `${id}.test`, httpPort: 80, ftpPort: 21, telnetPort: 23 });
  const saved = { selectedDeviceId: "one", devices: [device("one"), device("two")] };
  return { useSavedDevices: () => saved };
});
vi.mock("@/lib/native/diagnosticsBridge", () => ({ emitNativeDiagnosticsLog: vi.fn(async () => undefined) }));

const page = () => (
  <MemoryRouter>
    <DeviceSwitchLabPage />
  </MemoryRouter>
);

describe("DeviceSwitchLabPage", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON", JSON.stringify({ iterations: 1, interSwitchDelayMs: 0 }));
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.switchDevice.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete window.__c64uLastDeviceSwitchLabResult;
  });

  it("starts the switches by itself, but only after the connection attempt at launch has ended", async () => {
    mocks.state = "UNKNOWN";
    const { rerender } = render(page());
    mocks.state = "DISCOVERING";
    rerender(page());
    expect(screen.getByTestId("device-switch-lab-page")).toBeInTheDocument();
    expect(mocks.switchDevice).not.toHaveBeenCalled();

    mocks.state = "REAL_CONNECTED";
    rerender(page());
    await waitFor(() => expect(window.__c64uLastDeviceSwitchLabResult?.status).toBe("completed"));
    expect(mocks.switchDevice.mock.calls).toEqual([["two"], ["one"]]);
  });
});

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({ addLog: vi.fn() }));
vi.mock("@/lib/logging", () => ({ addLog: logs.addLog }));

import { announceServicesRepaired } from "@/lib/connection/serviceRepairEvents";
import { useRefreshAfterFileAccessRepair } from "@/components/itemSelection/useRefreshAfterFileAccessRepair";

describe("useRefreshAfterFileAccessRepair", () => {
  afterEach(() => logs.addLog.mockClear());

  it("lists the folder again once file access was turned on while the browser shows a failure", () => {
    const refresh = vi.fn();
    renderHook(() => useRefreshAfterFileAccessRepair(true, "could not list", refresh));
    announceServicesRepaired(["ftp"]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("leaves a working listing alone", () => {
    const refresh = vi.fn();
    renderHook(() => useRefreshAfterFileAccessRepair(true, null, refresh));
    announceServicesRepaired(["ftp"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores a repair of menu access only", () => {
    const refresh = vi.fn();
    renderHook(() => useRefreshAfterFileAccessRepair(true, "could not list", refresh));
    announceServicesRepaired(["telnet"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores the repair while the browser shows a source that does not use file access", () => {
    const refresh = vi.fn();
    renderHook(() => useRefreshAfterFileAccessRepair(false, "could not list", refresh));
    announceServicesRepaired(["ftp", "telnet"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops listening once the browser is gone", () => {
    const refresh = vi.fn();
    const { unmount } = renderHook(() => useRefreshAfterFileAccessRepair(true, "could not list", refresh));
    unmount();
    announceServicesRepaired(["ftp"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("logs a listener that throws and still tells the other listeners", () => {
    const refresh = vi.fn();
    renderHook(() =>
      useRefreshAfterFileAccessRepair(true, "could not list", () => {
        throw new Error("listing broke");
      }),
    );
    renderHook(() => useRefreshAfterFileAccessRepair(true, "could not list", refresh));
    announceServicesRepaired(["ftp"]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(logs.addLog).toHaveBeenCalledWith(
      "warn",
      "A listener for a finished repair failed",
      expect.objectContaining({ error: "listing broke", services: ["ftp"] }),
    );
  });
});

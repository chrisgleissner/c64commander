/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mutateAsync = vi.fn(async () => undefined);
vi.mock("@/hooks/useC64Connection", () => ({ useC64SetConfig: () => ({ mutateAsync, isPending: false }) }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
const addLog = vi.fn();
vi.mock("@/lib/logging", () => ({ addLog: (...args: unknown[]) => addLog(...args) }));

import { ConnectionCriticalGuardDialog } from "@/components/config/ConnectionCriticalGuardDialog";
import {
  confirmConnectionCriticalWrite,
  getPendingGuard,
  resetGuardForTests,
} from "@/lib/config/connectionCriticalGuard";
import { GUARD_COPY } from "@/lib/connection/connectionHelpActionMessages";
import type { AuthoritativeConfigValueState } from "@/hooks/useAuthoritativeConfigValueState";
import { useConfigLeafWrite } from "@/pages/config/useConfigLeafWrite";

const authoritativeValues = () =>
  ({
    entriesRef: { current: {} },
    replaceEntry: vi.fn(),
    restoreEntry: vi.fn(),
  }) as unknown as AuthoritativeConfigValueState;

const startWrite = (category: string, item: string, value: string) => {
  const values = authoritativeValues();
  const { result } = renderHook(() => useConfigLeafWrite(values, vi.fn()));
  let outcome!: Promise<boolean>;
  act(() => {
    outcome = result.current.writeLeaf(category, item, value);
  });
  return { outcome, values };
};

describe("the guard on settings that cut the app off", () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    addLog.mockReset();
    resetGuardForTests();
  });

  it("writes nothing when the user chooses Cancel", async () => {
    render(<ConnectionCriticalGuardDialog />);
    const { outcome, values } = startWrite("Network Settings", "Web Remote Control Service", "Disabled");

    expect(await screen.findByText(GUARD_COPY.strong.message)).toBeTruthy();
    expect(screen.getByText("Web Remote Control Service")).toBeTruthy();
    fireEvent.click(screen.getByTestId("connection-guard-cancel"));

    await expect(outcome).resolves.toBe(false);
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(values.replaceEntry).not.toHaveBeenCalled();
    expect(addLog).toHaveBeenCalledWith("info", "Connection setup", {
      step: "guard",
      level: "strong",
      confirmed: false,
    });
  });

  it("writes once the user chooses to go ahead", async () => {
    render(<ConnectionCriticalGuardDialog />);
    const { outcome } = startWrite("WiFi settings", "Wi-Fi SSID", "Garage");

    expect(await screen.findByText(GUARD_COPY.warn.message)).toBeTruthy();
    fireEvent.click(screen.getByTestId("connection-guard-confirm"));

    await expect(outcome).resolves.toBe(true);
    expect(mutateAsync).toHaveBeenCalledWith({ category: "WiFi settings", item: "Wi-Fi SSID", value: "Garage" });
  });

  it("asks nothing for an ordinary setting", async () => {
    const { outcome } = startWrite("Network Settings", "FTP File Service", "Enabled");
    await expect(outcome).resolves.toBe(true);
    expect(getPendingGuard()).toBeNull();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("writes without asking, and says so, when no dialog is mounted to ask", async () => {
    const { outcome } = startWrite("Network Settings", "Host Name", "garage");
    await expect(outcome).resolves.toBe(true);
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(addLog).toHaveBeenCalledWith("warn", expect.stringContaining("no dialog mounted"), {
      item: "Host Name",
      level: "warn",
    });
  });

  it("answers a replaced request with no, so its caller does not wait forever", async () => {
    render(<ConnectionCriticalGuardDialog />);
    const first = confirmConnectionCriticalWrite("Network Settings", "Host Name", "a");
    const second = confirmConnectionCriticalWrite("Network Settings", "Host Name", "b");
    await expect(first).resolves.toBe(false);
    expect(getPendingGuard()).toEqual({ item: "Host Name", level: "warn" });
    fireEvent.click(screen.getByTestId("connection-guard-confirm"));
    await expect(second).resolves.toBe(true);
    await waitFor(() => expect(getPendingGuard()).toBeNull());
  });
});

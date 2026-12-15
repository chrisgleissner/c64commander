/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const addLog = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  addLog,
}));

import {
  getDeclinedServices,
  getRepairConsent,
  setRepairConsent,
  subscribeRepairConsent,
} from "@/lib/connection/repairConsent";

beforeEach(() => {
  localStorage.clear();
  addLog.mockClear();
});

describe("repairConsent", () => {
  it("is not-asked for a device nobody answered for and for an unknown device", () => {
    expect(getRepairConsent("U-1")).toBe("not-asked");
    expect(getRepairConsent(null)).toBe("not-asked");
    expect(getRepairConsent(undefined)).toBe("not-asked");
    expect(getRepairConsent("   ")).toBe("not-asked");
  });

  it("keeps the answer per unique id", () => {
    setRepairConsent("U-1", "declined");
    setRepairConsent("U-2", "accepted");

    expect(getRepairConsent("U-1")).toBe("declined");
    expect(getRepairConsent("U-2")).toBe("accepted");
    expect(getRepairConsent("U-3")).toBe("not-asked");
  });

  it("survives a reload because it is stored", () => {
    setRepairConsent("U-1", "accepted");
    expect(JSON.parse(localStorage.getItem("c64u_repair_consent") ?? "{}")).toEqual({ "U-1": "accepted" });
  });

  it("stores nothing for a device without a unique id", () => {
    setRepairConsent(null, "declined");
    expect(localStorage.getItem("c64u_repair_consent")).toBeNull();
    expect(addLog).not.toHaveBeenCalled();
  });

  it("logs the answer once, without the unique id", () => {
    setRepairConsent("U-SECRET-ID", "declined");
    setRepairConsent("U-SECRET-ID", "declined");

    expect(addLog).toHaveBeenCalledTimes(1);
    expect(addLog).toHaveBeenCalledWith("info", "Connection setup", { step: "consent", answer: "declined" });
    expect(JSON.stringify(addLog.mock.calls)).not.toContain("U-SECRET-ID");
  });

  it("removes the entry when the answer goes back to not-asked", () => {
    setRepairConsent("U-1", "accepted");
    setRepairConsent("U-1", "not-asked");

    expect(getRepairConsent("U-1")).toBe("not-asked");
    expect(JSON.parse(localStorage.getItem("c64u_repair_consent") ?? "{}")).toEqual({});
  });

  it("notifies subscribers on a change and stops after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRepairConsent(listener);
    setRepairConsent("U-1", "accepted");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setRepairConsent("U-1", "declined");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("treats unreadable storage as not-asked and logs a warning with the stack", () => {
    localStorage.setItem("c64u_repair_consent", "{not json");

    expect(getRepairConsent("U-1")).toBe("not-asked");
    expect(addLog).toHaveBeenCalledWith(
      "warn",
      expect.any(String),
      expect.objectContaining({ error: expect.any(String), stack: expect.stringContaining("SyntaxError") }),
    );
  });

  it("ignores stored values that are not a known answer", () => {
    localStorage.setItem("c64u_repair_consent", JSON.stringify({ "U-1": "maybe", "U-2": "declined" }));

    expect(getRepairConsent("U-1")).toBe("not-asked");
    expect(getRepairConsent("U-2")).toBe("declined");
  });

  it("lists FTP and Telnet as declined only after the user declined", () => {
    expect(getDeclinedServices("U-1")).toEqual([]);
    setRepairConsent("U-1", "accepted");
    expect(getDeclinedServices("U-1")).toEqual([]);
    setRepairConsent("U-1", "declined");
    expect(getDeclinedServices("U-1")).toEqual(["FTP", "TELNET"]);
    expect(getDeclinedServices(null)).toEqual([]);
  });
});

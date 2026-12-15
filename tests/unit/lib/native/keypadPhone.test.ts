/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { addLogMock, platformMock, identityMock } = vi.hoisted(() => ({
  addLogMock: vi.fn(),
  platformMock: vi.fn(() => "android"),
  identityMock: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({ addLog: addLogMock }));
vi.mock("@/lib/native/platform", () => ({ getPlatform: platformMock }));
vi.mock("@/lib/native/diagnosticsBridge", () => ({ getNativeDeviceIdentity: identityMock }));

import { isKnownKeypadPhone, readKnownKeypadPhone } from "@/lib/native/keypadPhone";

const KEYPAD_PHONE = { manufacturer: "Commodore", model: "Keypad phone (AppSupport)", device: "F671" };

describe("keypad phone identity", () => {
  beforeEach(() => {
    addLogMock.mockReset();
    platformMock.mockReturnValue("android");
    identityMock.mockReset();
  });

  it("recognises the keypad phone by its maker and device code, in any case", () => {
    expect(isKnownKeypadPhone(KEYPAD_PHONE)).toBe(true);
    expect(isKnownKeypadPhone({ ...KEYPAD_PHONE, manufacturer: " commodore ", device: "f671" })).toBe(true);
  });

  it("does not take another phone for the keypad phone", () => {
    expect(isKnownKeypadPhone({ manufacturer: "Google", model: "Pixel 4", device: "flame" })).toBe(false);
    expect(isKnownKeypadPhone({ ...KEYPAD_PHONE, device: "F672" })).toBe(false);
    expect(isKnownKeypadPhone({ ...KEYPAD_PHONE, manufacturer: "Acme" })).toBe(false);
  });

  it("confirms the keypad phone from the identity Android reports", async () => {
    identityMock.mockResolvedValue(KEYPAD_PHONE);

    await expect(readKnownKeypadPhone()).resolves.toBe(true);
  });

  it("never asks a web build which phone it runs on", async () => {
    platformMock.mockReturnValue("web");

    await expect(readKnownKeypadPhone()).resolves.toBe(false);
    expect(identityMock).not.toHaveBeenCalled();
  });

  it("logs an identity that cannot be read, with its stack, and does not confirm the phone", async () => {
    identityMock.mockRejectedValue(new Error("plugin missing"));

    await expect(readKnownKeypadPhone()).resolves.toBe(false);
    expect(addLogMock).toHaveBeenCalledWith(
      "warn",
      expect.stringContaining("keypad phone"),
      expect.objectContaining({ error: "plugin missing", stack: expect.stringContaining("plugin missing") }),
    );
  });
});

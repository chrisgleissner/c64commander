/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { ensureSystemRoms } = vi.hoisted(() => ({ ensureSystemRoms: vi.fn() }));
vi.mock("@/lib/roms/ensureSystemRoms", () => ({ ensureSystemRoms }));

import { Toaster } from "@/components/ui/toaster";
import { __clearToastStateForTests } from "@/hooks/use-toast";
import { saveLocalEngineAutoRoms, saveNotificationVisibility } from "@/lib/config/appSettings";
import { C64_ROM_BYTES, romFingerprint } from "@/lib/roms/c64SystemRoms";
import { saveRom } from "@/lib/roms/romStore";
import { promptForSystemRoms, resetSystemRomPromptForTests } from "@/lib/roms/promptForSystemRoms";

const PROMPT_TITLE = "On-device playback needs the C64 ROMs";

const syntheticImage = (seed: number, mark: (bytes: Uint8Array) => void) => {
  const bytes = new Uint8Array(C64_ROM_BYTES);
  let state = seed;
  for (let i = 0; i < bytes.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[i] = state >>> 24;
  }
  mark(bytes);
  return bytes;
};

const storeKernal = () => {
  const bytes = syntheticImage(0x1234, (image) => {
    image[0xff80 - 0xe000] = 0x03;
    image[0xfffc - 0xe000] = 0xe2;
    image[0xfffc - 0xe000 + 1] = 0xfc;
  });
  saveRom("kernal", bytes, { description: "test kernal", fingerprint: romFingerprint(bytes), capturedFrom: "test" });
};

const storeBasic = () => {
  const bytes = syntheticImage(0x5678, (image) => {
    "CBMBASIC".split("").forEach((char, index) => {
      image[4 + index] = char.charCodeAt(0);
    });
  });
  saveRom("basic", bytes, { description: "test basic", fingerprint: romFingerprint(bytes), capturedFrom: "test" });
};

describe("promptForSystemRoms", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    __clearToastStateForTests();
    resetSystemRomPromptForTests();
    ensureSystemRoms.mockReset();
    saveNotificationVisibility("all");
    saveLocalEngineAutoRoms(false);
    render(<Toaster />);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the offer by itself after the 10 s limit for a longer text", () => {
    act(() => promptForSystemRoms());

    act(() => void vi.advanceTimersByTime(9_900));
    expect(screen.getByText(PROMPT_TITLE)).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByText(PROMPT_TITLE)).toBeNull();
    expect(ensureSystemRoms).not.toHaveBeenCalled();
  });

  it("switches reading on and reads the ROMs when the action is used", () => {
    act(() => promptForSystemRoms());

    act(() => screen.getByRole("button", { name: "Read them now" }).click());

    expect(ensureSystemRoms).toHaveBeenCalledTimes(1);
  });

  it("takes the offer away when reading the ROMs is switched on elsewhere, because it has nothing left to offer", () => {
    act(() => promptForSystemRoms());
    expect(screen.getByText(PROMPT_TITLE)).toBeInTheDocument();

    act(() => saveLocalEngineAutoRoms(true));
    act(() => void vi.advanceTimersByTime(1_000));

    expect(screen.queryByText(PROMPT_TITLE)).toBeNull();
  });

  it("keeps the offer when an unrelated setting changes", () => {
    act(() => promptForSystemRoms());

    act(() => saveNotificationVisibility("errors-only"));

    expect(screen.getByText(PROMPT_TITLE)).toBeInTheDocument();
  });

  it("takes the offer away once Read from C64 in Settings has stored KERNAL and BASIC, not before", () => {
    act(() => promptForSystemRoms());

    act(() => storeKernal());
    act(() => void vi.advanceTimersByTime(1_000));
    expect(screen.getByText(PROMPT_TITLE)).toBeInTheDocument();

    act(() => storeBasic());
    act(() => void vi.advanceTimersByTime(1_000));
    expect(screen.queryByText(PROMPT_TITLE)).toBeNull();
  });
});

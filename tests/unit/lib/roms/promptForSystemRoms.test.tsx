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
import { promptForSystemRoms, resetSystemRomPromptForTests } from "@/lib/roms/promptForSystemRoms";

const PROMPT_TITLE = "On-device playback needs the C64 ROMs";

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

  it("stays until the offer is used or closed", () => {
    act(() => promptForSystemRoms());

    act(() => void vi.advanceTimersByTime(10 * 60_000));

    expect(screen.getByText(PROMPT_TITLE)).toBeInTheDocument();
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
});

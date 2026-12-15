/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeConnectionHelp,
  getConnectionHelpSheet,
  openConnectionHelp,
  resetConnectionHelpSheetForTests,
  subscribeConnectionHelpSheet,
  useConnectionHelpSheet,
} from "@/lib/connection/connectionHelpSheet";

describe("connectionHelpSheet", () => {
  beforeEach(() => resetConnectionHelpSheetForTests());

  it("starts closed with no situation", () => {
    expect(getConnectionHelpSheet()).toEqual({ open: false, situation: null, fallback: null });
  });

  it("opens on the diagnosed situation by default", () => {
    openConnectionHelp();
    expect(getConnectionHelpSheet()).toEqual({ open: true, situation: null, fallback: null });
  });

  it("opens on the situation the caller names", () => {
    openConnectionHelp("c64-not-answering");
    expect(getConnectionHelpSheet()).toEqual({ open: true, situation: "c64-not-answering", fallback: null });
  });

  it("forgets the situation when it closes, so the next open starts from the diagnosis", () => {
    openConnectionHelp("c64-not-answering");
    closeConnectionHelp();
    openConnectionHelp();
    expect(getConnectionHelpSheet().situation).toBeNull();
  });

  it("notifies subscribers on open and close, and not on a close that changes nothing", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeConnectionHelpSheet(listener);

    closeConnectionHelp();
    expect(listener).not.toHaveBeenCalled();
    openConnectionHelp();
    closeConnectionHelp();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    openConnectionHelp();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("re-renders a component that reads the sheet", () => {
    const { result } = renderHook(() => useConnectionHelpSheet());
    expect(result.current.open).toBe(false);

    act(() => openConnectionHelp("password-needed"));

    expect(result.current).toEqual({ open: true, situation: "password-needed", fallback: null });
  });
});

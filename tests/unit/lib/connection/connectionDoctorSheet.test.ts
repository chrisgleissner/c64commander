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
  closeConnectionDoctor,
  getConnectionDoctorSheet,
  openConnectionDoctor,
  resetConnectionDoctorSheetForTests,
  subscribeConnectionDoctorSheet,
  useConnectionDoctorSheet,
} from "@/lib/connection/connectionDoctorSheet";

describe("connectionDoctorSheet", () => {
  beforeEach(() => resetConnectionDoctorSheetForTests());

  it("starts closed with no situation", () => {
    expect(getConnectionDoctorSheet()).toEqual({ open: false, situation: null });
  });

  it("opens on the diagnosed situation by default", () => {
    openConnectionDoctor();
    expect(getConnectionDoctorSheet()).toEqual({ open: true, situation: null });
  });

  it("opens on the situation the caller names", () => {
    openConnectionDoctor("c64-not-answering");
    expect(getConnectionDoctorSheet()).toEqual({ open: true, situation: "c64-not-answering" });
  });

  it("forgets the situation when it closes, so the next open starts from the diagnosis", () => {
    openConnectionDoctor("c64-not-answering");
    closeConnectionDoctor();
    openConnectionDoctor();
    expect(getConnectionDoctorSheet().situation).toBeNull();
  });

  it("notifies subscribers on open and close, and not on a close that changes nothing", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeConnectionDoctorSheet(listener);

    closeConnectionDoctor();
    expect(listener).not.toHaveBeenCalled();
    openConnectionDoctor();
    closeConnectionDoctor();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    openConnectionDoctor();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("re-renders a component that reads the sheet", () => {
    const { result } = renderHook(() => useConnectionDoctorSheet());
    expect(result.current.open).toBe(false);

    act(() => openConnectionDoctor("password-needed"));

    expect(result.current).toEqual({ open: true, situation: "password-needed" });
  });
});

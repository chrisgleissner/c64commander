/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import React from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDiscoveryResultsOnScreen } from "@/hooks/useDiscoveryResultsOnScreen";
import { ScreenActivityProvider } from "@/hooks/useScreenActivity";
import { isDiscoveryResultOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const listed = [{ id: "a" } as DeviceDiscoveryCandidate];

const renderOnPage = (initiallyActive: boolean) => {
  let slotActive = initiallyActive;
  const rendered = renderHook(() => useDiscoveryResultsOnScreen(listed), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <ScreenActivityProvider active={slotActive}>{children}</ScreenActivityProvider>
    ),
  });
  return {
    unmount: rendered.unmount,
    setActive: (active: boolean) => {
      slotActive = active;
      rendered.rerender();
    },
  };
};

describe("useDiscoveryResultsOnScreen", () => {
  it("marks the C64s as on screen outside any page slot", () => {
    const { unmount } = renderHook(() => useDiscoveryResultsOnScreen(listed));

    expect(isDiscoveryResultOnScreen(listed[0])).toBe(true);
    unmount();
    expect(isDiscoveryResultOnScreen(listed[0])).toBe(false);
  });

  it("marks the C64s as on screen only while the page that lists them is the tab on screen, though visited pages stay mounted", () => {
    const page = renderOnPage(true);
    expect(isDiscoveryResultOnScreen(listed[0])).toBe(true);

    page.setActive(false);
    expect(isDiscoveryResultOnScreen(listed[0])).toBe(false);

    page.setActive(true);
    expect(isDiscoveryResultOnScreen(listed[0])).toBe(true);

    page.unmount();
    expect(isDiscoveryResultOnScreen(listed[0])).toBe(false);
  });

  it("marks nothing for a page that is kept mounted but was never on screen", () => {
    renderOnPage(false);

    expect(isDiscoveryResultOnScreen(listed[0])).toBe(false);
  });
});

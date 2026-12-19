/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SearchNetworkAction } from "@/components/connection/SearchNetworkAction";

const discovery = vi.hoisted(() => ({ sweepRequested: false }));
vi.mock("@/hooks/useDeviceDiscovery", () => ({ useDeviceDiscovery: () => discovery }));

const shownTexts = () => [
  screen.getByTestId("x-search-network").textContent,
  screen.getByTestId("x-search-network-running").textContent,
];

describe("SearchNetworkAction", () => {
  beforeEach(() => {
    discovery.sweepRequested = false;
  });

  it("says that it waits, not that it searches, until the search before it has ended", () => {
    discovery.sweepRequested = true;
    const { rerender } = render(<SearchNetworkAction onSearch={vi.fn()} running testIdPrefix="x" />);
    expect(shownTexts()).toEqual(["Waiting to search this network", "Waiting to search this network"]);

    discovery.sweepRequested = false;
    rerender(<SearchNetworkAction onSearch={vi.fn()} running testIdPrefix="x" />);
    expect(shownTexts()).toEqual(["Searching this network", "Searching this network"]);
  });

  it("offers the search while none is asked for", () => {
    render(<SearchNetworkAction onSearch={vi.fn()} testIdPrefix="x" />);
    expect(shownTexts()).toEqual(["Search this network", ""]);
  });
});

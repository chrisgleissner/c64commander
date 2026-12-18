/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { isDiscoveryResultOnScreen, registerDiscoveryResultsOnScreen } from "@/lib/deviceDiscovery/resultsOnScreen";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const candidate = (id: string) => ({ id }) as DeviceDiscoveryCandidate;

describe("discovery results on screen", () => {
  it("knows a C64 only while a component that shows it is registered", () => {
    expect(isDiscoveryResultOnScreen(candidate("a"))).toBe(false);

    const remove = registerDiscoveryResultsOnScreen([candidate("a")]);
    expect(isDiscoveryResultOnScreen(candidate("a"))).toBe(true);
    expect(isDiscoveryResultOnScreen(candidate("b"))).toBe(false);

    remove();
    expect(isDiscoveryResultOnScreen(candidate("a"))).toBe(false);
  });

  it("keeps a C64 on screen while another component still shows it", () => {
    const removeFirst = registerDiscoveryResultsOnScreen([candidate("a")]);
    const removeSecond = registerDiscoveryResultsOnScreen([candidate("a")]);

    removeFirst();
    expect(isDiscoveryResultOnScreen(candidate("a"))).toBe(true);

    removeSecond();
    expect(isDiscoveryResultOnScreen(candidate("a"))).toBe(false);
  });
});

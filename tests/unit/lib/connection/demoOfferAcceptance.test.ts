/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const manager = vi.hoisted(() => ({ pinned: false, pin: vi.fn() }));

vi.mock("@/lib/connection/connectionManager", () => ({
  isDemoModePinnedByUser: () => manager.pinned,
  pinDemoModeByUserChoice: async () => {
    manager.pin();
    manager.pinned = true;
  },
}));

import {
  acceptAutomaticDemoOffer,
  forgetAcceptedDemoOffer,
  isDemoModeChosenDeliberately,
} from "@/lib/connection/demoOfferAcceptance";
import { pinDemoModeByUserChoice } from "@/lib/connection/connectionManager";

describe("demo offer acceptance", () => {
  beforeEach(() => {
    sessionStorage.clear();
    manager.pinned = false;
    manager.pin.mockReset();
  });

  it("is not a deliberate choice when Demo Mode is not pinned", () => {
    expect(isDemoModeChosenDeliberately()).toBe(false);
  });

  it("is a deliberate choice when the user pinned Demo Mode in the welcome, Settings or as start-up mode", async () => {
    await pinDemoModeByUserChoice();

    expect(isDemoModeChosenDeliberately()).toBe(true);
  });

  it("is not a deliberate choice when the user accepted the automatic offer, although Demo Mode is pinned", async () => {
    await acceptAutomaticDemoOffer();

    expect(manager.pin).toHaveBeenCalledTimes(1);
    expect(manager.pinned).toBe(true);
    expect(isDemoModeChosenDeliberately()).toBe(false);
  });

  it("makes the next Demo Mode a new decision once the acceptance is forgotten", async () => {
    await acceptAutomaticDemoOffer();
    forgetAcceptedDemoOffer();

    expect(isDemoModeChosenDeliberately()).toBe(true);
  });
});

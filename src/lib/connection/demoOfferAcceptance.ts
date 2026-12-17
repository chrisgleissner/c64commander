/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { isDemoModePinnedByUser, pinDemoModeByUserChoice } from "@/lib/connection/connectionManager";
import { persistDemoModeSessionFlag, readDemoModeSessionFlag } from "@/lib/connection/demoModeSession";

export const DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY = "c64u_demo_mode_offer_accepted";

/**
 * Continue in Demo Mode on the offer the app made after a failed connection. It pins Demo Mode like any
 * other choice, and records that the app proposed it, so the search for a C64 keeps its normal pace.
 */
export const acceptAutomaticDemoOffer = async (): Promise<void> => {
  persistDemoModeSessionFlag(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY, true);
  await pinDemoModeByUserChoice();
};

/** Called once the app has left Demo Mode: the next Demo Mode starts as its own decision. */
export const forgetAcceptedDemoOffer = (): void =>
  persistDemoModeSessionFlag(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY, false);

/**
 * Demo Mode the user picked themselves: in the welcome, as the start-up mode, in Settings or in Diagnostics.
 * Demo Mode reached by accepting the automatic offer is not, because the user only took what was proposed.
 */
export const isDemoModeChosenDeliberately = (): boolean =>
  isDemoModePinnedByUser() && !readDemoModeSessionFlag(DEMO_MODE_OFFER_ACCEPTED_SESSION_KEY);

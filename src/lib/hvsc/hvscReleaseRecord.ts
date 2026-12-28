/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { HvscReleaseStatus } from "./hvscReleaseService";
import { loadHvscState, updateHvscState } from "./hvscStateStore";

/** Notes that the release listing was just read, and keeps the publication dates it gave. */
export const recordReleaseListing = ({ baselineDates, updateDates }: HvscReleaseStatus) =>
  updateHvscState({
    lastUpdateCheckUtcMs: Date.now(),
    releaseDates: { ...loadHvscState().releaseDates, ...baselineDates, ...updateDates },
  });

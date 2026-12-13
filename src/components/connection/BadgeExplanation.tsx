/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { BADGE_EXPLANATION } from "@/lib/connection/connectionHelpMessages";

/** One sentence under the badge's device list that says what its colors mean. */
export function BadgeExplanation() {
  return (
    <p className="text-sm text-muted-foreground" data-testid="badge-explanation">
      {BADGE_EXPLANATION}
    </p>
  );
}

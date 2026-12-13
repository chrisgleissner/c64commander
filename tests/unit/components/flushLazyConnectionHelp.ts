/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act } from "@testing-library/react";

/**
 * Lets a lazily loaded connection help card or setup hint finish loading, so that a check that it is
 * absent cannot pass merely because the module had not arrived yet.
 */
export const flushLazyConnectionHelp = () =>
  act(async () => {
    await Promise.all([
      import("@/components/connection/ConnectedHelpCard"),
      import("@/components/connection/FirstLaunchSetupHint"),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

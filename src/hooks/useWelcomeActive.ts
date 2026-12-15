/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useSyncExternalStore } from "react";
import { isWelcomeActive, subscribeWelcome } from "@/lib/welcome/welcomeSession";

/** True while the first-run welcome is on screen. */
export const useWelcomeActive = (): boolean => useSyncExternalStore(subscribeWelcome, isWelcomeActive, isWelcomeActive);

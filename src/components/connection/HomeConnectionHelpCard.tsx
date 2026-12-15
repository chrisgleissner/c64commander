/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { ReactNode } from "react";
import { LazyConnectedHelpCard } from "@/components/connection/lazyConnectionHelp";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useAppMode } from "@/lib/appMode/appModeStore";

/** Home has connection help to give while no C64 answers, and none in Demo Mode or SID Player. */
export const useHomeShowsConnectionHelp = () => {
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  return !sidPlayer && connection.state !== "REAL_CONNECTED" && connection.state !== "DEMO_ACTIVE";
};

/** Shows `allGood` when nothing is diagnosed, so a surface can keep its own words for that case. */
export function HomeConnectionHelpCard({ allGood }: { allGood?: ReactNode }) {
  const shows = useHomeShowsConnectionHelp();
  if (!shows) return allGood ?? null;
  return <LazyConnectedHelpCard testIdPrefix="home" allGood={allGood} />;
}

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedDoctorCard } from "@/components/connection/ConnectedDoctorCard";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useAppMode } from "@/lib/appMode/appModeStore";

/** Home shows the card while no C64 answers, and not at all in Demo Mode or SID Player. */
export function HomeDoctorCard() {
  const connection = useConnectionState();
  const sidPlayer = useAppMode() === "sid-player";
  if (sidPlayer || connection.state === "REAL_CONNECTED" || connection.state === "DEMO_ACTIVE") return null;
  return <ConnectedDoctorCard testIdPrefix="home" />;
}

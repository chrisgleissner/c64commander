/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getAppMode } from "@/lib/appMode/appModeStore";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { getConnectionDoctorSheet, openConnectionDoctor } from "@/lib/connection/connectionDoctorSheet";
import { isNetworkKnownOffline } from "@/lib/connection/networkStatusWatch";

/** True while a control that needs the C64 has nothing to talk to, and the app is not standing in for one. */
export const isNoC64Connected = (): boolean => {
  if (getAppMode() === "sid-player") return false;
  const { state } = getConnectionSnapshot();
  if (state === "REAL_CONNECTED" || state === "DEMO_ACTIVE") return false;
  return state === "OFFLINE_NO_DEMO" || isNetworkKnownOffline();
};

/**
 * The shared answer to a control that needs the C64 being used while none is connected.
 * Returns true when the doctor sheet was opened, so the caller can skip its own message.
 */
export const openDoctorForOfflineControl = (): boolean => {
  if (!isNoC64Connected()) return false;
  if (!getConnectionDoctorSheet().open) openConnectionDoctor();
  return true;
};

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { ConnectionState } from "@/lib/connection/connectionManager";
import { isAutoConnectPending, isAutomaticResultFresh } from "@/lib/connection/autoConnectSingle";
import type { DeviceDiscoveryState } from "@/lib/deviceDiscovery/types";

type DiscoveryResult = Pick<DeviceDiscoveryState, "trigger" | "phase" | "completedAt" | "acknowledged">;

/** A search result the app may connect to by itself: nobody dismissed it, and the app's own search found it recently. */
export const isAutomaticResultOpenToConnect = (discovery: DiscoveryResult): boolean =>
  !discovery.acknowledged && isAutomaticResultFresh(discovery);

/**
 * Whether the automatic connection is about to act on the search result, so the picker keeps quiet. The controller
 * that connects and the picker that would ask use this one rule; with two rules a result only one of them accepts
 * leaves the user with neither a connection nor a choice.
 */
export const isAutoConnectPendingFor = (
  discovery: DiscoveryResult & Pick<DeviceDiscoveryState, "candidates">,
  connectionState: ConnectionState,
): boolean =>
  isAutomaticResultOpenToConnect(discovery) &&
  isAutoConnectPending(discovery.candidates, connectionState, discovery.phase);

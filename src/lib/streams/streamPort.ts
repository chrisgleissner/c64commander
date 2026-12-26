/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { targetOfLiveView } from "./leftoverDeviceStreams";
import { hasListedStreams } from "./streamHolder";
import { defaultPortFor, type StreamName } from "./streamReceiver";

/** How far the second port is above the one that the user has set. */
export const OTHER_PORT_STEP = 10;

/** The port that the last start of each stream has used. */
const lastPorts = new Map<StreamName, number>();

/**
 * The port on which this phone receives the next stream of its own. Ethernet and Wi-Fi of a C64 can have the same address,
 * so late packets of the last stream are kept away by the port: the system chooses a new one each time (0), or two ports
 * alternate if the user has set one. Firmware that does not list its streams has Ethernet only and keeps its port.
 */
export const nextStreamPort = (name: StreamName, port: number, host: string): number => {
  const leftOver = targetOfLiveView(name, "wifi", host);
  let next = port;
  if (leftOver || hasListedStreams(host)) {
    if (port === defaultPortFor(name)) next = 0;
    else if ((lastPorts.get(name) ?? Number(leftOver?.split(":")[1])) === port) next = port + OTHER_PORT_STEP;
  }
  lastPorts.set(name, next);
  return next;
};

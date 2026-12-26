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

/** A port that the user has set is the first of this many that are used in turn, each this far above the last one. */
const PORTS_IN_TURN = 10;
const PORT_STEP = 10;

/** The port that the last start of each stream has used. */
const lastPorts = new Map<StreamName, number>();

/**
 * The port for the next stream to this device. The packets of an earlier stream can still arrive for a while, in the
 * format of the other link and from the same address, and must not reach the next stream. 0 lets the system choose a
 * free port. Firmware that does not list its streams has one link only, and keeps the port.
 */
export const nextStreamPort = (name: StreamName, port: number, host: string): number => {
  const leftOver = targetOfLiveView(name, "wifi", host);
  let next = port;
  if (leftOver || hasListedStreams(host)) {
    const steps = ((lastPorts.get(name) ?? Number(leftOver?.split(":")[1])) - port) / PORT_STEP;
    if (port === defaultPortFor(name)) next = 0;
    else if (steps >= 0 && Number.isInteger(steps)) next = port + PORT_STEP * ((steps + 1) % PORTS_IN_TURN);
  }
  lastPorts.set(name, next);
  return next;
};

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { splitNormalizedDeviceHost } from "@/lib/c64api/hostConfig";
import { isNativePlatform } from "@/lib/native/platform";
import { isMulticastDestination } from "./unicastStart";

/** The web server takes streams over Wi-Fi this far above the port for Ethernet (`web/server/src/streamBridge.ts`). */
const WIFI_PORT_STEP = 10;

/**
 * The address that a stream over Wi-Fi has to go to, or null when it is unknown. The C64 sends Wi-Fi streams to one
 * address only, never to a multicast group, so a receiver that waits in a group needs its own address as well.
 *
 * In a browser the receiver is the web server of the app, which is the only side that knows its address.
 */
export const wifiStreamDestination = async (destination: string, deviceHost: string): Promise<string | null> => {
  if (destination && !isMulticastDestination(destination)) return destination;
  // The phone waits in the group because it does not know its own address.
  if (isNativePlatform()) return null;
  const port = Number(destination.split(":")[1]) + WIFI_PORT_STEP;
  const address = await readServerAddress(splitNormalizedDeviceHost(deviceHost).host);
  return address ? `${address}:${port}` : null;
};

const readServerAddress = async (host: string): Promise<string | null> => {
  const response = await fetch(`/api/streams/address?host=${encodeURIComponent(host)}`);
  if (!response.ok) {
    throw new Error(`The web server did not name its address: HTTP ${response.status} ${await response.text()}`);
  }
  const { address } = (await response.json()) as { address?: unknown };
  return typeof address === "string" ? address : null;
};

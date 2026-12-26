/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import dgram from "node:dgram";
import { splitDeviceHostValue } from "./hostValidation.js";

/**
 * The address of this server that the C64 can send to. A stream over Wi-Fi goes to one address, and the browser that
 * shows it cannot know the address of the server.
 *
 * Connecting a UDP socket sends nothing; it only makes the system pick the interface toward the C64.
 * `configured` overrides that for a server in a container, whose own address the C64 cannot reach.
 */
export const findStreamAddress = async (deviceHost: string, configured?: string): Promise<string> => {
  if (configured?.trim()) return configured.trim();
  const host = splitDeviceHostValue(deviceHost)?.host ?? deviceHost;
  const socket = dgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      // The callback of connect gets the error of a name that does not resolve, although its type leaves that out.
      socket.connect(9, host, ((error?: Error) => (error ? reject(error) : resolve())) as () => void);
    });
    return socket.address().address;
  } finally {
    socket.close();
  }
};

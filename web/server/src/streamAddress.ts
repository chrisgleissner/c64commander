/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import dgram from "node:dgram";
import { isIPv4 } from "node:net";
import { splitDeviceHostValue } from "./hostValidation.js";

/** The value of WEB_STREAM_ADDRESS cannot be used, so only the person who runs the server can help. */
export class StreamAddressError extends Error {}

/** `value` if a stream can be sent there: the IPv4 address of one machine. */
const checkedAddress = (value: string): string => {
  const first = isIPv4(value) ? Number(value.split(".")[0]) : 0;
  // 0 is no address, 127 is the C64 itself, and 224 and up are groups.
  if (first === 0 || first === 127 || first >= 224) {
    throw new StreamAddressError(
      `WEB_STREAM_ADDRESS must be the IPv4 address of the machine that runs this server, but is "${value}"`,
    );
  }
  return value;
};

/**
 * The address of this server that the C64 can send to. A stream over Wi-Fi goes to one address, and the browser that
 * shows it cannot know the address of the server.
 *
 * Connecting a UDP socket sends nothing; it only makes the system pick the interface toward the C64.
 * `configured` overrides that for a server in a container, whose own address the C64 cannot reach.
 */
export const findStreamAddress = async (deviceHost: string, configured?: string): Promise<string> => {
  if (configured?.trim()) return checkedAddress(configured.trim());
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

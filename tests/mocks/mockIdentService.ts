/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as dgram from "node:dgram";

/** The firmware cuts the request at 36 characters, so the token echoed after "json" has at most 32. */
const IDENT_REQUEST_LIMIT = 36;

export type MockIdentity = {
  product: string;
  firmware_version: string;
  fpga_version: string;
  hostname: string;
  menu_header: string;
  unique_id?: string | null;
  /** Set when the device has a network password; the firmware then adds `password_protected: true`. */
  passwordProtected?: boolean;
};

/** The answer of the firmware's ident thread to one request, or null when the request is not a JSON ident request. */
export const identAnswer = (request: string, identity: MockIdentity): string | null => {
  if (!request.startsWith("json")) return null;
  const answer: Record<string, unknown> = {
    product: identity.product,
    firmware_version: identity.firmware_version,
    fpga_version: identity.fpga_version,
    hostname: identity.hostname,
    menu_header: identity.menu_header,
    your_string: request.slice(0, IDENT_REQUEST_LIMIT).slice(4),
  };
  if (identity.passwordProtected) answer.password_protected = true;
  if (identity.unique_id) answer.unique_id = identity.unique_id;
  return JSON.stringify(answer);
};

export type MockIdentService = {
  port: number;
  /** Requests received, in order, with the address and port they came from. */
  requests: Array<{ text: string; from: { address: string; port: number } }>;
  close: () => Promise<void>;
};

/**
 * Answers ident requests on loopback, on `port` (default: any free port; the real service uses UDP 64, which needs
 * privileges). Nothing is ever sent beyond 127.0.0.1, so a test using it cannot reach a network.
 */
export const startMockIdentService = (identity: MockIdentity, port = 0): Promise<MockIdentService> =>
  new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const requests: MockIdentService["requests"] = [];
    socket.on("message", (message, from) => {
      const text = message.toString("latin1");
      requests.push({ text, from: { address: from.address, port: from.port } });
      const answer = identAnswer(text, identity);
      if (answer !== null) socket.send(answer, from.port, from.address);
    });
    socket.once("error", reject);
    socket.bind(port, "127.0.0.1", () => {
      socket.off("error", reject);
      resolve({
        port: socket.address().port,
        requests,
        close: () => new Promise<void>((done) => socket.close(() => done())),
      });
    });
  });

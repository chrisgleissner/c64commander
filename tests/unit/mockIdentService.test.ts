/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as dgram from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import { createMockC64Server, type MockC64Server } from "../mocks/mockC64Server";
import { identAnswer } from "../mocks/mockIdentService";

const ask = (port: number, text: string, waitMs = 300): Promise<string | null> =>
  new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const done = (value: string | null) => {
      clearTimeout(timer);
      socket.close(() => resolve(value));
    };
    const timer = setTimeout(() => done(null), waitMs);
    socket.on("message", (message) => done(message.toString("utf8")));
    socket.send(text, port, "127.0.0.1");
  });

describe("the ident service of the mock C64", () => {
  let server: MockC64Server | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it("is off unless asked for, as on a stock C64 Ultimate", async () => {
    server = await createMockC64Server();

    expect(server.ident).toBeNull();
  });

  it("answers a json request with the identity and the token it was sent", async () => {
    server = await createMockC64Server({}, {}, { ident: true, deviceInfo: { unique_id: "ABC123", hostname: "attic" } });

    const answer = JSON.parse((await ask(server.ident!.port, "json0123456789abcdef"))!);

    expect(answer).toMatchObject({
      product: "C64 Ultimate",
      hostname: "attic",
      unique_id: "ABC123",
      your_string: "0123456789abcdef",
    });
    expect(answer).not.toHaveProperty("password_protected");
  });

  it("reports password_protected only when a password is set", async () => {
    server = await createMockC64Server({}, {}, { ident: { passwordProtected: true } });

    const answer = JSON.parse((await ask(server.ident!.port, "jsonabc"))!);

    expect(answer.password_protected).toBe(true);
  });

  it("echoes at most 32 characters of the token, as the firmware cuts the request at 36", () => {
    const answer = JSON.parse(
      identAnswer("json" + "x".repeat(40), {
        product: "p",
        firmware_version: "f",
        fpga_version: "g",
        hostname: "h",
        menu_header: "m",
      })!,
    );

    expect(answer.your_string).toBe("x".repeat(32));
  });

  it("leaves out unique_id when none is configured and ignores requests that are not json", async () => {
    server = await createMockC64Server({}, {}, { ident: true, deviceInfo: { unique_id: null } });

    expect(JSON.parse((await ask(server.ident!.port, "jsont"))!)).not.toHaveProperty("unique_id");
    expect(await ask(server.ident!.port, "hello")).toBeNull();
    expect(server.ident!.requests.map((request) => request.text)).toEqual(["jsont", "hello"]);
  });
});

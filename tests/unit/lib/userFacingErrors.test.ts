/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { describeForUser } from "@/lib/userFacingErrors";

const FORBIDDEN = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/;

const restFailure = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);

describe("describeForUser", () => {
  it.each([
    ["refused", "Your C64 is there, but remote control is off."],
    ["timeout", "Your C64 didn't answer. Check that it is switched on and on the same Wi-Fi."],
    ["dns", "Couldn't find your C64 by that name. Enter the address shown on your C64 instead."],
  ])("words a %s failure from the class c64api attached", (transportClass, expected) => {
    expect(describeForUser(restFailure("Host unreachable", { c64uTransportClass: transportClass }))).toBe(expected);
  });

  it("never lets a raw HTTP 404 through", () => {
    const text = describeForUser(restFailure("HTTP 404", { c64uHttpStatus: 404 }));
    expect(text).toBe("Your C64 does not offer this yet. Updating its firmware adds it.");
  });

  it("words a JSON 404 as something that could not be found", () => {
    const text = describeForUser(
      restFailure("HTTP 404", { c64uHttpStatus: 404, c64uResponseBodyIsJson: true, c64uFirmwareErrors: ["x"] }),
    );
    expect(text).toBe("Your C64 could not find that. It may have been moved or deleted.");
  });

  it.each([401, 403])("asks for the password on %s", (status) => {
    expect(describeForUser(restFailure(`HTTP ${status}`, { c64uHttpStatus: status }))).toBe(
      "Enter the network password set on your C64.",
    );
  });

  it("words a server failure without its status", () => {
    expect(describeForUser(restFailure("HTTP 500: Internal Server Error", { c64uHttpStatus: 500 }))).toBe(
      "Your C64 could not do that right now. Try again.",
    );
  });

  it("parses a status that a specialized call left only in its message", () => {
    expect(describeForUser(new Error("readMemory failed: HTTP 404"))).toBe(
      "Your C64 does not offer this yet. Updating its firmware adds it.",
    );
  });

  it.each(["Host unreachable", "The C64 did not answer within 2.5 s", "Failed to fetch (whatever)"])(
    "maps the flattened transport message %s",
    (message) => {
      const text = describeForUser(new Error(message));
      expect(text).not.toBe(message);
      expect(text).not.toMatch(FORBIDDEN);
    },
  );

  it("passes an app message that is not about the connection through unchanged", () => {
    expect(describeForUser(new Error("The SID file is not valid."))).toBe("The SID file is not valid.");
    expect(describeForUser("Plain text")).toBe("Plain text");
  });

  it("keeps every mapped text free of technical words", () => {
    const inputs = [
      restFailure("Host unreachable", { c64uTransportClass: "no-route" }),
      restFailure("Host unreachable", { c64uTransportClass: "reset" }),
      restFailure("Host unreachable", { c64uTransportClass: "cors" }),
      restFailure("Host unreachable", { c64uTransportClass: "unknown" }),
      restFailure("HTTP 400", { c64uHttpStatus: 400 }),
      restFailure("HTTP 503", { c64uHttpStatus: 503 }),
      new Error("HTTP 418"),
    ];
    for (const input of inputs) {
      const text = describeForUser(input);
      expect(text, String(input)).not.toMatch(FORBIDDEN);
      expect(text).not.toMatch(/\d{3}/);
    }
  });
});

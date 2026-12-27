/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { liveViewRequirements } from "@/lib/connection/liveViewRequirements";

const forbiddenWords = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/;
const phoneWords = ["phone", "phone or tablet"];

describe("liveViewRequirements", () => {
  it("lists the five things Live View needs under stable ids", () => {
    expect(liveViewRequirements("phone").map((item) => item.id)).toEqual([
      "ethernet-cable",
      "same-network",
      "app-open",
      "five-ghz",
      "one-device",
    ]);
  });

  it("says when the C64 needs a cable, when Wi-Fi is enough, and that the phone can stay on Wi-Fi", () => {
    const cable = liveViewRequirements("phone").find((item) => item.id === "ethernet-cable");
    expect(cable?.detail).toMatch(/network cable from your C64/);
    expect(cable?.detail).toMatch(/firmware that can stream over Wi-Fi/);
    expect(cable?.detail).toMatch(/can stay on Wi-Fi/);
  });

  it("rules out mobile data, a guest network, a VPN and client or AP isolation on the router", () => {
    const network = liveViewRequirements("phone").find((item) => item.id === "same-network");
    for (const phrase of ["mobile data", "guest network", "VPN", "client isolation", "AP isolation"]) {
      expect(network?.detail, phrase).toContain(phrase);
    }
  });

  it.each(phoneWords)("words every item for the app's own device name: %s", (phone) => {
    const items = liveViewRequirements(phone);
    const text = items.map((item) => `${item.title} ${item.detail}`).join(" ");
    expect(text).toContain(`Your ${phone}`);
    expect(items.find((item) => item.id === "one-device")?.title).toBe(`One ${phone} at a time`);
    for (const other of phoneWords.filter((word) => word !== phone && word.startsWith(phone))) {
      expect(text).not.toContain(other);
    }
  });

  it.each(phoneWords)("keeps each item short and free of technical words: %s", (phone) => {
    for (const item of liveViewRequirements(phone)) {
      expect(item.title.length, item.id).toBeLessThanOrEqual(40);
      expect(item.detail.length, item.id).toBeLessThanOrEqual(190);
      expect(`${item.title} ${item.detail}`.match(forbiddenWords), item.id).toBeNull();
      expect(item.title, item.id).toMatch(/^[A-Z0-9][^.]*$/);
    }
  });
});

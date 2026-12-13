/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { isConnectionCriticalConfigWrite } from "@/lib/config/connectionCriticalConfig";

describe("isConnectionCriticalConfigWrite", () => {
  it.each([
    ["Network Settings", "Web Remote Control Service", "Disabled", "strong"],
    ["Network Settings", "Web Remote Control Service", "Enabled", "none"],
    ["Network Settings", "Network Password", "secret", "warn"],
    ["Network Settings", "Host Name", "my-c64", "warn"],
    ["Ethernet Settings", "Use DHCP", "Disabled", "warn"],
    ["WiFi settings", "Use DHCP", "Disabled", "warn"],
    ["WiFi Settings", "Use DHCP", "Disabled", "none"],
    ["Network Settings", "FTP File Service", "Disabled", "none"],
    ["Audio Mixer", "Vol UltiSid 1", "0 dB", "none"],
  ])("classifies %s / %s = %s as %s", (category, item, value, expected) => {
    expect(isConnectionCriticalConfigWrite(category, item, value)).toBe(expected);
  });
});

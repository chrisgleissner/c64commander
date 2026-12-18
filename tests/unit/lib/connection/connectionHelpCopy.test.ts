/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { getConnectionHelpCopy } from "@/lib/connection/connectionHelpCopy";
import * as connectionHelpMessages from "@/lib/connection/connectionHelpMessages";
import * as connectionHelpActionMessages from "@/lib/connection/connectionHelpActionMessages";
import { SITUATION_IDS } from "@/lib/connection/connectionHelp";

const variants = ["c64commander", "c64u-remote"] as const;
const platforms = ["android", "ios", "web"] as const;
const families = ["c64u", "u64", "u2", "unknown", undefined] as const;

const connectionHelpCases = SITUATION_IDS.flatMap((id) =>
  variants.flatMap((variant) =>
    platforms.flatMap((platform) =>
      families.map((family) => ({
        id,
        variant,
        platform,
        family,
        copy: getConnectionHelpCopy(id, { variant, platform, family, address: "192.168.1.1" }),
      })),
    ),
  ),
);

const stringsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(stringsIn)
      : [];

const staticTexts = [...stringsIn(connectionHelpMessages), ...stringsIn(connectionHelpActionMessages)];

const connectionHelpTexts = (copy: (typeof connectionHelpCases)[number]["copy"]): string[] => [
  copy.title,
  copy.lead,
  ...copy.steps,
  ...copy.notes,
  ...(copy.primary ? [copy.primary.label] : []),
  ...(copy.secondary ? [copy.secondary.label] : []),
];

const allTextCases = [
  ...connectionHelpCases.flatMap((entry) =>
    connectionHelpTexts(entry.copy).map((text) => ({
      text,
      label: `${entry.id}/${entry.variant}/${entry.platform}/${entry.family}`,
    })),
  ),
  ...staticTexts.map((text, index) => ({ text, label: `static copy ${index}` })),
];

// Fits two lines of the card title at the compact profile.
const MAX_TITLE_LENGTH = 48;
const forbiddenWords = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|404|403|500|WebView)\b/;
const forbiddenWordExceptions = ["FTP File Service", "Telnet Remote Menu Service", "Web Remote Control Service"];
const removeAllowedServiceNames = (text: string) =>
  forbiddenWordExceptions.reduce((result, phrase) => result.replaceAll(phrase, ""), text);

describe("connection help copy", () => {
  it.each(SITUATION_IDS.flatMap((id) => variants.map((variant) => ({ id, variant }))))(
    "has copy for every situation in both variants: $id/$variant",
    ({ id, variant }) => {
      const copies = connectionHelpCases.filter((entry) => entry.id === id && entry.variant === variant);
      expect(copies.length, `${id}/${variant} cases`).toBeGreaterThan(0);
      for (const { copy } of copies) {
        expect(copy.title.trim(), `${id}/${variant} title`).not.toBe("");
        expect(copy.lead.trim(), `${id}/${variant} lead`).not.toBe("");
      }
    },
  );

  it("never uses a forbidden word", () => {
    for (const { text, label } of allTextCases) {
      const checkedText = removeAllowedServiceNames(text);
      expect(checkedText.match(forbiddenWords), `${label}: ${text}`).toBeNull();
      expect(text, `${label}: ${text}`).not.toContain("firmware booting");
    }
  });

  it("the forbidden-word check matches whole words only", () => {
    for (const text of ["iPhone", "Hostess", "terrorize"]) {
      expect(forbiddenWords.test(text), text).toBe(false);
    }
    for (const text of ["an IP address", "HTTP 404"]) {
      expect(forbiddenWords.test(text), text).toBe(true);
    }
  });

  it("keeps cards short", () => {
    for (const { id, variant, platform, family, copy } of connectionHelpCases) {
      const label = `${id}/${variant}/${platform}/${family}`;
      expect(copy.steps.length, `${label} step count`).toBeLessThanOrEqual(3);
      expect(copy.title.length, `${label} title length`).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
      for (const step of copy.steps) {
        for (const line of step.split("\n")) {
          expect(line.replaceAll("**", "").length, `${label} step: ${line}`).toBeLessThanOrEqual(120);
        }
      }
    }
  });

  it("the keypad edition names only the Commodore 64 Ultimate", () => {
    for (const { text, label } of allTextCases.filter((entry) => entry.label.includes("c64u-remote"))) {
      expect(text, `${label}: ${text}`).not.toContain("Ultimate 64");
      expect(text, `${label}: ${text}`).not.toContain("Ultimate-II");
      expect(text, `${label}: ${text}`).not.toContain("U64");
    }
  });

  it("uses American spelling", () => {
    const britishSpelling =
      /\b(colour|behaviour|organise|recognise|centre|licence|analogue|catalogue|grey|whilst|towards|cancelled|travelled)\b/i;
    for (const { text, label } of allTextCases) {
      expect(text.match(britishSpelling), `${label}: ${text}`).toBeNull();
    }
  });

  it("offers at most one primary action", () => {
    for (const { id, variant, platform, family, copy } of connectionHelpCases) {
      const label = `${id}/${variant}/${platform}/${family}`;
      if (copy.primary !== null) {
        expect(typeof copy.primary.label, `${label} primary label`).toBe("string");
        expect(copy.primary.label.trim(), `${label} primary label`).not.toBe("");
      }
      if (copy.secondary) {
        expect(copy.secondary.id, `${label} secondary action`).not.toBe(copy.primary?.id);
      }
    }
  });
});

describe("the setup offer names what it switches on", () => {
  const offer = (servicesOff?: { ftp: boolean; telnet: boolean }) =>
    getConnectionHelpCopy("finish-setup", { variant: "c64commander", platform: "android", servicesOff });

  it("offers file and menu access when both are off, or when it does not know", () => {
    expect(offer({ ftp: true, telnet: true }).primary?.label).toBe("Turn on file and menu access");
    expect(offer().primary?.label).toBe("Turn on file and menu access");
  });

  it("offers only file access when only file access is off", () => {
    const copy = offer({ ftp: true, telnet: false });
    expect(copy.primary?.label).toBe("Turn on file access");
    expect(copy.lead).toContain("file access is switched off");
    expect(copy.lead).not.toContain("menu");
  });

  it("offers only menu access when only menu access is off", () => {
    const copy = offer({ ftp: false, telnet: true });
    expect(copy.primary?.label).toBe("Turn on menu access");
    expect(copy.lead).toContain("menu access is switched off");
    expect(copy.lead).not.toContain("file");
  });
});

describe("the card after a repair the C64 did not accept", () => {
  it.each([
    ["file-access-repair-failed", "FTP File Service", "turn-on-files"],
    ["menu-access-repair-failed", "Telnet Remote Menu Service", "turn-on-menu"],
  ] as const)("%s shows the menu steps for %s and retries the repair", (situation, item, retry) => {
    const copy = getConnectionHelpCopy(situation, { variant: "c64commander", platform: "android", family: "c64u" });
    expect(copy.steps.join(" ")).toContain(`Set ${item} to Enabled`);
    expect(copy.steps).toHaveLength(3);
    expect(copy.primary).toEqual({ id: retry, label: "Try again" });
  });
});

describe("the setup steps opened from the first-launch hint", () => {
  it("shows all three configuration paths before discovery identifies the machine", () => {
    const copy = getConnectionHelpCopy("first-setup", { variant: "c64commander", platform: "android" });
    expect(copy.steps[0]).toMatch(
      /C64 Ultimate: Hold C= and press RESTORE to open the menu\.\nIf you see a list of files or drives instead, press the ← key at the top left once\.\nChoose NETWORK SERVICES & TIMEZONE/,
    );
    expect(copy.steps[0]).not.toMatch(/F1/);
    expect(copy.steps[0].match(/← key/g)).toHaveLength(1);
    expect(copy.steps[0]).toMatch(/Ultimate 64 .*Elite I\/II.*power button.*F2.*Network Settings/);
    expect(copy.steps[0]).toMatch(/Ultimate-II\+.*middle rear button.*F2.*Network Settings/);
  });

  it("uses the cartridge menu for a known cartridge and the C64 Ultimate menu in Remote", () => {
    const context = { platform: "android", family: "u2" } as const;
    const commander = getConnectionHelpCopy("c64-forgot-settings", { ...context, variant: "c64commander" });
    const remote = getConnectionHelpCopy("c64-forgot-settings", { ...context, variant: "c64u-remote" });
    expect(commander.steps[0]).toMatch(/middle rear button.*F2.*Network Settings/);
    expect(remote.steps[0]).toMatch(
      /RESTORE to open the menu\.\n.*← key at the top left once\.\nChoose NETWORK SERVICES & TIMEZONE/,
    );
  });

  it("does not claim the C64 is not answering while the first search still runs, and starts no second search", () => {
    const copy = getConnectionHelpCopy("first-setup", { variant: "c64commander", platform: "android" });
    expect(copy.title).toBe("Set up your C64 for the app");
    expect(copy.title).not.toMatch(/answering/);
    expect(copy.steps).toHaveLength(3);
    expect(copy.primary?.id).toBe("ok");
    expect(copy.secondary?.id).not.toBe("retry");
  });
});

describe("the Live View situations", () => {
  const copyFor = (id: Parameters<typeof getConnectionHelpCopy>[0], variant = "c64commander") =>
    getConnectionHelpCopy(id, { variant, platform: "android", family: "c64u" });

  it("tells a firmware without the stream route to update, in the sentence other surfaces already use", () => {
    const copy = copyFor("live-view-needs-firmware");
    expect(copy.lead).toBe(connectionHelpMessages.NEEDS_NEWER_FIRMWARE_LEAD);
    expect(copy.steps).toEqual([]);
    expect(copy.primary).toBeNull();
  });

  it.each([
    ["c64commander", "phone or tablet"],
    ["c64u-remote", "phone"],
  ])("checks that the wired C64 and its controller share a local network, for %s", (variant, phone) => {
    const copy = copyFor("live-view-stream-stopped", variant);
    expect(copy.title).toBe("Live View stopped");
    expect(copy.steps).toHaveLength(3);
    expect(copy.steps[0]).toMatch(/network cable/);
    expect(copy.steps[1]).toMatch(/same local network/);
    expect(copy.steps[1]).toMatch(/Guest Wi-Fi/);
    expect(copy.steps[2]).toMatch(/screen/);
    expect(copy.steps.join(" ")).toContain(`your ${phone}`);
    expect(copy.primary?.id).toBe("retry");
  });
});

describe("connection help copy for a Wi-Fi without internet", () => {
  const context = { variant: "c64commander", platform: "android" as const };

  it("tells the user to switch mobile data off when the app does not use the Wi-Fi", () => {
    const copy = getConnectionHelpCopy("wifi-not-used", context);

    expect(copy.lead).toContain("Your Wi-Fi has no internet");
    expect(copy.lead).toContain("mobile data");
    expect(copy.steps).toEqual(["Switch mobile data off.", "Choose Try again."]);
    expect(copy.primary?.id).toBe("retry");
  });

  it("offers Enter address, so that a C64 whose name does not resolve can still be reached by its address", () => {
    const copy = getConnectionHelpCopy("wifi-not-used", context);

    expect(copy.secondary?.id).toBe("enter-address");
    expect(copy.notes).toContain("If you know your C64's address, choose Enter address and type it.");
  });

  it("says that a Wi-Fi without internet does not matter when the app is using it and the C64 does not answer", () => {
    const withNote = getConnectionHelpCopy("c64-not-answering", { ...context, phoneNetwork: "wifi-no-internet" });
    const without = getConnectionHelpCopy("c64-not-answering", { ...context, phoneNetwork: "wifi" });

    expect(withNote.notes[0]).toBe("Your Wi-Fi has no internet. That does not matter for your C64.");
    expect(without.notes).toEqual(withNote.notes.slice(1));
  });

  it("names the keypad edition's device as a phone", () => {
    expect(getConnectionHelpCopy("wifi-not-used", { ...context, variant: "c64u-remote" }).lead).toContain(
      "phone's traffic",
    );
  });
});

describe("connection help copy for an Ethernet network without internet", () => {
  const context = { variant: "c64commander", platform: "android" as const };
  const wired = { ...context, phoneNetwork: "ethernet-unused" as const };

  it("says wired network and never Wi-Fi when the app does not use the network", () => {
    const copy = getConnectionHelpCopy("wifi-not-used", wired);

    expect(copy.title).toBe("The app is not using your wired network");
    expect(copy.lead).toContain("Your wired network has no internet");
    expect(copy.notes[0]).toBe("Your C64 needs no internet access, so this wired network is fine for it.");
    expect([copy.title, copy.lead, ...copy.steps, ...copy.notes].join(" ")).not.toContain("Wi-Fi");
  });

  it("says wired network in the note for a C64 that does not answer", () => {
    const copy = getConnectionHelpCopy("c64-not-answering", { ...context, phoneNetwork: "ethernet-no-internet" });

    expect(copy.notes[0]).toBe("Your wired network has no internet. That does not matter for your C64.");
  });

  it("keeps saying Wi-Fi for a Wi-Fi without internet", () => {
    expect(getConnectionHelpCopy("wifi-not-used", { ...context, phoneNetwork: "wifi-unused" }).title).toBe(
      "The app is not using your Wi-Fi",
    );
  });
});

describe("connection help copy for the Wi-Fi settings screen", () => {
  const phoneOffNetwork = (context: Partial<Parameters<typeof getConnectionHelpCopy>[1]>) =>
    getConnectionHelpCopy("phone-off-network", { variant: "c64commander", platform: "android", ...context });

  it("offers the settings button on Android when the settings are available or not yet known", () => {
    for (const wifiSettingsAvailable of [true, undefined]) {
      const copy = phoneOffNetwork({ wifiSettingsAvailable });

      expect(copy.primary?.id, String(wifiSettingsAvailable)).toBe("open-wifi-settings");
      expect(copy.secondary?.id).toBe("retry");
      expect(copy.notes).toEqual([]);
    }
  });

  it("shows one sentence instead of the button when the settings are not available", () => {
    const copy = phoneOffNetwork({ wifiSettingsAvailable: false });

    expect(copy.notes).toEqual(["Open your phone's own settings and choose Wi-Fi."]);
    expect(copy.primary?.id).toBe("retry");
    expect(copy.secondary).toBeUndefined();
  });

  it("names the same sentence in the keypad edition, which is not told apart by edition", () => {
    const copy = phoneOffNetwork({ variant: "c64u-remote", wifiSettingsAvailable: false });

    expect(copy.notes).toEqual(["Open your phone's own settings and choose Wi-Fi."]);
    expect(copy.primary?.id).toBe("retry");
  });

  it("does not say it outside Android, where there was no button either", () => {
    const copy = phoneOffNetwork({ platform: "ios", wifiSettingsAvailable: false });

    expect(copy.notes).toEqual([]);
    expect(copy.primary?.id).toBe("retry");
  });
});

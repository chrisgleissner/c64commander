/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { parse } from "yaml";
import { getConnectionHelpCopy, type ConnectionHelpCopyContext } from "@/lib/connection/connectionHelpCopy";
import { SITUATION_IDS } from "@/lib/connection/connectionHelp";
import * as actionMessages from "@/lib/connection/connectionHelpActionMessages";
import * as helpMessages from "@/lib/connection/connectionHelpMessages";
import { describeHostSaveFailure } from "@/lib/connection/hostSaveMessages";
import { isKeypadEdition } from "@/lib/docs/deviceNames";
import { connectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { homeNetworkHelp, type HomeNetworkAnswer } from "@/lib/welcome/homeNetworkHelp";
import { welcomeCopy } from "@/lib/welcome/welcomeCopy";

type VariantsFile = { variants: Record<string, { display_name: string }> };
const variantsFile = parse(readFileSync(join(process.cwd(), "variants/variants.yaml"), "utf8")) as VariantsFile;
const ids = Object.keys(variantsFile.variants);
const EDITIONS = ids.map((variant) => ({
  variant,
  displayName: variantsFile.variants[variant].display_name,
  otherNames: ids.filter((id) => id !== variant).map((id) => variantsFile.variants[id].display_name),
}));

type Text = { where: string; text: string; label: boolean };

const flatten = (where: string, value: unknown, label: boolean, out: Text[]) => {
  if (typeof value === "string") out.push({ where, text: value, label });
  else if (typeof value === "function")
    flatten(where, (value as (...args: string[]) => unknown)("c64u", "u64"), label, out);
  else if (Array.isArray(value)) value.forEach((entry, index) => flatten(`${where}[${index}]`, entry, label, out));
  else if (value && typeof value === "object") {
    Object.entries(value).forEach(([key, entry]) => {
      const isLabel =
        /^(title|titleOnUpdate|label|use|connecting|leave|searchAgain|enterAddress|addressConnect|retry|cable|wifi|unsure|question|heading|skip|close|back|next|done|liveViewHeading|primary|secondary|confirm|notThisOne|stay|switch|awayTitle|summary|errorTitle)$/.test(
          key,
        );
      flatten(`${where}.${key}`, entry, label || isLabel, out);
    });
  }
};

const collect = (variant: string, displayName: string): Text[] => {
  const out: Text[] = [];
  flatten("welcome", welcomeCopy(variant, displayName), false, out);
  flatten("surface", connectionSurfaceCopy(variant), false, out);
  const families = isKeypadEdition(variant) ? [undefined] : [undefined, "c64u", "u64", "u2"];
  const contexts: ConnectionHelpCopyContext[] = families.flatMap((family) =>
    (["android", "ios", "web"] as const).flatMap((platform) =>
      [undefined, { ftp: true, telnet: false }, { ftp: false, telnet: true }, { ftp: true, telnet: true }].map(
        (servicesOff) => ({ variant, platform, family: family as never, servicesOff, address: "192.0.2.10" }),
      ),
    ),
  );
  contexts.forEach((context, index) =>
    SITUATION_IDS.forEach((id) => {
      const copy = getConnectionHelpCopy(id, context);
      flatten(`help[${id}#${index}].title`, copy.title, true, out);
      flatten(`help[${id}#${index}].lead`, copy.lead, false, out);
      flatten(`help[${id}#${index}].steps`, copy.steps, false, out);
      flatten(`help[${id}#${index}].notes`, copy.notes, false, out);
      [copy.primary, copy.secondary].forEach((entry) => entry && flatten(`help[${id}].action`, entry.label, true, out));
    }),
  );
  (["cable", "wifi", "unsure"] as HomeNetworkAnswer[]).forEach((answer) => {
    const help = homeNetworkHelp(answer, variant);
    flatten(`homeNetwork[${answer}].heading`, help.heading, true, out);
    flatten(`homeNetwork[${answer}].lead`, help.lead, false, out);
    flatten(`homeNetwork[${answer}].steps`, help.steps, false, out);
    flatten(`homeNetwork[${answer}].otherModels`, help.otherModels, false, out);
  });
  (["no-answer", "refused", "busy", "not-a-c64"] as const).forEach((status) =>
    flatten(`hostSave[${status}]`, describeHostSaveFailure({ status, host: "192.0.2.10" }), false, out),
  );
  [helpMessages, actionMessages].forEach((messages) =>
    Object.entries(messages).forEach(([name, value]) => flatten(`messages.${name}`, value, false, out)),
  );
  return out.filter((entry) => entry.text.trim().length > 0);
};

const NARROW_EDITION_FORBIDDEN =
  /Ultimate 64|Ultimate-II|Ultimate-family|\bU64\b|\bU2\b|Elite|tablet|power button|middle rear button|Network Settings/;
const BRITISH =
  /\b(colour|behaviour|organis|recognis|centre|licence|analogue|catalogue|grey|whilst|towards|cancelled|travelled|favour|neighbour|honour|programme|optimis|customis|initialis)/i;
const NETWORK_TERMS = /\b(DHCP|subnet|netmask|gateway|DNS|multicast|SSID|MAC address|IP|host)\b/;
const PRODUCT_WORDS = new Set(
  "C64 C64U Ultimate Commodore Wi-Fi Live View Demo Mode SID Player Radio Remote Control Service Web FTP File Telnet Menu Commander Elite II I RESTORE Flash Yes AP Enable Disable Select Connect Link Up Down Status Open Choose NETWORK SERVICES TIMEZONE WIRED WI-FI SETUP Android iOS".split(
    " ",
  ),
);

const isSentenceCase = (text: string): boolean => {
  const words = text
    .replace(/[.:!?…]$/, "")
    .split(/\s+/)
    .slice(1);
  return words.every((word) => !/^[A-Z][a-z]/.test(word) || PRODUCT_WORDS.has(word.replace(/[^A-Za-z-]/g, "")));
};

describe.each(EDITIONS)("connection texts in the $variant edition", ({ variant, displayName, otherNames }) => {
  const texts = collect(variant, displayName);

  it("collects texts from the intro, the situations, the Wi-Fi steps and the messages", () => {
    expect(texts.length).toBeGreaterThan(200);
    expect(new Set(texts.map((entry) => entry.where.split(/[.[]/)[0]))).toEqual(
      new Set(["welcome", "surface", "help", "homeNetwork", "hostSave", "messages"]),
    );
  });

  it("never names the other edition's app", () => {
    const wrong = texts.filter((entry) => otherNames.some((name) => entry.text.includes(name)));
    expect(wrong).toEqual([]);
  });

  it.runIf(isKeypadEdition(variant))("gives no instruction for hardware the narrower edition cannot control", () => {
    expect(
      texts
        .filter((entry) => NARROW_EDITION_FORBIDDEN.test(entry.text))
        .map((entry) => `${entry.where}: ${entry.text}`),
    ).toEqual([]);
  });

  it("uses American spelling", () => {
    expect(texts.filter((entry) => BRITISH.test(entry.text)).map((entry) => `${entry.where}: ${entry.text}`)).toEqual(
      [],
    );
  });

  it("writes titles, headings and button labels in sentence case", () => {
    const wrong = texts.filter((entry) => entry.label && !isSentenceCase(entry.text));
    expect(wrong.map((entry) => `${entry.where}: ${entry.text}`)).toEqual([]);
  });

  it("explains no network term the user has to look up: DHCP, subnet, gateway, DNS, host, IP", () => {
    const unexplained = texts.filter((entry) => NETWORK_TERMS.test(entry.text));
    expect(unexplained.map((entry) => `${entry.where}: ${entry.text}`)).toEqual([]);
  });
});

const CONNECTION_SURFACE_SOURCES = [
  "src/pages/home/components/ConnectC64Card.tsx",
  "src/components/DeviceDiscoveryInterstitial.tsx",
  "src/components/connection/AutoConnectSingle.tsx",
  "src/components/connection/MachineSwitchOfferDialog.tsx",
  "src/components/devices/AddSavedDeviceDialog.tsx",
  "src/pages/SettingsPage.tsx",
];

const WRONG_INLINE_WORDING = /C64 Ultimate|host or IP|\bIP address\b|\bhostname\b|\bIP\b/;

/** Wording on these surfaces that predates the rule and belongs to settings, not to the connection flow. */
const KNOWN_INLINE_TEXT = new Set([
  "C64U hostname / IP",
  "Name or IP shown on your device.",
  "The phone may block a custom host for security reasons, especially on iOS.",
]);

const inlineTexts = (file: string): string[] => {
  const source = readFileSync(join(process.cwd(), file), "utf8");
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
      const text = node.text.replace(/\s+/g, " ").trim();
      if (/\s/.test(text) && /[A-Za-z]/.test(text) && !ts.isImportDeclaration(node.parent)) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
};

describe("inline text of the connection surfaces", () => {
  it.each(CONNECTION_SURFACE_SOURCES)("%s has no inline text with a product name or network term", (file) => {
    const wrong = inlineTexts(file).filter((text) => WRONG_INLINE_WORDING.test(text) && !KNOWN_INLINE_TEXT.has(text));

    expect(wrong).toEqual([]);
  });

  it("finds the wording the rule is about, so an empty result means the surfaces are clean", () => {
    const sample = inlineTexts("tests/unit/lib/connection/connectionTextEditions.test.ts");

    expect(sample.some((text) => WRONG_INLINE_WORDING.test(text))).toBe(true);
  });
});

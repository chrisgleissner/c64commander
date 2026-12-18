/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readdirSync, readFileSync } from "node:fs";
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

const isGenerated = (path: string) => path.startsWith("src/generated/") || path.includes(".generated.");
const isTest = (name: string) => /\.(test|spec)\.tsx?$/.test(name);

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) && !isGenerated(path) ? [path] : [];
  });

const SURFACE_SOURCES = sourceFiles("src");

const WRONG_INLINE_WORDING = /C64 Ultimate|host or IP|\bIP address\b|\bhostname\b|\bIP\b/;
const WORDING_MAY_BE_PRESENT = /C64\s+Ultimate|host\s+or\s+IP|\bIP\b|\bhostname\b/;

/** Text that matches the pattern and is not about connecting to the C64, each with the reason. */
const NOT_ABOUT_CONNECTING = new Map<string, string>([
  ["Static IP", "A device config item, spelled as the machine reports it."],
]);

/** Files whose wording names the product or a network term on purpose, each with the reason. */
const FILES_NAMING_THE_PRODUCT = new Map<string, string>([
  ["src/lib/connection/connectionSurfaceCopy.ts", "Edition-aware copy; the texts above check each edition's wording."],
  ["src/lib/welcome/welcomeCopy.ts", "Edition-aware copy; the texts above check each edition's wording."],
  ["src/lib/welcome/homeNetworkHelp.ts", "Edition-aware copy; the texts above check each edition's wording."],
  [
    "src/lib/connection/connectionHelpCopy.ts",
    "Names the C64 Ultimate menu in the steps for that model; checked above.",
  ],
  ["src/lib/appMode/copy.ts", "SID Player mode explains which controls it hides; not a connection instruction."],
  [
    "src/lib/docs/guide/sidPlayerChapter.ts",
    "SID Player chapter explains what it hides; not a connection instruction.",
  ],
  [
    "src/lib/search/requirements.ts",
    "Names why a search result is disabled; to move to the shared copy with the search texts.",
  ],
  ["src/lib/playback/playbackEngineRouting.ts", "Explains where a tune plays; not a connection instruction."],
  ["src/hooks/useTelnetActions.ts", "Telnet action hint for the connected device; not a connection instruction."],
  ["src/lib/archive/config.ts", "Validates the host of the online archive server, not of a C64."],
  ["src/lib/c64api/dnsFailure.ts", "Matches the text of a platform DNS error."],
  ["src/lib/c64api/hostConfig.ts", "Log text, not shown to the user."],
  ["src/lib/connection/addDeviceReachability.ts", "Log text, not shown to the user."],
  ["src/lib/streams/vicPalette.ts", "Name of a palette."],
  ["src/lib/telnet/telnetMock.ts", "Text of a simulated device menu."],
]);

const inlineTexts = (file: string, source = readFileSync(join(process.cwd(), file), "utf8")): string[] => {
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const isText =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node);
    if (isText) {
      const text = node.text.replace(/\s+/g, " ").trim();
      if (/\s/.test(text) && /[A-Za-z]/.test(text) && !ts.isImportDeclaration(node.parent)) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
};

describe("inline text of the connection surfaces", () => {
  it("has no inline text with a product name or network term, in any component or in the connection messages", () => {
    const wrong = SURFACE_SOURCES.flatMap((file) => {
      if (FILES_NAMING_THE_PRODUCT.has(file)) return [];
      const source = readFileSync(join(process.cwd(), file), "utf8");
      if (!WORDING_MAY_BE_PRESENT.test(source)) return [];
      return inlineTexts(file, source)
        .filter((text) => WRONG_INLINE_WORDING.test(text) && !NOT_ABOUT_CONNECTING.has(text))
        .map((text) => `${file}: ${text}`);
    });

    expect(wrong).toEqual([]);
  });

  it("scans every component and module, and no generated file", () => {
    expect(SURFACE_SOURCES).toEqual(
      expect.arrayContaining([
        "src/pages/SettingsPage.tsx",
        "src/components/diagnostics/ConnectionActionsRegion.tsx",
        "src/lib/validation/connectionValidation.ts",
        "src/pages/settings/connectionSaveRefusal.ts",
      ]),
    );
    expect(SURFACE_SOURCES.filter(isGenerated)).toEqual([]);
  });

  it("spells the connection and validation sources, comments included, in American English", () => {
    const british = /recognis|organis|colour|behaviour|\bcentre|licence|neighbour|optimis|initialis|customis/i;
    const files = SURFACE_SOURCES.filter((file) =>
      /^src\/(lib\/(connection|validation)|components\/connection|pages\/settings)\//.test(file),
    );

    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((file) => british.test(readFileSync(join(process.cwd(), file), "utf8")))).toEqual([]);
  });

  it("lists only files that exist, so a renamed file cannot stay exempt", () => {
    expect([...FILES_NAMING_THE_PRODUCT.keys()].filter((file) => !SURFACE_SOURCES.includes(file))).toEqual([]);
  });

  it("reads the text parts of a template literal that has substitutions", () => {
    const found = inlineTexts("src/pages/settings/connectionSaveRefusal.ts");

    expect(found.some((text) => text.includes("We couldn’t reach"))).toBe(true);
  });

  it("keeps the cheap pre-filter at least as wide as the wording rule, across line breaks in the source", () => {
    const samples = ["C64 Ultimate", "C64\n   Ultimate", "host or IP", "host\n or IP", "IP address", "hostname"];

    expect(samples.filter((sample) => !WORDING_MAY_BE_PRESENT.test(sample))).toEqual([]);
  });

  it("finds the wording the rule is about, so an empty result means the surfaces are clean", () => {
    const sample = inlineTexts("tests/unit/lib/connection/connectionTextEditions.test.ts");

    expect(sample.some((text) => WRONG_INLINE_WORDING.test(text))).toBe(true);
  });
});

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
import { parse } from "yaml";
import { C64U_OPEN_MENU_LINES } from "@/lib/connection/connectionHelpCopy";
import { SITUATION_IDS } from "@/lib/connection/connectionHelp";
import { isKeypadEdition } from "@/lib/docs/deviceNames";
import { asksWhetherOnHomeNetwork, homeNetworkHelp, type HomeNetworkAnswer } from "@/lib/welcome/homeNetworkHelp";

const ANSWERS: HomeNetworkAnswer[] = ["cable", "wifi", "unsure"];
const variantsFile = parse(readFileSync(join(process.cwd(), "variants/variants.yaml"), "utf8")) as {
  variants: Record<string, unknown>;
};
const variantIds = Object.keys(variantsFile.variants);
const NARROW = variantIds.find((id) => isKeypadEdition(id))!;
const BROAD = variantIds.find((id) => !isKeypadEdition(id))!;

const FORBIDDEN = /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|WebView)\b/;
const textOf = (answer: HomeNetworkAnswer, variantId: string) => {
  const help = homeNetworkHelp(answer, variantId);
  return [help.heading, help.lead, ...help.steps, help.otherModels].filter(Boolean).join("\n");
};

describe("the steps for getting a C64 onto the home network", () => {
  it.each(ANSWERS.flatMap((answer) => [NARROW, BROAD].map((variant) => ({ answer, variant }))))(
    "uses plain words and American spelling: $answer, $variant",
    ({ answer, variant }) => {
      const text = textOf(answer, variant);
      expect(text).not.toMatch(FORBIDDEN);
      expect(text).not.toMatch(/colour|behaviour|centre|whilst|towards/i);
    },
  );

  it.each(ANSWERS)("opens the C64 Ultimate menu with the one set of lines connection help uses: %s", (answer) => {
    const menuStep = homeNetworkHelp(answer, NARROW).steps.find((step) => step.startsWith(C64U_OPEN_MENU_LINES[0]));
    expect(menuStep?.split("\n").slice(0, C64U_OPEN_MENU_LINES.length)).toEqual([...C64U_OPEN_MENU_LINES]);
    expect(menuStep).not.toMatch(/F1/);
  });

  it("sends a cable to WIRED NETWORK SETUP and asks for Link Up and an address other than 0.0.0.0", () => {
    const steps = homeNetworkHelp("cable", NARROW).steps;
    expect(steps[0]).toBe("Plug a network cable into your C64 Ultimate and into your router.");
    expect(steps[1]).toContain("Choose WIRED NETWORK SETUP.");
    expect(steps[2]).toBe("Under Status it should say Link Up and show an address other than 0.0.0.0.");
  });

  it("sends Wi-Fi to WI-FI NETWORK SETUP and warns before the list of networks that opening it disconnects", () => {
    const steps = homeNetworkHelp("wifi", NARROW).steps;
    expect(steps[0]).toContain("Choose WI-FI NETWORK SETUP.");
    const warning = steps.findIndex((step) => step.includes("opening it disconnects your C64"));
    const openList = steps.findIndex((step) => step.includes("choose Select AP from list"));
    expect(warning).toBeGreaterThan(-1);
    expect(openList).toBeGreaterThan(warning);
    expect(steps[warning]).toContain("already on Wi-Fi");
    expect(steps[openList]).toContain("Connect to last AP");
    expect(steps[openList]).toContain("enter its password if asked");
  });

  it("tells somebody whose C64 shows Link Down to choose Enable, in case Wi-Fi is switched off, before Connect to last AP", () => {
    const step = homeNetworkHelp("wifi", NARROW).steps.find((text) => text.includes("Link Down"));
    expect(step).toContain("choose Enable in case Wi-Fi was switched off");
    expect(step!.indexOf("choose Enable")).toBeLessThan(step!.indexOf("Connect to last AP"));
  });

  it("recommends a cable to somebody who is not sure, and offers Wi-Fi only after it", () => {
    const help = homeNetworkHelp("unsure", NARROW);
    expect(help.lead).toBe("A cable is the simplest way to connect, and Live View needs one.");
    expect(help.steps[0]).toContain("Plug a network cable");
    expect(help.steps[1]).toContain("WIRED NETWORK SETUP");
    expect(help.steps.at(-1)).toBe("No cable at hand? Choose With Wi-Fi above instead.");
  });

  it.each(ANSWERS)("names only the C64 Ultimate in the keypad edition: %s", (answer) => {
    const help = homeNetworkHelp(answer, NARROW);
    expect(help.heading).toBeNull();
    expect(help.otherModels).toBeNull();
    expect(textOf(answer, NARROW)).not.toMatch(/Ultimate 64|Ultimate-II|U64|U2/);
  });

  it.each(ANSWERS)("labels the C64 Ultimate steps and adds one neutral sentence for other models: %s", (answer) => {
    const help = homeNetworkHelp(answer, BROAD);
    expect(help.heading).toBe("On a C64 Ultimate");
    expect(help.otherModels).toBe(
      "On an Ultimate 64 or Ultimate-II+(L), plug in a network cable and check the address shown in the Ultimate menu.",
    );
  });
});

describe("when the home network question is asked", () => {
  it.each([
    "c64-remote-control-off",
    "c64-forgot-settings",
    "address-not-a-c64",
    "password-needed",
    "phone-off-network",
  ] as const)("is not asked once the diagnosis is %s", (situation) => {
    expect(asksWhetherOnHomeNetwork(situation)).toBe(false);
  });

  it.each(["c64-not-answering", "c64-off-or-moved", "first-setup", "all-good"] as const)(
    "is asked while the diagnosis is %s",
    (situation) => {
      expect(asksWhetherOnHomeNetwork(situation)).toBe(true);
    },
  );

  it("decides every situation the help can diagnose", () => {
    expect(SITUATION_IDS.filter((id) => !asksWhetherOnHomeNetwork(id)).sort()).toEqual([
      "address-not-a-c64",
      "c64-forgot-settings",
      "c64-remote-control-off",
      "password-needed",
      "phone-off-network",
    ]);
  });
});

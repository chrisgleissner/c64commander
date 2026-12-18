/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { C64U_OPEN_MENU_LINES } from "@/lib/connection/connectionHelpCopy";
import type { SituationId } from "@/lib/connection/connectionHelp";
import { isKeypadEdition } from "@/lib/docs/deviceNames";

/** Situations in which the C64, or something at its address, has answered, or the help already blames the phone. */
const SITUATIONS_THAT_SETTLE_THE_NETWORK: ReadonlySet<SituationId> = new Set([
  "c64-remote-control-off",
  "c64-forgot-settings",
  "address-not-a-c64",
  "password-needed",
  "phone-off-network",
]);

/** Asking whether the C64 is on the home network only helps while nothing has answered and the phone is not the cause. */
export const asksWhetherOnHomeNetwork = (situation: SituationId): boolean =>
  !SITUATIONS_THAT_SETTLE_THE_NETWORK.has(situation);

export type HomeNetworkAnswer = "cable" | "wifi" | "unsure";

export type HomeNetworkHelp = {
  /** Names the model the steps are for, in the edition that serves several models. */
  heading: string | null;
  lead: string | null;
  steps: string[];
  /** One neutral sentence for the models the steps do not cover; absent in the keypad edition. */
  otherModels: string | null;
};

const openMenuAndChoose = (menuName: string): string => [...C64U_OPEN_MENU_LINES, `Choose ${menuName}.`].join("\n");

const CABLE_IN = "Plug a network cable into your C64 Ultimate and into your router.";
const LINK_CHECK = "Under Status it should say Link Up and show an address other than 0.0.0.0.";

const OTHER_MODELS =
  "On an Ultimate 64 or Ultimate-II+(L), plug in a network cable and check the address shown in the Ultimate menu.";

const STEPS: Record<HomeNetworkAnswer, Pick<HomeNetworkHelp, "lead" | "steps">> = {
  cable: {
    lead: null,
    steps: [CABLE_IN, openMenuAndChoose("WIRED NETWORK SETUP"), LINK_CHECK],
  },
  wifi: {
    lead: null,
    steps: [
      openMenuAndChoose("WI-FI NETWORK SETUP"),
      "Look under Status. If it says Link Up and shows an address other than 0.0.0.0, your C64 is already on Wi-Fi. " +
        "Leave the list of networks alone then, because opening it disconnects your C64.",
      "If Status says Link Down, choose Enable in case Wi-Fi was switched off, then choose Connect to last AP. " +
        "If that does not help, choose Select AP from list, wait while it scans, choose your home network " +
        "and enter its password if asked.",
      "Look under Status again. It should say Link Up and show an address other than 0.0.0.0.",
    ],
  },
  unsure: {
    lead: "A cable is the simplest way to connect, and Live View needs one.",
    steps: [
      CABLE_IN,
      openMenuAndChoose("WIRED NETWORK SETUP"),
      LINK_CHECK,
      "No cable at hand? Choose With Wi-Fi above instead.",
    ],
  },
};

export const homeNetworkHelp = (answer: HomeNetworkAnswer, variantId: string): HomeNetworkHelp => {
  const keypad = isKeypadEdition(variantId);
  return {
    heading: keypad ? null : "On a C64 Ultimate",
    ...STEPS[answer],
    otherModels: keypad ? null : OTHER_MODELS,
  };
};

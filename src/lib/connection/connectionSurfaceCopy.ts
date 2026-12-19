/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { SEARCH_NETWORK_COPY } from "@/lib/deviceDiscovery/searchNetworkCopy";
import { variant } from "@/generated/variant";
import { connectionAddressCopy } from "@/lib/connection/connectionAddressCopy";
import { appDeviceName, isKeypadEdition } from "@/lib/docs/deviceNames";

/** The wording of the connection screens that are not part of the welcome or the help sheet, per edition. */
export const connectionSurfaceCopy = (variantId: string) => {
  const phone = appDeviceName(variantId);
  return {
    homeCard: {
      title: "Connect a C64",
      awayTitle: "Your C64 is out of reach",
      summary: "Set up or reconnect to your C64",
      body: `Keep this ${phone} and your C64 on the same network, with its Web Remote Control Service enabled. Everything above works without it.`,
      awayBody:
        "It connects again by itself once this device is back on its network. Everything above works without it.",
      reach: "Connect a C64 to reach its settings.",
      settings: "Connection settings",
    },
    picker: {
      noneDescription: "Enter your C64's address.",
      stoppedTitle: "Search stopped",
      stoppedDescription: "Something stopped the search. Search this network again, or enter your C64's address.",
      incompleteTitle: "Search not finished",
      incompleteDescription:
        "This network has more addresses than could be asked in time. Search again, or enter your C64's address.",
      enterAddress: "Enter address",
      passwordHelp: "This is the Network Password set on your C64.",
    },
    settings: {
      discoveryHelp: `Find nearby C64s. ${SEARCH_NETWORK_COPY.explanation} You can still type an address above.`,
    },
    address: connectionAddressCopy,
    notices: {
      searching: "Searching the local network for C64s.",
      notReachable: "C64 not reachable",
      needsC64: "Needs a C64",
    },
    addDevice: { addressRequired: "Enter an address." },
    autoConnect: {
      connecting: "Connecting to your C64",
      title: "Connected to your C64",
      close: "Close",
      useIt: "Use it",
      notThisOne: "Not this one",
    },
    machineSwitch: {
      title: "Switch to another C64?",
      body: (selected: string, other: string) =>
        `${selected} did not answer, but ${other} did. It is a different C64, so the app asks before it switches.`,
      stay: "Stay",
      switch: "Switch",
      errorTitle: "Unable to switch to the other C64",
      noAnswer: "The C64 did not answer after the switch.",
      fallbackLabel: "The selected C64",
    },
    passwordProtectedProduct: isKeypadEdition(variantId) ? "C64 Ultimate" : "Ultimate",
  };
};

export const thisAppConnectionSurfaceCopy = () => connectionSurfaceCopy(variant.appId);

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { DeviceFamily, PhoneNetwork, SituationId } from "@/lib/connection/connectionHelp";
import { NEEDS_NEWER_FIRMWARE_LEAD, PASSWORD_NEEDED_LEAD } from "@/lib/connection/connectionHelpMessages";
import type { RepairService } from "@/lib/connection/connectionHelpActionMessages";
import { appDeviceName, isKeypadEdition } from "@/lib/docs/deviceNames";

export type ConnectionHelpActionId =
  | "retry"
  | "enter-address"
  | "open-wifi-settings"
  | "enter-password"
  | "set-up"
  | "turn-on-files"
  | "turn-on-menu"
  | "not-now"
  | "ok";

export type ConnectionHelpAction = { id: ConnectionHelpActionId; label: string };

export type ConnectionHelpCopy = {
  title: string;
  lead: string;
  steps: string[];
  /** Lines shown under the steps. */
  notes: string[];
  primary: ConnectionHelpAction | null;
  secondary?: ConnectionHelpAction;
};

export type ConnectionHelpCopyContext = {
  variant: string;
  /** Which of the services the setup offer can switch on are off, when the app has read them. */
  servicesOff?: { ftp: boolean; telnet: boolean };
  family?: DeviceFamily;
  platform: "android" | "ios" | "web";
  address?: string;
  phoneNetwork?: PhoneNetwork;
  /** False where the Wi-Fi settings screen is no use: a device policy forbids changing Wi-Fi, or it did not open. */
  wifiSettingsAvailable?: boolean;
};

const ACTION_LABELS: Record<ConnectionHelpActionId, string> = {
  retry: "Try again",
  "enter-address": "Enter address",
  "open-wifi-settings": "Open Wi-Fi settings",
  "enter-password": "Enter password",
  "set-up": "Turn on file and menu access",
  "turn-on-files": "Turn on file access",
  "turn-on-menu": "Turn on menu access",
  "not-now": "Not now",
  ok: "OK",
};

const action = (id: ConnectionHelpActionId, label = ACTION_LABELS[id]): ConnectionHelpAction => ({ id, label });

export type NetworkServiceItem = "Web Remote Control Service" | "FTP File Service" | "Telnet Remote Menu Service";

type MenuFamily = "c64u" | "u64" | "u2" | "unknown";

/** The keypad edition only ever controls a Commodore 64 Ultimate. */
const menuFamily = (context: ConnectionHelpCopyContext): MenuFamily =>
  isKeypadEdition(context.variant) ? "c64u" : (context.family ?? "unknown");

export const C64U_OPEN_MENU_LINES = [
  "Hold C= and press RESTORE to open the menu.",
  "If you see a list of files or drives instead, press the ← key at the top left once.",
] as const;
const C64U_MENU = [...C64U_OPEN_MENU_LINES, "Choose NETWORK SERVICES & TIMEZONE."].join("\n");
const U64_MENU = "Briefly press the power button, then press F2 and open Network Settings.";
const U2_MENU = "Press the middle rear button, then press F2 and open Network Settings.";
const SAVE_STEP = 'Exit configuration and choose **Yes** when asked "Save changes to Flash?".';

export const setupSteps = (
  context: ConnectionHelpCopyContext,
  item: NetworkServiceItem = "Web Remote Control Service",
): string[] => {
  const family = menuFamily(context);
  const menu = {
    c64u: C64U_MENU,
    u64: U64_MENU,
    u2: U2_MENU,
    unknown: [
      "Open the settings for your model.",
      `C64 Ultimate: ${C64U_MENU}`,
      `Ultimate 64 (including Elite I/II): ${U64_MENU}`,
      `Ultimate-II+(L): ${U2_MENU}`,
    ].join("\n"),
  }[family];
  return [menu, `Set ${item} to Enabled.`, SAVE_STEP];
};

const linkWordFor = (network: PhoneNetwork | undefined) =>
  network === "ethernet-no-internet" || network === "ethernet-unused" ? "wired network" : "Wi-Fi";

const OWN_WIFI_SETTINGS = "Open your phone's own settings and choose Wi-Fi.";

const appName = (variant: string) => (isKeypadEdition(variant) ? "C64U Remote" : "C64 Commander");

export const deviceAddressSteps = (context: ConnectionHelpCopyContext): string[] => {
  const family = menuFamily(context);
  const c64u = "On a C64 Ultimate, check WI-FI NETWORK SETUP or WIRED NETWORK SETUP for its address.";
  const other = "On an Ultimate 64 or Ultimate-II+(L), check the address shown in the Ultimate menu.";
  if (family === "unknown") return [c64u, other];
  return family === "c64u" ? [c64u] : ["Check the address shown in the Ultimate menu."];
};

const setupOffer = (off: ConnectionHelpCopyContext["servicesOff"]) => {
  if (off?.ftp && !off.telnet) {
    return {
      lead: "Your C64 is connected, but file access is switched off. The app can switch it on and keep it on.",
      primary: action("set-up", ACTION_LABELS["turn-on-files"]),
    };
  }
  if (off?.telnet && !off.ftp) {
    return {
      lead: "Your C64 is connected, but menu access is switched off. The app can switch it on and keep it on.",
      primary: action("set-up", ACTION_LABELS["turn-on-menu"]),
    };
  }
  return {
    lead: "Your C64 is connected. The app can switch on file and menu access for you, and keep them on.",
    primary: action("set-up"),
  };
};

export const getConnectionHelpCopy = (id: SituationId, context: ConnectionHelpCopyContext): ConnectionHelpCopy => {
  const phone = appDeviceName(context.variant);
  const link = linkWordFor(context.phoneNetwork);
  const setup = setupSteps(context);
  switch (id) {
    case "phone-off-network":
      return {
        title: `Your ${phone} is not on Wi-Fi`,
        lead: "Your C64 must be reachable on your local network.",
        steps: [
          `Connect your ${phone} to the same local network as your C64. Avoid guest Wi-Fi.`,
          "If a VPN is on, switch it off while you use the app.",
        ],
        ...(context.platform === "android" && context.wifiSettingsAvailable !== false
          ? { notes: [], primary: action("open-wifi-settings"), secondary: action("retry") }
          : {
              notes: context.platform === "android" ? [OWN_WIFI_SETTINGS] : [],
              primary: action("retry"),
            }),
      };
    case "wifi-not-used":
      return {
        title: `The app is not using your ${link}`,
        lead: `Your ${link} has no internet, so Android sends the ${phone}'s traffic over mobile data, which cannot reach your C64.`,
        steps: ["Switch mobile data off.", "Choose Try again."],
        notes: [
          `Your C64 needs no internet access, so this ${link} is fine for it.`,
          "If you know your C64's address, choose Enter address and type it.",
        ],
        primary: action("retry"),
        secondary: action("enter-address"),
      };
    case "c64-forgot-settings":
      return {
        title: "Switch remote control on again",
        lead: "Your C64 answered before, but its remote control is off now. Switch it on and save it, so it stays on:",
        steps: setup,
        notes: [],
        primary: action("retry"),
      };
    case "c64-off-or-moved":
      return {
        title: "Your C64 isn't answering",
        lead:
          context.platform === "android"
            ? "The app is looking for it on your network, in case it has a new address. Meanwhile, check:"
            : "Check these two things:",
        steps: [
          "Make sure your C64 is switched on.",
          `Make sure your ${phone} uses the same local network as your C64.`,
        ],
        notes: [],
        primary: action("retry"),
        secondary: action("enter-address"),
      };
    case "c64-remote-control-off":
      return {
        title: "Your C64 is there, but remote control is off",
        lead: "Switch it on once, and the app does the rest.",
        steps: setup,
        notes: [],
        primary: action("retry"),
      };
    case "first-setup":
      return {
        title: "Set up your C64 for the app",
        lead: "To connect for the first time, make sure remote control is enabled:",
        steps: setup,
        notes: [`Your C64 and your ${phone} need to be on the same local network.`],
        primary: action("ok"),
        secondary: action("enter-address"),
      };
    case "c64-not-answering":
      return {
        title: "Can't reach the C64",
        lead: "Check that remote control is enabled:",
        steps: setup,
        notes: [
          ...(context.phoneNetwork === "wifi-no-internet" || context.phoneNetwork === "ethernet-no-internet"
            ? [`Your ${link} has no internet. That does not matter for your C64.`]
            : []),
          "Still no answer? Make sure your C64 is switched on and has finished starting.",
          `Also check that your C64 and your ${phone} are on the same local network.`,
          ...deviceAddressSteps(context),
          "Then choose Enter address.",
          ...(context.platform === "ios"
            ? [`On iPhone: Settings → Privacy & Security → Local Network → turn on ${appName(context.variant)}.`]
            : []),
        ],
        primary: action("retry"),
        secondary: action("enter-address"),
      };
    case "address-not-a-c64":
      return {
        title: "That address is a different device",
        lead: `Something answered at ${context.address ?? "that address"}, but it is not a C64.`,
        steps: [...deviceAddressSteps(context), "Enter that address here."],
        notes: [],
        primary: action("enter-address"),
      };
    case "password-needed":
      return {
        title: "Your C64 has a password",
        lead: PASSWORD_NEEDED_LEAD,
        steps: [],
        notes: [],
        primary: action("enter-password"),
      };
    case "finish-setup":
      return {
        title: "Finish setting up your C64",
        ...setupOffer(context.servicesOff),
        steps: [],
        notes: [],
        secondary: action("not-now"),
      };
    case "file-access-repair-failed":
    case "menu-access-repair-failed": {
      const service = id === "file-access-repair-failed" ? "ftp" : "telnet";
      return {
        title: service === "ftp" ? "Switch file access on at your C64" : "Switch menu access on at your C64",
        lead: "The app could not confirm access. Check the setting in your C64's menu, then try again:",
        steps: setupSteps(context, REPAIR_ITEMS[service]),
        notes: [],
        primary: action(service === "ftp" ? "turn-on-files" : "turn-on-menu", ACTION_LABELS.retry),
        secondary: action("not-now"),
      };
    }
    case "file-access-off":
      return {
        title: "File access is switched off",
        lead: "Your C64 is connected, but file access is switched off. The app can switch it on for you.",
        steps: [],
        notes: [],
        primary: action("turn-on-files"),
        secondary: action("not-now"),
      };
    case "menu-access-off":
      return {
        title: "Menu access is switched off",
        lead: "This needs menu access on your C64, and it is switched off. The app can switch it on for you.",
        steps: [],
        notes: [],
        primary: action("turn-on-menu"),
        secondary: action("not-now"),
      };
    case "live-view-needs-cable":
      return {
        title: "Live View needs a network cable",
        lead: "Your C64 has no network cable, and it cannot send picture and sound over Wi-Fi right now.",
        steps: [
          `Plug a network cable from your C64 into your router. Your ${phone} can stay on Wi-Fi.`,
          "Or connect your C64 to Wi-Fi and update it to firmware that can stream over Wi-Fi.",
        ],
        notes: [],
        primary: action("retry"),
      };
    case "live-view-phone-unreachable":
      return {
        title: `Live View could not reach your ${phone}`,
        lead: "Keep the app open and the screen on, then try again.",
        steps: [],
        notes: [],
        primary: action("retry"),
      };
    case "live-view-needs-firmware":
      return {
        title: "Live View needs newer firmware",
        lead: NEEDS_NEWER_FIRMWARE_LEAD,
        steps: [],
        notes: [],
        primary: null,
      };
    case "live-view-stream-stopped":
      return {
        title: "Live View stopped",
        lead: "Picture or sound stopped arriving from your C64. The likely causes, most likely first:",
        steps: [
          "Check that your C64 is still connected, by its network cable or to your Wi-Fi.",
          `Check that your ${phone} is on the same local network as your C64. Guest Wi-Fi can block access.`,
          `Keep the app open and your ${phone}'s screen on. Live View stops when the screen goes off.`,
        ],
        notes: [],
        primary: action("retry"),
      };
    case "all-good":
      return {
        title: "Everything is working",
        lead: "Your C64 is connected and answering.",
        steps: [],
        notes: [],
        primary: null,
      };
  }
};

const REPAIR_ITEMS: Record<RepairService, NetworkServiceItem> = {
  ftp: "FTP File Service",
  telnet: "Telnet Remote Menu Service",
};

/** Device item names are allowed here: the user has to find them in the C64's own menu. */
/** The services a config read found off, as the setup offer needs them. */
export const servicesOffFrom = (services: { ftp?: boolean; telnet?: boolean } | undefined) =>
  services ? { ftp: services.ftp === false, telnet: services.telnet === false } : undefined;

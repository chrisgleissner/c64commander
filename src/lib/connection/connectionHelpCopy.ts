/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { DeviceFamily, SituationId } from "@/lib/connection/connectionHelp";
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

const menuSteps = (family: MenuFamily, item: NetworkServiceItem): string[] => {
  switch (family) {
    case "u64":
      return [
        "Press the button on your Ultimate 64 briefly, then press F2.",
        `Choose Network Settings and set ${item} to Enabled.`,
      ];
    case "u2":
      return [
        "Press the right-most button on the back of the cartridge, then press F2.",
        `Choose Network Settings and set ${item} to Enabled.`,
      ];
    default:
      return [
        "On your C64, hold C= and press RESTORE.",
        `Choose NETWORK SERVICES & TIMEZONE and set ${item} to Enabled.`,
      ];
  }
};

const SAVE_STEP = 'Leave the menu and choose Yes when asked "Save changes to Flash?".';
const SAVE_STEP_EMPHASIZED = 'Leave the menu and choose **Yes** when asked "Save changes to Flash?".';
const OTHER_FAMILY_NOTE = "Using an Ultimate 64 or Ultimate-II+? Open its menu, press F2 and choose Network Settings.";

const familyNotes = (family: MenuFamily) => (family === "unknown" ? [OTHER_FAMILY_NOTE] : []);

export const setupSteps = (
  context: ConnectionHelpCopyContext,
  item: NetworkServiceItem = "Web Remote Control Service",
) => ({
  steps: [...menuSteps(menuFamily(context), item), SAVE_STEP],
  notes: familyNotes(menuFamily(context)),
});

const appName = (variant: string) => (isKeypadEdition(variant) ? "C64U Remote" : "C64 Commander");

const addressStep = (family: MenuFamily) =>
  family === "u64" || family === "u2"
    ? "On your C64, open Network Settings to see its address."
    : "On your C64, open WI-FI NETWORK SETUP or WIRED NETWORK SETUP to see its address.";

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
  const family = menuFamily(context);
  const setup = setupSteps(context);
  switch (id) {
    case "phone-off-network":
      return {
        title: `Your ${phone} is not on Wi-Fi`,
        lead: "Your C64 can only be reached over your home Wi-Fi.",
        steps: [
          `Connect your ${phone} to the same Wi-Fi as your C64, not a guest network.`,
          "If a VPN is on, switch it off while you use the app.",
        ],
        notes: [],
        ...(context.platform === "android"
          ? { primary: action("open-wifi-settings"), secondary: action("retry") }
          : { primary: action("retry") }),
      };
    case "c64-forgot-settings":
      return {
        title: "Switch remote control on again",
        lead: "Your C64 answered before, but its remote control is off now. Switch it on and save it, so it stays on:",
        steps: [...menuSteps(family, "Web Remote Control Service"), SAVE_STEP_EMPHASIZED],
        notes: familyNotes(family),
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
          `Make sure your ${phone} uses the same Wi-Fi as your C64, not a guest network.`,
        ],
        notes: [],
        primary: action("retry"),
        secondary: action("enter-address"),
      };
    case "c64-remote-control-off":
      return {
        title: "Your C64 is there, but remote control is off",
        lead: "Switch it on once, and the app does the rest.",
        ...setup,
        primary: action("retry"),
      };
    case "first-setup":
      return {
        title: "Set up your C64 for the app",
        lead: "A new C64 keeps its remote control switched off. Switch it on once, and the app finds it by itself:",
        steps: setup.steps,
        notes: [...setup.notes, `Your C64 and your ${phone} need to use the same Wi-Fi, not a guest network.`],
        primary: action("ok"),
        secondary: action("enter-address"),
      };
    case "c64-not-answering":
      return {
        title: "Your C64 isn't answering yet",
        lead: "A new C64 keeps its remote control switched off. Switch it on once:",
        steps: setup.steps,
        notes: [
          ...setup.notes,
          "Still no answer? Make sure your C64 is switched on and has finished starting.",
          `Also check that your C64 and your ${phone} use the same Wi-Fi, not a guest network.`,
          `${addressStep(family)} Then choose Enter address.`,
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
        steps: [addressStep(family), "Enter that address here."],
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
        lead: "Your C64 did not accept the change from the app. You can switch it on in your C64's menu:",
        ...setupSteps(context, REPAIR_ITEMS[service]),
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
        lead: "Your C64 sends picture and sound only through its network cable, not over Wi-Fi.",
        steps: ["Plug a network cable from your C64 into your router.", `Your ${phone} can stay on Wi-Fi.`],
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
          "Check that the network cable is plugged into your C64 and your router.",
          `Check that your ${phone} is on the same Wi-Fi as your C64. A new network or client isolation blocks it.`,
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

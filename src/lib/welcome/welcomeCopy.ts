/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { appDeviceName, isKeypadEdition } from "@/lib/docs/deviceNames";

/** Every word the welcome shows, in one place so the copy rules can be tested against it. */
export const welcomeCopy = (variantId: string, displayName: string) => {
  const phone = appDeviceName(variantId);
  const keypad = isKeypadEdition(variantId);
  return {
    intro: {
      title: `Welcome to ${displayName}`,
      body: `Control your C64 from this ${phone}, or play C64 music right here.`,
    },
    choose: {
      title: "How do you want to start?",
      searching: "Looking for a C64…",
      found: { title: "Found your C64", use: "Use it", connecting: "Connecting", password: "Your C64's password" },
      c64: keypad
        ? { title: "I have a C64 Ultimate", line: "Connect it over your Wi-Fi" }
        : { title: "I have an Ultimate device", line: "C64 Ultimate, Ultimate 64 or Ultimate-II+ cartridge" },
      sidPlayer: { title: `Play C64 music on this ${phone}`, line: "No C64 needed" },
      demo: { title: "Look around with a simulated C64", line: "Demo Mode, nothing to set up" },
    },
    connect: {
      title: "Connect your C64",
      watching: "Checking every few seconds. We’ll continue when your C64 answers.",
      checking: "Checking…",
      stillNoAnswer: "Still no answer. Checked just now.",
      enterAddress: "Enter address",
      addressLabel: "Your C64's name or address",
      addressConnect: "Connect",
      addressInvalid: "That name or address does not look right.",
      retry: "Try again",
    },
    connected: {
      title: (name: string) => `Connected to ${name}`,
      body: `Your C64 answers, and you can control it from this ${phone}.`,
      liveViewHeading: "For Live View",
    },
    sidPlayer: {
      title: `Play music on this ${phone}`,
      body: "Open Play to find the free music collection and SID Radio. You can also add your own SID files there.",
    },
    demo: {
      title: "This is a simulated C64",
      body: "Nothing you do here reaches a real machine. To connect a real C64 later, open Settings and choose Connection.",
    },
    footer: { skip: "Skip", back: "Back", next: "Next" },
  };
};

export type WelcomeCopy = ReturnType<typeof welcomeCopy>;

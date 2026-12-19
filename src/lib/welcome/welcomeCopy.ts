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
        ? { title: "Connect a C64", line: "C64 Ultimate" }
        : { title: "Connect a C64", line: "C64 Ultimate, Ultimate 64 or Ultimate-II+" },
      sidPlayer: { title: "Play C64 music", line: `On this ${phone} · no C64 needed` },
      demo: { title: "Try Demo Mode", line: "Explore a simulated C64" },
    },
    connect: {
      title: "Connect your C64",
      titleOnUpdate: "Let's connect your C64",
      watching: "Checking every few seconds. We’ll continue when your C64 answers.",
      checking: "Checking…",
      stillNoAnswer: "Still no answer. Checked just now.",
      enterAddress: "Enter address",
      addressLabel: "Your C64's name or address",
      addressConnect: "Connect",
      addressInvalid: "That name or address does not look right.",
      retry: "Try again",
      network: {
        question: "Is your C64 connected to your home network?",
        cable: "With a cable",
        wifi: "With Wi-Fi",
        unsure: "I'm not sure",
      },
    },
    sidPlayerOn: {
      title: "SID Player is on",
      body: "Connecting a C64 turns SID Player off and opens the full app. Close keeps SID Player as it is.",
      leave: "Leave SID Player",
    },
    another: {
      title: "Connect another C64",
      searching: "Looking for another C64…",
      none: "No other C64 found yet. Check that it is on and on your home network.",
      incomplete:
        "The search ended before it had asked every address. Search this network again, or enter the address.",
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
    footer: { skip: "Skip", close: "Close", back: "Back", next: "Next", done: "Done" },
  };
};

export type WelcomeCopy = ReturnType<typeof welcomeCopy>;

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type LiveViewRequirement = { id: string; title: string; detail: string };

/** What Live View and Game Mode need, in plain words; `phoneWord` is the app's own device name. */
export const liveViewRequirements = (phoneWord: string): LiveViewRequirement[] => [
  {
    id: "ethernet-cable",
    title: "Cable, or firmware with Wi-Fi streams",
    detail: `Plug a network cable from your C64 into your router. Without a cable, your C64 must be on Wi-Fi and run firmware that can stream over Wi-Fi. Your ${phoneWord} can stay on Wi-Fi.`,
  },
  {
    id: "same-network",
    title: "Same Wi-Fi network",
    detail: `Your ${phoneWord} must be on the same network as your C64: not mobile data, a guest network or a VPN. Switch off "client isolation" or "AP isolation" on the router.`,
  },
  {
    id: "app-open",
    title: "App open, screen on",
    detail: "Keep the app open and the screen on while you watch. Live View stops when the app goes to the background.",
  },
  {
    id: "five-ghz",
    title: "5 GHz Wi-Fi works best",
    detail: `If your router offers a 5 GHz network, connect your ${phoneWord} to it.`,
  },
  {
    id: "one-device",
    title: `One ${phoneWord} at a time`,
    detail: `Only one ${phoneWord} can watch your C64 at once. Stop Live View on the other one first.`,
  },
];

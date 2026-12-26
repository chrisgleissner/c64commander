/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** The network link of the C64 that a stream leaves through. */
export type StreamLink = "ethernet" | "wifi";

/** What the user chose. `auto` takes Ethernet when the C64 has it, and Wi-Fi otherwise. */
export type StreamLinkMode = "auto" | StreamLink;

export const STREAM_LINK_LABELS: Record<StreamLink, string> = { ethernet: "Ethernet", wifi: "Wi-Fi" };

/** Names the link in use, or both when picture and sound come different ways. Null while nothing is received. */
export const describeLinksInUse = (video: StreamLink | null, audio: StreamLink | null): string | null => {
  if (video && audio && video !== audio) {
    return `Picture: ${STREAM_LINK_LABELS[video]}, sound: ${STREAM_LINK_LABELS[audio]}`;
  }
  const link = video ?? audio;
  return link && STREAM_LINK_LABELS[link];
};

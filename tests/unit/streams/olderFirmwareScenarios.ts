/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * What a user does with Live View on a C64 whose firmware has Ethernet streams only. Each scenario runs in simulated
 * time, and the requests that the C64s got are compared with `tests/fixtures/streams/ethernetOnlyRequests.json`, which
 * was recorded from the app at commit 848b2b31f, before it had Wi-Fi streams.
 */

import { stopLeftoverDeviceStreams } from "@/lib/streams/leftoverDeviceStreams";
import type { createLiveView } from "./liveViewDriver";
import { network, type SimulatedC64 } from "./simulatedC64";

interface Stage {
  view: ReturnType<typeof createLiveView>;
  c64: SimulatedC64;
  other: SimulatedC64;
  /** A picture of the screen, or what makes the same requests where the app has no screenshots. */
  photo: () => Promise<unknown>;
}

const MINUTES = 60_000;
/** Longer than it takes until a silent stream counts as lost and is started again. */
const LOST_MS = 11_000;

export const scenarios: Record<string, (stage: Stage) => Promise<void>> = {
  "starts and stops picture and sound": async ({ view: { session, run } }) => {
    void session.startVideo();
    void session.startAudio();
    await run(500);
    void session.stopVideo();
    void session.stopAudio();
    await run(MINUTES);
  },
  "has no Ethernet, and gets a cable later": async ({ view: { session, run }, c64 }) => {
    c64.ethernet = "down";
    void session.startVideo();
    await run(2_000);
    void session.startAudio();
    await run(2_000);
    c64.ethernet = "up";
    void session.startVideo();
    await run(500);
    void session.stopAll();
    await run(500);
  },
  "cannot find the app": async ({ view: { session, run }, c64 }) => {
    c64.ethernet = "unresolved";
    void session.startVideo();
    await run(5_000);
    void session.stopVideo();
    await run(500);
  },
  "does not answer a start": async ({ view: { session, run }, c64 }) => {
    void session.startVideo();
    await run(500);
    void session.stopVideo();
    await run(500);
    c64.answers = false;
    void session.startVideo();
    await run(500);
    c64.answers = true;
    void session.startVideo();
    await run(500);
    void session.stopVideo();
    await run(MINUTES);
  },
  "loses a stop": async ({ view: { session, run }, c64 }) => {
    void session.startVideo();
    await run(500);
    c64.lostStops = 1;
    void session.stopVideo();
    await run(2 * MINUTES);
    void session.startVideo();
    await run(500);
    void session.stopVideo();
    await run(500);
  },
  "loses a stop, and the app is started again": async ({ view: { session, run }, c64 }) => {
    void session.startAudio();
    await run(500);
    c64.lostStops = 2;
    void session.stopAudio();
    await run(2 * MINUTES);
    void stopLeftoverDeviceStreams();
    await run(2 * MINUTES);
  },
  "falls silent once": async ({ view: { session, run }, c64 }) => {
    void session.startVideo();
    void session.startAudio();
    await run(1_000);
    c64.ethernet = "silent";
    await run(8_200);
    c64.ethernet = "up";
    await run(LOST_MS);
    void session.stopAll();
    await run(500);
  },
  "falls silent for good": async ({ view: { session, run }, c64 }) => {
    void session.startVideo();
    await run(1_000);
    c64.ethernet = "silent";
    await run(5 * LOST_MS);
    void session.stopVideo();
    await run(500);
  },
  "sends nothing from the start": async ({ view: { session, run }, c64 }) => {
    c64.ethernet = "silent";
    void session.startVideo();
    void session.startAudio();
    await run(5 * LOST_MS);
    void session.startVideo();
    await run(5 * LOST_MS);
    void session.stopAll();
    await run(500);
  },
  "is left for another C64": async ({ view: { session, run }, c64, other }) => {
    void session.startVideo();
    void session.startAudio();
    await run(500);
    c64.answerMs = 200;
    void session.stopAll();
    network.selected = other.host;
    await run(500);
    void session.startVideo();
    await run(500);
    void session.stopVideo();
    await run(MINUTES);
  },
  "makes a picture for the user": async ({ view: { run }, photo }) => {
    void photo();
    await run(1_000);
  },
};

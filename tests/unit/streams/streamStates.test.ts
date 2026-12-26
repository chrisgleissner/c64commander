/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Every state of a stream meets every event. The tables say what runs on the C64 afterwards and for whom, and what the
 * Live View card shows. In all of them the stream of another client goes on, unless the user took it over.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/c64api", async () => (await import("./simulatedC64")).simulatedApi);
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/connection/connectionManager", () => ({
  getConnectionSnapshot: () => ({ state: "REAL_CONNECTED", lastTransitionAtMs: 0 }),
}));
vi.mock("@/lib/streams/wifiStreamDestination", async () => {
  const { APP } = await import("./simulatedC64");
  return { wifiStreamDestination: async (destination: string) => `${APP}:${Number(destination.split(":")[1]) + 10}` };
});
vi.mock("@/lib/screenshot/framePng", async (original) => ({
  ...(await original<typeof import("@/lib/screenshot/framePng")>()),
  frameToPngBlob: async () => new Blob(["png"]),
}));

import { saveStreamLinkMode, type StreamLinkMode } from "@/lib/config/streamLinkSettings";
import { takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import { AvMirrorBackgroundPolicy } from "@/lib/streams/avMirrorBackgroundPolicy";
import { createLiveView, loadOnDemandModules } from "./liveViewDriver";
import { OTHER_CLIENT, TONE_LEVEL, network, type Link, type SimulatedC64, type Stream } from "./simulatedC64";

let c64: SimulatedC64;
let next: SimulatedC64;
beforeAll(loadOnDemandModules);
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  [c64, next] = network.reset("192.0.2.64", "192.0.2.65");
  for (const device of [c64, next]) {
    device.lateMs = 300;
    device.makesScreenshots = false;
  }
});
afterEach(() => vi.useRealTimers());

const open = (stream: Stream) => {
  const view = createLiveView();
  const policy = new AvMirrorBackgroundPolicy(view.session);
  const start = () => void (stream === "video" ? view.session.startVideo() : view.session.startAudio());
  const stop = () => void (stream === "video" ? view.session.stopVideo() : view.session.stopAudio());
  const photo = () => void takeC64Screenshot(view.session).catch(() => undefined);
  return { ...view, stream, policy, start, stop, photo };
};
type Card = ReturnType<typeof open>;

const others = (stream: Stream, ...links: Link[]) => {
  for (const link of links) c64.give(stream, link, `${OTHER_CLIENT}:11000`);
};

const states: Record<string, (card: Card) => Promise<void>> = {
  off: async () => undefined,
  starting: async ({ start, run }) => {
    c64.answerMs = 150;
    start();
    await run(100);
  },
  "on Ethernet": async ({ start, run }) => {
    start();
    await run(500);
  },
  "on Wi-Fi": async ({ start, run }) => {
    c64.ethernet = "down";
    start();
    await run(500);
  },
  lost: async ({ start, run }) => {
    c64.ethernet = "down";
    start();
    await run(500);
    c64.wifiSilent = true;
    await run(8_500);
    c64.wifiSilent = false;
  },
  refused: async ({ start, run }) => {
    c64.ethernet = "down";
    c64.wifi = "down";
    start();
    await run(500);
    c64.wifi = "up";
  },
  "in use": async ({ start, stream, run }) => {
    others(stream, "ethernet", "wifi");
    start();
    await run(500);
  },
  borrowed: async ({ photo, run }) => {
    c64.ethernet = "silent";
    photo();
    await run(500);
    c64.ethernet = "up";
  },
};

const events: Record<string, (card: Card) => unknown> = {
  start: ({ start }) => start(),
  stop: ({ stop }) => stop(),
  "take over": ({ session, stream }) => void session.takeOver(stream),
  "no answer, start": async ({ start, run }) => {
    c64.answers = false;
    start();
    await run(1_000);
    c64.answers = true;
  },
  "late answers, start": ({ start }) => {
    c64.answerMs = 400;
    start();
  },
  "packets of both links": async ({ deliver, stream, run }) => {
    for (const link of ["ethernet", "wifi"] as const) {
      const sender = new (c64.constructor as new (host: string) => SimulatedC64)(c64.host);
      sender.give(stream, link, "192.0.2.20:11000");
      for (let tick = 0; tick < 40; tick++) {
        for (const datagram of sender.tick(stream)) deliver(stream, datagram);
        await run(8);
      }
    }
  },
  "other C64": ({ session }) => {
    void session.stopAll();
    network.selected = next.host;
  },
  hidden: ({ policy }) => void policy.handleHidden(),
  "hidden, shown": async ({ policy, run }) => {
    void policy.handleHidden();
    await run(300);
    void policy.handleVisible();
  },
  photo: ({ photo }) => photo(),
};

/** What the C64s send and what the card says, for example "app/wifi, live on Wi-Fi". */
const describeOutcome = ({ session, stream }: Card): string => {
  const runs = [c64, next].flatMap((device, at) =>
    Object.entries(device.receivers()).map(([key, ip]) => {
      const who = ip.startsWith(OTHER_CLIENT) ? "other" : "app";
      return `${at === 1 ? "next " : ""}${who}/${key.split("/")[1]}`;
    }),
  );
  const snapshot = session.getSnapshot();
  const { link, heldBy } = snapshot.links[stream];
  const state = snapshot[stream].state;
  // The card has "Take over" only beside the message of a refused start.
  const asks = state === "error" && heldBy ? `, asks about ${heldBy}` : "";
  const card = `${state}${link ? ` on ${link}` : ""}${asks}`;
  return `${runs.join(" ") || "nothing"} | ${card}`;
};

const SETTLE_MS = 5_000;

const outcome = async (stream: Stream, state: string, event: string) => {
  const card = open(stream);
  await states[state](card);
  await events[event](card);
  let peak = 0;
  let broken = 0;
  for (let at = 0; at < SETTLE_MS; at += 500) {
    await card.run(500);
    peak = Math.max(peak, card.heard.peak);
    broken += card.seen.broken;
  }
  expect(peak).toBeLessThanOrEqual(TONE_LEVEL);
  expect(broken).toBe(0);
  return describeOutcome(card);
};

const NOTHING = "nothing | off";
const FAILED = "nothing | error";
const ETHERNET = "app/ethernet | live on ethernet";
const WIFI = "app/wifi | live on wifi";
const ASKS = `other/ethernet other/wifi | error, asks about ${OTHER_CLIENT}`;
const OTHERS_ONLY = "other/ethernet other/wifi | off";

/** The outcome of the events in the order of {@link events}. */
const table: Record<string, string[]> = {
  off: [ETHERNET, NOTHING, ETHERNET, FAILED, ETHERNET, NOTHING, NOTHING, NOTHING, NOTHING, NOTHING],
  starting: [ETHERNET, NOTHING, ETHERNET, FAILED, ETHERNET, ETHERNET, NOTHING, NOTHING, ETHERNET, ETHERNET],
  "on Ethernet": [ETHERNET, NOTHING, ETHERNET, ETHERNET, ETHERNET, ETHERNET, NOTHING, NOTHING, ETHERNET, ETHERNET],
  "on Wi-Fi": [WIFI, NOTHING, WIFI, WIFI, WIFI, WIFI, NOTHING, NOTHING, WIFI, WIFI],
  lost: [WIFI, NOTHING, WIFI, FAILED, WIFI, WIFI, NOTHING, NOTHING, WIFI, WIFI],
  // A screenshot starts the picture again, and Watch was still on.
  refused: [WIFI, NOTHING, WIFI, FAILED, WIFI, FAILED, NOTHING, FAILED, FAILED, WIFI],
  "in use": [
    ASKS,
    OTHERS_ONLY,
    "other/wifi app/ethernet | live on ethernet",
    "other/ethernet other/wifi | error",
    ASKS,
    ASKS,
    OTHERS_ONLY,
    ASKS,
    ASKS,
    ASKS,
  ],
  borrowed: [ETHERNET, NOTHING, ETHERNET, ETHERNET, ETHERNET, NOTHING, NOTHING, NOTHING, NOTHING, NOTHING],
};
/** A screenshot is about the picture, so the sound knows nothing of it. */
const soundTable: Record<string, string[]> = {
  ...table,
  refused: [...table.refused.slice(0, -1), FAILED],
  borrowed: table.off,
};

const cells = Object.entries({ video: table, audio: soundTable }).flatMap(([stream, rows]) =>
  Object.keys(states).flatMap((state) =>
    Object.keys(events).map((event, index) => [stream as Stream, state, event, rows[state][index]] as const),
  ),
);
it.each(cells)("%s that is %s, then %s: %s", async (stream, state, event, expected) => {
  expect(await outcome(stream, state, event)).toBe(expected);
});

describe("with another client", () => {
  const BOTH = `other/ethernet other/wifi | error, asks about ${OTHER_CLIENT}`;
  /** Who has the stream, the setting, and what a start and then "Take over" lead to. */
  const rows: [Link[], StreamLinkMode, string, string][] = [
    [["ethernet"], "auto", "other/ethernet app/wifi | live on wifi", "other/ethernet app/wifi | live on wifi"],
    [["ethernet"], "ethernet", `other/ethernet | error, asks about ${OTHER_CLIENT}`, ETHERNET],
    [["ethernet"], "wifi", "other/ethernet app/wifi | live on wifi", "other/ethernet app/wifi | live on wifi"],
    [["wifi"], "auto", "other/wifi app/ethernet | live on ethernet", "other/wifi app/ethernet | live on ethernet"],
    [["wifi"], "ethernet", "other/wifi app/ethernet | live on ethernet", "other/wifi app/ethernet | live on ethernet"],
    [["wifi"], "wifi", `other/wifi | error, asks about ${OTHER_CLIENT}`, WIFI],
    [["ethernet", "wifi"], "auto", BOTH, "other/wifi app/ethernet | live on ethernet"],
    [["ethernet", "wifi"], "ethernet", BOTH, "other/wifi app/ethernet | live on ethernet"],
    [["ethernet", "wifi"], "wifi", BOTH, "other/ethernet app/wifi | live on wifi"],
  ];

  describe.each(["video", "audio"] as const)("%s", (stream) => {
    it.each(rows)("on %s, setting %s", async (links, mode, started, taken) => {
      saveStreamLinkMode(mode);
      others(stream, ...links);
      const before = c64.receivers();
      const card = open(stream);
      card.start();
      await card.run(1_000);
      expect(describeOutcome(card)).toBe(started);
      if (started.includes("asks")) {
        expect(card.session.getSnapshot()[stream].error).toContain(OTHER_CLIENT);
        if (mode !== "auto") {
          const otherIsFree = links.length === 1;
          expect(/is free/.test(card.session.getSnapshot()[stream].error!)).toBe(otherIsFree);
        }
        // Neither a stop nor a restart of this app may touch it.
        card.stop();
        await card.run(60_000);
        expect(c64.receivers()).toEqual(before);
        card.start();
        await card.run(1_000);
        void card.session.takeOver(stream);
        await card.run(1_000);
      }
      expect(describeOutcome(card)).toBe(taken);
      card.stop();
      await card.run(1_000);
      for (const link of links) {
        if (taken.includes(`other/${link}`)) expect(c64.receivers()[`${stream}/${link}`]).toContain(OTHER_CLIENT);
      }
    });
  });

  it.each(rows)("a screenshot from the stream never takes it (on %s, setting %s)", async (links, mode) => {
    saveStreamLinkMode(mode);
    others("video", ...links);
    const before = c64.receivers();
    const card = open("video");
    card.photo();
    await card.run(3_000);
    expect(c64.receivers()).toEqual(before);
    expect(describeOutcome(card)).toMatch(/\| off$/);
  });

  it.each(["ethernet", "wifi"] as const)(
    "on %s, a screenshot of the C64 itself sends no other request",
    async (link) => {
      c64.makesScreenshots = true;
      others("video", link);
      const card = open("video");
      card.photo();
      await card.run(500);
      expect(c64.requests).toEqual(["screenshot"]);
    },
  );

  it("goes over Wi-Fi beside the debug stream, which a picture over Ethernet would end", async () => {
    c64.give("debug", "ethernet", `${OTHER_CLIENT}:11002`);
    const card = open("video");
    card.start();
    await card.run(1_000);
    expect(c64.receivers()).toMatchObject({ "debug/ethernet": `${OTHER_CLIENT}:11002` });
    expect(card.session.getSnapshot().links.video.link).toBe("wifi");
    card.stop();
    saveStreamLinkMode("ethernet");
    await card.run(500);
    card.start();
    await card.run(500);
    expect(card.session.getSnapshot().video.error).toContain("debug");
    expect(c64.receivers()).toEqual({ "debug/ethernet": `${OTHER_CLIENT}:11002` });
  });
});

describe.each(["ethernet", "wifi"] as const)(
  "a start over %s that the C64 does not answer but carries out later",
  (link) => {
    const lateStart = async () => {
      saveStreamLinkMode(link);
      const card = open("video");
      // The app knows the list of streams of this C64, as after any earlier stream.
      card.start();
      await card.run(500);
      card.stop();
      await card.run(500);
      c64.startsLateMs = 1_000;
      card.start();
      await card.run(900);
      expect(describeOutcome(card)).toBe("nothing | error");
      return card;
    };

    it("is ended when nobody wants the stream any more", async () => {
      const card = await lateStart();
      card.stop();
      await card.run(600);
      expect(Object.keys(c64.receivers())).toEqual([`video/${link}`]);
      await card.run(1_500);
      expect(c64.receivers()).toEqual({});
    });

    it("does not end the stream of another client", async () => {
      const card = await lateStart();
      await card.run(600);
      others("video", link);
      const before = c64.receivers();
      await card.run(5_000);
      expect(c64.receivers()).toEqual(before);
    });
  },
);

it("takes a missing list for a failure when the C64 has listed its streams before", async () => {
  const card = open("video");
  card.start();
  await card.run(500);
  card.stop();
  await card.run(500);
  others("video", "ethernet");
  const before = c64.receivers();
  c64.wifiFirmware = false;
  card.start();
  await card.run(5_000);
  // Older firmware would have been told to start, which ends the stream of the other client.
  expect(c64.receivers()).toEqual(before);
  expect(card.session.getSnapshot().video.state).toBe("error");
});

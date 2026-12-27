import { describe, expect, it } from "vitest";
import {
  WifiPictureCollector,
  applyPictureLines,
  isWifiPicturePacket,
  parsePalettePacket,
} from "@/lib/streams/wifiPictureCollector";
import { picturePackets } from "./wifiStreamTestData";

const code = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 7) & 0xff);

const feed = (collector: WifiPictureCollector, packets: Uint8Array[], arrivalMs = 0) =>
  packets.map((packet, index) => collector.ingest(packet, arrivalMs + index)).filter((picture) => picture !== null);

const palettePacket = () => {
  const packet = new Uint8Array(60);
  packet.set([1, 0, 0, 0, 239, 0, 0x80, 1, 1, 4, 1, 0]);
  packet.fill(0x55, 12);
  return packet;
};

describe("WifiPictureCollector", () => {
  it("joins the packets of a picture, also when they arrive out of order", () => {
    const collector = new WifiPictureCollector();
    const packets = picturePackets(code(3000), { seq: 0, frame: 9, lines: 272 });
    const [picture, ...rest] = feed(collector, [packets[1], packets[0], packets[2]], 5);
    expect(rest).toHaveLength(0);
    expect(picture).toMatchObject({ lines: 272, height: 272, arrivalMs: 5 });
    expect(picture!.code).toEqual(code(3000));
    expect(collector.droppedPackets).toBe(0);
    expect(collector.lostFrames).toBe(0);
  });

  it("drops a picture that misses a packet and counts the packet and the picture", () => {
    const collector = new WifiPictureCollector();
    const first = picturePackets(code(3000), { seq: 65534, frame: 65535, lines: 272 });
    const second = picturePackets(code(100), { seq: 1, frame: 0, lines: 272 });
    expect(feed(collector, [first[0], first[2]])).toHaveLength(0);
    expect(feed(collector, second)).toHaveLength(1);
    expect(collector.droppedPackets).toBe(1);
    expect(collector.lostFrames).toBe(1);
  });

  it("counts a picture that is lost as a whole, but not one that the device leaves out", () => {
    const collector = new WifiPictureCollector();
    const picture = (seq: number, frame: number) => picturePackets(code(100), { seq, frame, lines: 272 });
    feed(collector, [...picture(0, 10), ...picture(1, 12), ...picture(2, 14)]);
    expect(collector.lostFrames).toBe(0);
    feed(collector, picture(4, 18));
    expect(collector.lostFrames).toBe(1);
    expect(collector.droppedPackets).toBe(1);
  });

  // The first packet number after a change from PAL to NTSC, and the last one before it.
  it.each([
    [65000, 0],
    [65530, 0],
    [3, 0],
    [0, 0],
    [65000, 2],
    [30000, 2],
  ])("shows NTSC at once when the stream starts again after packet %i with packet %i", (last, first) => {
    const collector = new WifiPictureCollector();
    const picture = (seq: number, frame: number, lines: number) => picturePackets(code(100), { seq, frame, lines });
    expect(feed(collector, picture(last, 7, 272))[0]!.height).toBe(272);
    expect(feed(collector, picture(first, 8, 240))[0]!.height).toBe(240);
    expect(collector.droppedPackets).toBe(first);
  });

  it("ignores repeated packets and late ones of an older picture", () => {
    const collector = new WifiPictureCollector();
    const first = picturePackets(code(2000), { seq: 0, frame: 1, lines: 272 });
    const second = picturePackets(code(2000), { seq: 2, frame: 2, lines: 272 });
    expect(feed(collector, [first[0], first[0], first[1], first[1]])).toHaveLength(1);
    expect(feed(collector, [second[0], first[1], second[1]])).toHaveLength(1);
    expect(collector.droppedPackets).toBe(0);
  });

  it("takes 240 lines as NTSC until the stream has had a taller picture, and forgets it when the stream starts again", () => {
    const collector = new WifiPictureCollector();
    const height = (seq: number, frame: number, lines: number) =>
      feed(collector, picturePackets(code(50), { seq, frame, lines }))[0]?.height;
    expect(height(2000, 1, 240)).toBe(240);
    expect(height(2001, 2, 272)).toBe(272);
    expect(height(2002, 3, 240)).toBe(272);
    expect(height(0, 4, 240)).toBe(240);
    expect(collector.droppedPackets).toBe(0);
  });

  it("keeps the picture before when the device could not store a line", () => {
    const collector = new WifiPictureCollector();
    expect(feed(collector, picturePackets(code(50), { seq: 0, frame: 1, lines: 272 }))).toHaveLength(1);
    expect(feed(collector, picturePackets(code(50), { seq: 1, frame: 1, lines: 0 }))).toHaveLength(0);
    expect(collector.lostFrames).toBe(0);
  });

  it("ignores packets that do not follow the format", () => {
    const collector = new WifiPictureCollector();
    const good = picturePackets(code(2000), { seq: 0, frame: 1, lines: 272 });
    const change = (packet: Uint8Array, at: number, value: number) => {
      const changed = packet.slice();
      changed[at] = value;
      return changed;
    };
    const broken = [
      new Uint8Array(5),
      good[0].subarray(0, 12),
      good[0].subarray(0, 1000),
      change(good[0], 10, 0),
      change(good[0], 6, 1),
      change(good[0], 9, 8),
      change(good[0], 4, 48),
      change(good[1], 8, 137),
      new Uint8Array(1500).fill(2),
    ];
    expect(feed(collector, broken)).toHaveLength(0);
    expect(collector.ignored).toBe(broken.length);
    expect(collector.droppedPackets).toBe(0);
  });

  it("does not accept a packet beyond the last one as part of the picture", () => {
    const collector = new WifiPictureCollector();
    const packets = picturePackets(code(5000), { seq: 0, frame: 1, lines: 272 });
    const last = packets[1].slice();
    last[5] = 0x80;
    last[8] = 136;
    expect(feed(collector, [packets[2], last])).toHaveLength(0);
    expect(collector.lostFrames).toBe(1);
  });

  it("starts afresh after a reset", () => {
    const collector = new WifiPictureCollector();
    feed(collector, picturePackets(code(50), { seq: 5, frame: 1, lines: 272 }));
    collector.reset();
    expect(feed(collector, picturePackets(code(50), { seq: 90, frame: 1, lines: 240 }))[0]?.height).toBe(240);
    expect(collector.droppedPackets).toBe(0);
  });
});

describe("applyPictureLines", () => {
  it("keeps the old content of the lines that are missing", () => {
    const target = new Uint8Array(192 * 272).fill(1);
    applyPictureLines(target, new Uint8Array(192 * 272).fill(2), 100);
    expect(target[192 * 100 - 1]).toBe(2);
    expect(target[192 * 100]).toBe(1);
  });
});

describe("packet kinds", () => {
  it("tells a coded picture, a palette and an Ethernet packet apart", () => {
    const picture = picturePackets(code(48), { seq: 0, frame: 239, lines: 272 })[0];
    const ethernet = new Uint8Array(780);
    expect(picture).toHaveLength(60);
    expect([picture, palettePacket(), ethernet].map(isWifiPicturePacket)).toEqual([true, false, false]);
    expect(parsePalettePacket(palettePacket())).toEqual(new Uint8Array(48).fill(0x55));
    expect(parsePalettePacket(picture)).toBeNull();
    expect(parsePalettePacket(ethernet)).toBeNull();
  });
});

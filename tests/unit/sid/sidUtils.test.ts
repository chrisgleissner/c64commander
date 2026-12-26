/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi, afterEach } from "vitest";
import {
  base64ToUint8,
  buildSidTrackSubsongs,
  createSslPayload,
  getSidSongCount,
  MAX_SID_SUBSONGS,
  parseSidHeaderMetadata,
} from "@/lib/sid/sidUtils";

const createSidHeader = (options?: {
  magic?: "PSID" | "RSID";
  version?: number;
  songs?: number;
  startSong?: number;
  speedBits?: number;
  flags?: number;
  loadAddress?: number;
  playAddress?: number;
  nameBytes?: number[];
}) => {
  const bytes = new Uint8Array(124);
  const view = new DataView(bytes.buffer);
  const magic = options?.magic ?? "PSID";
  bytes.set(
    Array.from(magic).map((char) => char.charCodeAt(0)),
    0,
  );
  view.setUint16(4, options?.version ?? 4, false);
  view.setUint16(6, 0x007c, false);
  view.setUint16(8, options?.loadAddress ?? 0x1000, false);
  view.setUint16(10, 0x1003, false);
  view.setUint16(12, options?.playAddress ?? 0x1006, false);
  view.setUint16(14, options?.songs ?? 3, false);
  view.setUint16(16, options?.startSong ?? 2, false);
  view.setUint32(18, options?.speedBits ?? 0x00000000, false);
  view.setUint16(118, options?.flags ?? 0b0101010101, false);
  view.setUint8(122, 0x42);
  view.setUint8(123, 0x44);
  const nameBytes = options?.nameBytes ?? [0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00];
  bytes.set(nameBytes, 22);
  bytes.set([0x41, 0x75, 0x74, 0x68, 0x6f, 0x72, 0x00], 54);
  bytes.set([0x31, 0x39, 0x38, 0x36, 0x00], 86);
  return bytes;
};

describe("sidUtils", () => {
  describe("a header that declares more subsongs than the format allows", () => {
    // The count is one 16-bit field, so a corrupt or hostile header reads up to 65,535 where
    // PSID/RSID permit 256. Every consumer of the count sizes something from it — playlist entries,
    // Tunes-sheet rows, the SSL sidecar — so the clamp belongs at the parse, not at each consumer.
    const absurd = 65535;

    it("clamps the parsed subsong count to the format's limit", () => {
      const metadata = parseSidHeaderMetadata(createSidHeader({ songs: absurd }).buffer);
      expect(metadata.songs).toBe(MAX_SID_SUBSONGS);
    });

    it("clamps the standalone song count used by the local file source", () => {
      expect(getSidSongCount(createSidHeader({ songs: absurd }).buffer as ArrayBuffer)).toBe(MAX_SID_SUBSONGS);
    });

    it("builds at most one playlist subsong entry per permitted subsong", () => {
      expect(buildSidTrackSubsongs(absurd, 1)).toHaveLength(MAX_SID_SUBSONGS);
    });

    it("keeps the SSL sidecar inside the 512 bytes the firmware reads", () => {
      const payload = createSslPayload(120_000, { songNr: absurd });
      expect(payload.byteLength).toBe(MAX_SID_SUBSONGS * 2);
      expect(payload.byteLength).toBeLessThanOrEqual(512);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("logs when SID song count parsing fails", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    class ThrowingDataView {
      constructor() {
        throw new Error("boom");
      }
    }
    vi.stubGlobal("DataView", ThrowingDataView as unknown as typeof DataView);

    expect(getSidSongCount(new ArrayBuffer(4))).toBe(1);
    expect(warnSpy).toHaveBeenCalledWith(
      "Failed to read SID song count",
      expect.objectContaining({
        byteLength: 4,
      }),
    );
  });

  it("encodes zero duration as 00:00", () => {
    expect(Array.from(createSslPayload(0))).toEqual([0x00, 0x00]);
  });

  it("encodes maximum supported duration 99:59", () => {
    expect(Array.from(createSslPayload(99 * 60 * 1000 + 59 * 1000))).toEqual([0x99, 0x59]);
  });

  it("throws for negative duration", () => {
    expect(() => createSslPayload(-1)).toThrow("non-negative");
  });

  it("throws for non-finite duration", () => {
    expect(() => createSslPayload(Number.NaN)).toThrow("finite");
    expect(() => createSslPayload(Number.POSITIVE_INFINITY)).toThrow("finite");
  });

  it("throws for values exceeding 99:59", () => {
    expect(() => createSslPayload(100 * 60 * 1000)).toThrow("99:59");
  });

  describe("SID version 5", () => {
    const v5 = (config: number, start = 0, flags = 0b100000) => {
      const header = createSidHeader({ version: 5, flags });
      header[122] = config;
      header[123] = start;
      return header;
    };

    it.each([
      ["1 chip", 0x01, 0, [0xd400]],
      ["$20 steps", 0x04, 0, [0xd400, 0xd420, 0xd440, 0xd460]],
      ["alternating $20 and $60", 0x44, 0, [0xd400, 0xd420, 0xd480, 0xd4a0]],
      ["alternating $100 and $300", 0x64, 0, [0xd400, 0xd500, 0xde00, 0xdf00]],
      ["a start for the second chip", 0x03, 0xe0, [0xd400, 0xde00, 0xde20]],
      ["an odd start, which is ignored", 0x02, 0x43, [0xd400, 0xd420]],
    ])("places %s", (_label, config, start, addresses) => {
      const metadata = parseSidHeaderMetadata(v5(config, start));
      expect(metadata.sidAddresses).toEqual(addresses);
      expect(metadata.sidChipCount).toBe(addresses.length);
      expect(metadata.sidModels).toEqual(addresses.map(() => "mos8580"));
      expect(metadata.parserWarnings).toEqual([]);
    });

    it("reads the later model bits as stereo placement, not as chip models", () => {
      const metadata = parseSidHeaderMetadata(v5(0x03, 0, 0b0101100000));
      expect(metadata.sidModels).toEqual(["mos8580", "mos8580", "mos8580"]);
    });

    it.each([
      ["cannot hold the chips", 0x6f],
      ["is unknown", 0x72],
    ])("warns when the layout %s", (_label, config) => {
      const metadata = parseSidHeaderMetadata(v5(config));
      expect(metadata.sidChipCount).toBe(1);
      expect(metadata.parserWarnings).toHaveLength(1);
    });

    it("reads three texts of any length and falls back to the fixed fields", () => {
      const long = "A title that is longer than thirty-two characters";
      const header = v5(0x02);
      header.fill(0, 22, 118);
      header.set(new TextEncoder().encode(`${long}\0Composer\0${"2025 Someone"}`), 22);
      expect(parseSidHeaderMetadata(header)).toMatchObject({
        name: long,
        author: "Composer",
        released: "2025 Someone",
      });
      expect(parseSidHeaderMetadata(v5(0x02))).toMatchObject({ name: "Hello", author: "Author", released: "1986" });
    });

    it("reads a last text that fills the area to its end", () => {
      const header = v5(0x02);
      const released = "R".repeat(96 - "Name\0Composer\0".length);
      header.set(new TextEncoder().encode(`Name\0Composer\0${released}`), 22);
      expect(parseSidHeaderMetadata(header)).toMatchObject({ name: "Name", author: "Composer", released });
    });

    it("uses the fixed fields when the area has no second text", () => {
      const header = v5(0x02);
      header.fill(0x41, 22, 118);
      const field = "A".repeat(32);
      expect(parseSidHeaderMetadata(header)).toMatchObject({ name: field, author: field, released: field });
    });
  });

  it("parses PSID metadata fields", () => {
    const metadata = parseSidHeaderMetadata(createSidHeader());
    expect(metadata.magicId).toBe("PSID");
    expect(metadata.version).toBe(4);
    expect(metadata.songs).toBe(3);
    expect(metadata.startSong).toBe(2);
    expect(metadata.name).toBe("Hello");
    expect(metadata.author).toBe("Author");
    expect(metadata.released).toBe("1986");
    expect(metadata.sid2Adress).toBe(0x42);
    expect(metadata.sid2Address).toBe(0xd420);
    expect(metadata.sidChipCount).toBe(3);
  });

  it.each([
    [0x41, 0x90],
    [0x90, 0x41],
    [0x7f, 0xdf],
    [0xff, 0x00],
  ])("ignores second and third SID address bytes %i and %i that decode to no valid address", (sid2, sid3) => {
    const header = createSidHeader();
    header[122] = sid2;
    header[123] = sid3;
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Address).toBeNull();
    expect(metadata.sid2Model).toBeNull();
    expect(metadata.sid3Model).toBeNull();
    expect(metadata.sidChipCount).toBe(1);
  });

  it("does not count a third SID whose address byte equals the second", () => {
    const header = createSidHeader();
    header[122] = 0x42;
    header[123] = 0x42;
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid3Model).toBeNull();
    expect(metadata.sidChipCount).toBe(2);
  });

  it("does not count a third SID when the second address byte is invalid", () => {
    const header = createSidHeader();
    header[122] = 0x00;
    header[123] = 0x44;
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Address).toBeNull();
    expect(metadata.sid3Model).toBeNull();
    expect(metadata.sidChipCount).toBe(1);
  });

  it("counts a SID at the first and last valid address bytes of each range", () => {
    [0x42, 0x7e, 0xe0, 0xfe].forEach((byte) => {
      const header = createSidHeader();
      header[122] = byte;
      header[123] = 0;
      const metadata = parseSidHeaderMetadata(header);
      expect(metadata.sid2Address).toBe(0xd000 + (byte << 4));
      expect(metadata.sidChipCount).toBe(2);
    });
  });

  it("drops HVSC's <?> unknown placeholder from the header's name, author and release", () => {
    const header = createSidHeader({ nameBytes: [0x3c, 0x3f, 0x3e, 0x00] });
    header.set([0x3c, 0x3f, 0x3e, 0x00, 0x00, 0x00, 0x00], 54);
    header.set([0x31, 0x39, 0x38, 0x37, 0x20, 0x3c, 0x3f, 0x3e, 0x00], 86);
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.name).toBe("");
    expect(metadata.author).toBe("");
    expect(metadata.released).toBe("1987");
  });

  it("decodes Windows-1252 metadata strings", () => {
    const metadata = parseSidHeaderMetadata(
      createSidHeader({
        nameBytes: [0x50, 0x72, 0x69, 0x63, 0x65, 0x20, 0x80, 0x00],
      }),
    );
    expect(metadata.name).toBe("Price €");
  });

  it("flags invalid RSID constraints without throwing", () => {
    const metadata = parseSidHeaderMetadata(
      createSidHeader({
        magic: "RSID",
        loadAddress: 0x1000,
        playAddress: 0x1006,
        speedBits: 1,
      }),
    );
    expect(metadata.magicId).toBe("RSID");
    expect(metadata.rsidValid).toBe(false);
    expect(metadata.parserWarnings.length).toBeGreaterThan(0);
  });

  it("builds deterministic subsong rows", () => {
    expect(buildSidTrackSubsongs(3, 2)).toEqual([
      { songNr: 1, isDefault: false },
      { songNr: 2, isDefault: true },
      { songNr: 3, isDefault: false },
    ]);
  });

  it("defaults to 1 song when songs is 0", () => {
    const result = buildSidTrackSubsongs(0, 1);
    expect(result).toHaveLength(1);
    expect(result[0].isDefault).toBe(true);
  });

  it("defaults to 1 song when songs is NaN", () => {
    const result = buildSidTrackSubsongs(NaN, 1);
    expect(result).toHaveLength(1);
  });

  it("defaults startSong to 1 when NaN", () => {
    const result = buildSidTrackSubsongs(3, NaN);
    expect(result[0].isDefault).toBe(true);
  });

  it("clamps startSong to totalSongs", () => {
    const result = buildSidTrackSubsongs(2, 10);
    expect(result.find((s) => s.isDefault)!.songNr).toBe(2);
  });

  it("throws for header shorter than 124 bytes", () => {
    expect(() => parseSidHeaderMetadata(new Uint8Array(100))).toThrow("124 bytes");
  });

  it("throws for unsupported magic", () => {
    const bytes = new Uint8Array(124);
    bytes.set([0x4d, 0x41, 0x47, 0x49], 0); // 'MAGI'
    expect(() => parseSidHeaderMetadata(bytes)).toThrow("Unsupported SID magic");
  });

  it("defaults songs to 1 when songs field is 0", () => {
    const metadata = parseSidHeaderMetadata(createSidHeader({ songs: 0 }));
    expect(metadata.songs).toBe(1);
  });

  it("defaults startSong to 1 when startSong field is 0", () => {
    const metadata = parseSidHeaderMetadata(createSidHeader({ startSong: 0 }));
    expect(metadata.startSong).toBe(1);
  });

  it("clamps startSong when greater than songs", () => {
    const metadata = parseSidHeaderMetadata(createSidHeader({ songs: 2, startSong: 5 }));
    expect(metadata.startSong).toBe(2);
  });

  it("parses version 1 header with null flags", () => {
    const metadata = parseSidHeaderMetadata(createSidHeader({ version: 1 }));
    expect(metadata.flags).toBeNull();
    expect(metadata.psidSpecific).toBeNull();
    expect(metadata.c64BasicFlag).toBeNull();
    expect(metadata.clock).toBe("unknown");
    expect(metadata.sid1Model).toBe("unknown");
    expect(metadata.musPlayer).toBe(false);
  });

  it("decodes pal_ntsc clock when both PAL and NTSC bits are set (BRDA:99 block 19)", () => {
    // clockBits = (flags >> 2) & 0b11; flags=0b001111 → clockBits=0b11 → 'pal_ntsc'
    const metadata = parseSidHeaderMetadata(createSidHeader({ flags: 0b001111 }));
    expect(metadata.clock).toBe("pal_ntsc");
  });

  it("parses version 2 header with null sid2 address", () => {
    const header = createSidHeader({ version: 2 });
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Adress).toBeNull();
    expect(metadata.sid2Address).toBeNull();
  });

  it("parses version 3 header with null sid3 address", () => {
    const header = createSidHeader({ version: 3 });
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Adress).toBe(0x42);
    // sid3Adress only available in version >= 4
    expect(metadata.sidChipCount).toBe(2);
  });

  it("validates valid RSID with all zero constraints", () => {
    const metadata = parseSidHeaderMetadata(
      createSidHeader({
        magic: "RSID",
        loadAddress: 0,
        playAddress: 0,
        speedBits: 0,
      }),
    );
    expect(metadata.rsidValid).toBe(true);
    expect(metadata.parserWarnings).toHaveLength(0);
  });

  it("accepts ArrayBuffer input not just Uint8Array", () => {
    const header = createSidHeader();
    const metadata = parseSidHeaderMetadata(header.buffer as ArrayBuffer);
    expect(metadata.magicId).toBe("PSID");
  });

  it("decodes unmapped Windows-1252 byte as replacement character", () => {
    // 0x81 is NOT in the WINDOWS_1252_EXTENDED map
    const metadata = parseSidHeaderMetadata(
      createSidHeader({
        nameBytes: [0x41, 0x81, 0x42, 0x00],
      }),
    );
    expect(metadata.name).toContain("\uFFFD");
  });

  it("returns 1 for buffer shorter than 18 bytes", () => {
    expect(getSidSongCount(new ArrayBuffer(10))).toBe(1);
  });

  it("returns 1 for buffer with bad magic", () => {
    const buf = new ArrayBuffer(20);
    const view = new DataView(buf);
    view.setUint8(0, 0x4d); // M
    view.setUint8(1, 0x41); // A
    view.setUint8(2, 0x47); // G
    view.setUint8(3, 0x49); // I
    expect(getSidSongCount(buf)).toBe(1);
  });

  it("returns 1 when songs field is 0 in getSidSongCount", () => {
    const buf = new ArrayBuffer(20);
    const view = new DataView(buf);
    // PSID header
    view.setUint8(0, 0x50); // P
    view.setUint8(1, 0x53); // S
    view.setUint8(2, 0x49); // I
    view.setUint8(3, 0x44); // D
    view.setUint16(14, 0, false); // 0 songs
    expect(getSidSongCount(buf)).toBe(1);
  });

  it("returns correct song count for valid buffer", () => {
    const buf = new ArrayBuffer(20);
    const view = new DataView(buf);
    view.setUint8(0, 0x50); // P
    view.setUint8(1, 0x53); // S
    view.setUint8(2, 0x49); // I
    view.setUint8(3, 0x44); // D
    view.setUint16(14, 5, false);
    expect(getSidSongCount(buf)).toBe(5);
  });

  it("decodes base64 to Uint8Array", () => {
    const result = base64ToUint8("AQID"); // [1, 2, 3]
    expect(Array.from(result)).toEqual([1, 2, 3]);
  });

  it("parses sid2Address out of range returns null", () => {
    // sid2Adress byte that produces address < 0xD420 (e.g. byte=0x01 -> 0xD010)
    const header = createSidHeader({ version: 4 });
    const view = new DataView(header.buffer);
    view.setUint8(122, 0x01); // 0xD010, out of range
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Address).toBeNull();
  });

  it("parses sid2Address byte of 0 returns null", () => {
    const header = createSidHeader({ version: 4 });
    const view = new DataView(header.buffer);
    view.setUint8(122, 0x00);
    const metadata = parseSidHeaderMetadata(header);
    expect(metadata.sid2Adress).toBe(0);
    expect(metadata.sid2Address).toBeNull();
    expect(metadata.sid2Model).toBeNull();
    expect(metadata.sid3Model).toBeNull();
    expect(metadata.sidChipCount).toBe(1);
  });
});

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { withoutUnknownPlaceholder } from "./unknownPlaceholder";

export type SidClock = "unknown" | "pal" | "ntsc" | "pal_ntsc";
export type SidModel = "unknown" | "mos6581" | "mos8580" | "both";

export type SidHeaderMetadata = {
  magicId: "PSID" | "RSID";
  version: number;
  dataOffset: number;
  loadAddress: number;
  initAddress: number;
  playAddress: number;
  songs: number;
  startSong: number;
  speedBits: number;
  flags: number | null;
  clock: SidClock;
  sid1Model: SidModel;
  sid2Model: SidModel | null;
  sid3Model: SidModel | null;
  sid2Adress: number | null;
  sid2Address: number | null;
  sidChipCount: number;
  /** The address of every chip, the first at $D400. A version 5 file has up to 15. */
  sidAddresses: number[];
  /** The model of every chip, in the order of `sidAddresses`. */
  sidModels: SidModel[];
  musPlayer: boolean;
  psidSpecific: boolean | null;
  c64BasicFlag: boolean | null;
  name: string;
  author: string;
  released: string;
  rsidValid: boolean | null;
  parserWarnings: string[];
};

/**
 * The most subsongs a SID file can declare.
 *
 * PSID/RSID hold the count in one 16-bit field, so a corrupt or hostile header can read 65,535
 * where the format permits at most 256. Nothing downstream bounded it: the Tunes sheet renders one
 * row per subsong, adding the file to the playlist creates one entry per subsong, and the SSL
 * sidecar allocates two bytes per subsong against a firmware that reads 512 bytes. Clamping at the
 * format's own limit keeps all three proportionate to what a real file can contain.
 */
export const MAX_SID_SUBSONGS = 256;

/** A subsong count the format actually permits: at least 1, at most {@link MAX_SID_SUBSONGS}. */
const clampSubsongCount = (songs: number): number => {
  const floored = Math.floor(songs || 1);
  if (!Number.isFinite(floored) || floored < 1) return 1;
  return Math.min(floored, MAX_SID_SUBSONGS);
};

export type SidTrackSubsong = {
  songNr: number;
  isDefault: boolean;
};

const WINDOWS_1252_EXTENDED: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

const decodeWindows1252 = (bytes: Uint8Array) => {
  const chars: string[] = [];
  for (const byte of bytes) {
    if (byte === 0x00) break;
    if (byte >= 0x80 && byte <= 0x9f) {
      const mapped = WINDOWS_1252_EXTENDED[byte];
      chars.push(String.fromCodePoint(mapped ?? 0xfffd));
      continue;
    }
    chars.push(String.fromCodePoint(byte));
  }
  return chars.join("").trim();
};

const decodeSidModel = (value: number): SidModel => {
  if (value === 0b01) return "mos6581";
  if (value === 0b10) return "mos8580";
  if (value === 0b11) return "both";
  return "unknown";
};

const decodeClock = (value: number): SidClock => {
  if (value === 0b01) return "pal";
  if (value === 0b10) return "ntsc";
  if (value === 0b11) return "pal_ntsc";
  return "unknown";
};

export const isValidSidAddressByte = (byte: number): boolean =>
  byte % 2 === 0 && ((byte >= 0x42 && byte <= 0x7f) || (byte >= 0xe0 && byte <= 0xfe));

const decodeSidAddressByte = (byte: number): number | null =>
  isValidSidAddressByte(byte) ? 0xd000 + (byte << 4) : null;

const SID_V5_PRIMARY_ADDRESS = 0xd400;
/** Byte steps between chips for the address layouts 0 to 6 of a version 5 file; two steps alternate. */
const SID_V5_ADDRESS_STEPS: readonly (readonly number[])[] = [
  [0x20],
  [0x40],
  [0x80],
  [0x100],
  [0x20, 0x60],
  [0x20, 0xe0],
  [0x100, 0x300],
];

/**
 * The chip addresses of a version 5 file, or null when the header asks for more chips than its
 * layout can place. `$7A` holds the chip count and the layout, `$7B` an optional start for chip 2.
 */
const decodeV5SidAddresses = (config: number, start: number): number[] | null => {
  const count = Math.max(1, config & 0x0f);
  if (count === 1) return [SID_V5_PRIMARY_ADDRESS];
  const steps = SID_V5_ADDRESS_STEPS[config >> 4];
  if (!steps) return null;
  const advance = (address: number, step: number) => {
    const next = address + step;
    return address <= 0xd7e0 && next > 0xd7e0 ? next + 0x600 : next;
  };
  const addresses = [SID_V5_PRIMARY_ADDRESS];
  let stepIndex = 0;
  let next = isValidSidAddressByte(start)
    ? 0xd000 + (start << 4)
    : advance(SID_V5_PRIMARY_ADDRESS, steps[stepIndex++ % steps.length]);
  while (addresses.length < count) {
    if (next > 0xdfe0) return null;
    addresses.push(next);
    next = advance(next, steps[stepIndex++ % steps.length]);
  }
  return addresses;
};

const SID_TEXT_OFFSET = 22;
const SID_TEXT_LENGTH = 96;

/**
 * Name, author and release. Version 5 packs three zero-terminated texts of any length into the area;
 * a file that does not hold three such texts uses the fixed 32 byte fields of the earlier versions.
 */
const readSidTexts = (bytes: Uint8Array, version: number): [string, string, string] => {
  const area = bytes.subarray(SID_TEXT_OFFSET, SID_TEXT_OFFSET + SID_TEXT_LENGTH);
  if (version === 5) {
    const fields: Uint8Array[] = [];
    let position = 0;
    while (fields.length < 3 && position < area.length) {
      const end = area.indexOf(0, position);
      if (end < 0 && fields.length < 2) break;
      const stop = end < 0 ? area.length : end;
      fields.push(area.subarray(position, stop));
      position = stop;
      while (position < area.length && area[position] === 0) position += 1;
    }
    if (fields.length === 3 && position >= area.length && fields.every((field) => field.length > 0)) {
      return [decodeWindows1252(fields[0]), decodeWindows1252(fields[1]), decodeWindows1252(fields[2])];
    }
  }
  return [
    decodeWindows1252(area.subarray(0, 32)),
    decodeWindows1252(area.subarray(32, 64)),
    decodeWindows1252(area.subarray(64, 96)),
  ];
};

const getBytes = (buffer: Uint8Array | ArrayBuffer) => (buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));

export const parseSidHeaderMetadata = (buffer: Uint8Array | ArrayBuffer): SidHeaderMetadata => {
  const bytes = getBytes(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 124) {
    throw new Error(`Invalid SID header: expected at least 124 bytes, got ${view.byteLength}`);
  }
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "PSID" && magic !== "RSID") {
    throw new Error(`Unsupported SID magic: ${magic}`);
  }

  const version = view.getUint16(4, false);
  const dataOffset = view.getUint16(6, false);
  const loadAddress = view.getUint16(8, false);
  const initAddress = view.getUint16(10, false);
  const playAddress = view.getUint16(12, false);
  const songsRaw = view.getUint16(14, false);
  const startSongRaw = view.getUint16(16, false);
  const songs = clampSubsongCount(songsRaw);
  const startSong = startSongRaw > 0 ? Math.min(startSongRaw, songs) : 1;
  const speedBits = view.getUint32(18, false);

  const [name, author, released] = readSidTexts(bytes, version).map(withoutUnknownPlaceholder);

  const flags = version >= 2 && view.byteLength >= 120 ? view.getUint16(118, false) : null;
  const clockBits = flags !== null ? (flags >> 2) & 0b11 : 0;
  const sid1ModelBits = flags !== null ? (flags >> 4) & 0b11 : 0;
  const sid2ModelBits = flags !== null ? (flags >> 6) & 0b11 : 0;
  const sid3ModelBits = flags !== null ? (flags >> 8) & 0b11 : 0;
  const sid2Adress = (version === 3 || version === 4) && view.byteLength >= 123 ? view.getUint8(122) : null;
  const sid3Adress = version === 4 && view.byteLength >= 124 ? view.getUint8(123) : null;

  const sid2Address = sid2Adress !== null ? decodeSidAddressByte(sid2Adress) : null;
  const hasSid2 = sid2Address !== null;
  const hasSid3 = hasSid2 && sid3Adress !== null && isValidSidAddressByte(sid3Adress) && sid3Adress !== sid2Adress;

  const parserWarnings: string[] = [];
  let sidAddresses = [SID_V5_PRIMARY_ADDRESS];
  let sidModels = [decodeSidModel(sid1ModelBits)];
  if (version === 5) {
    const placed = decodeV5SidAddresses(view.getUint8(122), view.getUint8(123));
    if (placed) sidAddresses = placed;
    else parserWarnings.push("SID v5 header asks for more chips than its address layout holds");
    // One model for all chips: the later model bits hold the stereo placement in version 5.
    sidModels = sidAddresses.map(() => decodeSidModel(sid1ModelBits));
  } else {
    if (hasSid2) {
      sidAddresses.push(sid2Address);
      sidModels.push(decodeSidModel(sid2ModelBits));
    }
    if (hasSid3) {
      sidAddresses.push(0xd000 + (sid3Adress << 4));
      sidModels.push(decodeSidModel(sid3ModelBits));
    }
  }
  const sidChipCount = sidAddresses.length;
  let rsidValid: boolean | null = null;
  if (magic === "RSID") {
    const warnings: string[] = [];
    if (loadAddress !== 0) warnings.push("RSID requires loadAddress=0");
    if (playAddress !== 0) warnings.push("RSID requires playAddress=0");
    if (speedBits !== 0) warnings.push("RSID requires speedBits=0");
    rsidValid = warnings.length === 0;
    parserWarnings.push(...warnings);
  }

  return {
    magicId: magic,
    version,
    dataOffset,
    loadAddress,
    initAddress,
    playAddress,
    songs,
    startSong,
    speedBits,
    flags,
    clock: decodeClock(clockBits),
    sid1Model: decodeSidModel(sid1ModelBits),
    sid2Model: sidModels[1] ?? null,
    sid3Model: sidModels[2] ?? null,
    sid2Adress,
    sid2Address: sidAddresses[1] ?? null,
    sidChipCount,
    sidAddresses,
    sidModels,
    musPlayer: flags !== null ? Boolean(flags & 0b1) : false,
    psidSpecific: flags !== null ? Boolean((flags >> 1) & 0b1) : null,
    c64BasicFlag: flags !== null ? Boolean((flags >> 1) & 0b1) : null,
    name,
    author,
    released,
    rsidValid,
    parserWarnings,
  };
};

export const buildSidTrackSubsongs = (songs: number, startSong: number): SidTrackSubsong[] => {
  const totalSongs = clampSubsongCount(songs);
  const defaultSong = Math.min(totalSongs, Math.max(1, Math.floor(startSong || 1)));
  return Array.from({ length: totalSongs }, (_, index) => {
    const songNr = index + 1;
    return {
      songNr,
      isDefault: songNr === defaultSong,
    };
  });
};

export const computeSidMd5 = async (data: ArrayBuffer) => {
  const { computeSidMd5: computeSidMd5Internal } = await import("./sidHash");
  return computeSidMd5Internal(data);
};

const encodeBcdDuration = (durationMs: number) => {
  if (!Number.isFinite(durationMs)) {
    throw new Error("Invalid SID duration: value must be finite milliseconds");
  }
  if (durationMs < 0) {
    throw new Error("Invalid SID duration: value must be non-negative milliseconds");
  }
  const totalSeconds = Math.floor(durationMs / 1000);
  const maxSeconds = 99 * 60 + 59;
  if (totalSeconds > maxSeconds) {
    throw new Error("Invalid SID duration: maximum supported value is 99:59");
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const bcd = (value: number) => ((Math.floor(value / 10) & 0xf) << 4) | (value % 10);
  return new Uint8Array([bcd(minutes), bcd(seconds)]);
};

export const createSslPayload = (
  durationMs: number,
  options?: { songNr?: number; subsongDurationsSeconds?: ReadonlyArray<number | null | undefined> },
) => {
  if (!options || (options.songNr === undefined && !options.subsongDurationsSeconds)) {
    return encodeBcdDuration(durationMs);
  }

  const requestedSongNr = options.songNr ?? 1;
  if (!Number.isInteger(requestedSongNr) || requestedSongNr < 1) {
    throw new Error("Invalid songNr: must be a positive integer");
  }
  // The firmware's 512-byte read covers exactly MAX_SID_SUBSONGS entries, so a subsong number past
  // that cannot be addressed however large the sidecar is made — emitting one only uploads bytes the
  // device will never read. Headers are clamped to the same limit before they reach here; this bounds
  // the payload for any caller that passes a songNr from somewhere else.
  const songNr = Math.min(requestedSongNr, MAX_SID_SUBSONGS);

  // HARD12-021: the firmware reads up to 512 bytes from the SSL sidecar, where
  // each subsong entry occupies 2 bytes (BCD minutes/seconds) and the entry
  // for subsong N lives at offset (N-1)*2. Emit `songNr` zero-padded entries
  // so the firmware addresses subsong N at the correct offset. When
  // per-subsong durations are available, place the resolved duration at the
  // songNr-1 slot; otherwise emit the active-song duration at that slot.
  const bcd = (value: number) => ((Math.floor(value / 10) & 0xf) << 4) | (value % 10);
  const bytes = new Uint8Array(songNr * 2);
  const targetDurationMs = (() => {
    const subs = options.subsongDurationsSeconds;
    if (subs && Number.isFinite(subs[songNr - 1]) && (subs[songNr - 1] as number) >= 0) {
      return Math.floor((subs[songNr - 1] as number) * 1000);
    }
    return durationMs;
  })();
  if (targetDurationMs > 0) {
    const totalSeconds = Math.min(Math.floor(targetDurationMs / 1000), 99 * 60 + 59);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    bytes[(songNr - 1) * 2] = bcd(minutes);
    bytes[(songNr - 1) * 2 + 1] = bcd(seconds);
  }
  return bytes;
};

export const base64ToUint8 = (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

export const uint8ToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
};

export const getSidSongCount = (buffer: ArrayBuffer) => {
  try {
    const view = new DataView(buffer);
    if (view.byteLength < 18) return 1;
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== "PSID" && magic !== "RSID") return 1;
    return clampSubsongCount(view.getUint16(14, false));
  } catch (error) {
    const isBuffer = buffer instanceof ArrayBuffer;
    const byteLength = isBuffer ? buffer.byteLength : 0;
    const headerBytes = isBuffer ? Array.from(new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))) : [];
    console.warn("Failed to read SID song count", {
      byteLength,
      headerBytes,
      error,
    });
    return 1;
  }
};

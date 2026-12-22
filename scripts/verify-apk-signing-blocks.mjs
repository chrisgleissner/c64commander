#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * Checks that the APK Signing Block of a built APK holds signature schemes and padding only.
 *
 * The Android Gradle Plugin can add other blocks, such as a dependency list encrypted for Google Play.
 * Nobody else can read or rebuild that list, and some distributors reject an APK that carries it.
 *
 *   node scripts/verify-apk-signing-blocks.mjs <signed-apk> [<signed-apk>...]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_BLOCKS = new Map([
  [0x7109871a, "APK Signature Scheme v2"],
  [0xf05368c0, "APK Signature Scheme v3"],
  [0x1b93ad61, "APK Signature Scheme v3.1"],
  [0x42726577, "verity padding"],
]);

export const KNOWN_EXTRA_BLOCKS = new Map([
  [0x504b4453, "Dependency metadata"],
  [0x2146444e, "Google Play metadata"],
  [0x6dff800d, "SourceStamp"],
]);

const MAGIC = Buffer.from("APK Sig Block 42", "ascii");
const EOCD_SIGNATURE = 0x06054b50;
const EOCD_MIN_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 0xffff;
// The block ends with its own size (8 bytes) and the magic (16 bytes), and starts with the same size.
const FOOTER_BYTES = 24;
const SIZE_FIELD_BYTES = 8;

const findCentralDirectoryOffset = (apk) => {
  const earliest = Math.max(0, apk.length - EOCD_MIN_BYTES - MAX_ZIP_COMMENT_BYTES);
  for (let offset = apk.length - EOCD_MIN_BYTES; offset >= earliest; offset -= 1) {
    const commentBytes = apk.length - offset - EOCD_MIN_BYTES;
    if (apk.readUInt32LE(offset) === EOCD_SIGNATURE && apk.readUInt16LE(offset + 20) === commentBytes) {
      return apk.readUInt32LE(offset + 16);
    }
  }
  throw new Error("not a ZIP file: no end of central directory record");
};

/** The ids of the ID-value pairs in the APK Signing Block, in file order; empty when the APK has no such block. */
export const readSigningBlockIds = (apk) => {
  const blockEnd = findCentralDirectoryOffset(apk);
  const hasBlock = blockEnd >= FOOTER_BYTES && apk.subarray(blockEnd - MAGIC.length, blockEnd).equals(MAGIC);
  if (!hasBlock) return [];
  const blockBytes = Number(apk.readBigUInt64LE(blockEnd - FOOTER_BYTES));
  const blockStart = blockEnd - blockBytes - SIZE_FIELD_BYTES;
  if (blockStart < 0 || Number(apk.readBigUInt64LE(blockStart)) !== blockBytes) {
    throw new Error("malformed APK Signing Block: its two size fields differ");
  }
  const ids = [];
  const pairsEnd = blockEnd - FOOTER_BYTES;
  let offset = blockStart + SIZE_FIELD_BYTES;
  while (offset < pairsEnd) {
    const pairBytes = Number(apk.readBigUInt64LE(offset));
    const next = offset + SIZE_FIELD_BYTES + pairBytes;
    if (pairBytes < 4 || next > pairsEnd) throw new Error("malformed APK Signing Block: a pair exceeds the block");
    ids.push(apk.readUInt32LE(offset + SIZE_FIELD_BYTES));
    offset = next;
  }
  return ids;
};

const describeId = (id) => {
  const hex = `0x${id.toString(16).padStart(8, "0")}`;
  const name = ALLOWED_BLOCKS.get(id) ?? KNOWN_EXTRA_BLOCKS.get(id);
  return name ? `${name} (${hex})` : `unknown block (${hex})`;
};

export const findSigningBlockProblems = (ids) => {
  if (ids.length === 0) return ["the APK has no APK Signing Block, so it is not signed with scheme v2 or later"];
  return ids.filter((id) => !ALLOWED_BLOCKS.has(id)).map((id) => `unexpected ${describeId(id)}`);
};

const main = (apkPaths) => {
  if (apkPaths.length === 0) {
    console.error("usage: verify-apk-signing-blocks.mjs <signed-apk> [<signed-apk>...]");
    process.exit(2);
  }
  let failed = false;
  for (const apkPath of apkPaths) {
    const ids = readSigningBlockIds(readFileSync(apkPath));
    const problems = findSigningBlockProblems(ids);
    if (problems.length > 0) failed = true;
    for (const problem of problems) console.error(`${apkPath}: ${problem}`);
    if (problems.length === 0) console.log(`${apkPath}: ${ids.map(describeId).join(", ")}`);
  }
  if (failed) process.exit(1);
};

const entry = process.argv[1];
if (entry && path.resolve(entry) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { findSigningBlockProblems, readSigningBlockIds } from "../../../scripts/verify-apk-signing-blocks.mjs";

const V2 = 0x7109871a;
const V3 = 0xf05368c0;
const V31 = 0x1b93ad61;
const PADDING = 0x42726577;
const DEPENDENCY_METADATA = 0x504b4453;

const uint64 = (value: number) => {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
};

const pair = (id: number, valueBytes = 12) => {
  const body = Buffer.alloc(4 + valueBytes);
  body.writeUInt32LE(id, 0);
  return Buffer.concat([uint64(body.length), body]);
};

const signingBlock = (ids: number[]) => {
  const pairs = Buffer.concat(ids.map((id) => pair(id)));
  const size = uint64(pairs.length + 24);
  return Buffer.concat([size, pairs, size, Buffer.from("APK Sig Block 42", "ascii")]);
};

const apkWith = (block: Buffer, comment = "") => {
  const entries = Buffer.from("zip entries");
  const directory = Buffer.from("central directory");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(entries.length + block.length, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([entries, block, directory, end, Buffer.from(comment)]);
};

describe("readSigningBlockIds", () => {
  it("lists every block in file order", () => {
    expect(readSigningBlockIds(apkWith(signingBlock([V2, DEPENDENCY_METADATA, PADDING])))).toEqual([
      V2,
      DEPENDENCY_METADATA,
      PADDING,
    ]);
  });

  it("finds the block when the ZIP file ends with a comment", () => {
    expect(readSigningBlockIds(apkWith(signingBlock([V2]), "a comment"))).toEqual([V2]);
  });

  it("returns nothing for an APK without a signing block", () => {
    expect(readSigningBlockIds(apkWith(Buffer.alloc(0)))).toEqual([]);
  });

  it("rejects a file that is not a ZIP", () => {
    expect(() => readSigningBlockIds(Buffer.alloc(64))).toThrow("not a ZIP file");
  });

  it("rejects a block whose size fields disagree", () => {
    const block = signingBlock([V2]);
    block.writeBigUInt64LE(1n, 0);
    expect(() => readSigningBlockIds(apkWith(block))).toThrow("two size fields differ");
  });

  it("rejects a pair that runs past the end of the block", () => {
    const block = signingBlock([V2]);
    block.writeBigUInt64LE(4096n, 8);
    expect(() => readSigningBlockIds(apkWith(block))).toThrow("a pair exceeds the block");
  });
});

describe("findSigningBlockProblems", () => {
  it("accepts the signature schemes and padding", () => {
    expect(findSigningBlockProblems([V2, V3, V31, PADDING])).toEqual([]);
  });

  it("reports the dependency metadata block by name", () => {
    expect(findSigningBlockProblems([V2, DEPENDENCY_METADATA])).toEqual([
      "unexpected Dependency metadata (0x504b4453)",
    ]);
  });

  it("reports a block it does not know", () => {
    expect(findSigningBlockProblems([V2, 0xdeadbeef])).toEqual(["unexpected unknown block (0xdeadbeef)"]);
  });

  it("reports an APK that has no signing block", () => {
    expect(findSigningBlockProblems([])).toHaveLength(1);
  });
});

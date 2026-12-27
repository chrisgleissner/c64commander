/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateRomDependencyAssets } from "@/lib/romDependency/embeddedRomDependencyList";

import manifest from "@/lib/romDependency/data/hvsc86-sidromdep-1.manifest.json";

const DATA = path.resolve(__dirname, "../../../src/lib/romDependency/data");

/** The list that ships in the app: HVSC #86, sidflow-data release 1.1.0. */
const shipped = () =>
  validateRomDependencyAssets({
    bin: new Uint8Array(readFileSync(path.join(DATA, manifest.binary.file))),
    manifestText: readFileSync(path.join(DATA, "hvsc86-sidromdep-1.manifest.json"), "utf8"),
  });

describe("shipped SID ROM dependency list", () => {
  it("matches the pin and is the complete HVSC #86 release list", () => {
    const { list, referenceRoms } = shipped();
    expect(list.header).toMatchObject({
      hvscRelease: manifest.hvscRelease,
      incompleteSource: !manifest.complete,
      fileCount: manifest.counts.listedFiles,
      decisionCount: manifest.counts.listedSubtunes,
      listingCeiling: manifest.listingCeiling,
      recommendedMinGrade: manifest.recommendedMinGrade,
    });
    expect(referenceRoms).toEqual(manifest.measuredProfile.referenceRoms);
  });

  it("answers known HVSC tunes with their measured grades", () => {
    const { list } = shipped();
    // BASIC tune: no playback without ROMs, bit-exact with KERNAL+BASIC.
    expect(list.lookup("28d84c56e2f0a052b7ac587946b6f8c0", 1)).toEqual({
      listed: true,
      grades: { sidliteNone: 0, sidliteKernalBasic: 255, residfpNone: 0, residfpKernalBasic: 255 },
    });
    // Giorgio Armani, Merilyn intro (RSID): different music without ROMs, below the skip threshold.
    expect(list.lookup("4e827ff26e87160e173e7473faf120c4", 1).grades).toEqual({
      sidliteNone: 114,
      sidliteKernalBasic: 255,
      residfpNone: 114,
      residfpKernalBasic: 255,
    });
    // Skate or Die tune 23: listed (a lane is at or below the ceiling) but above the skip threshold.
    expect(list.lookup("04ab7cd9e4063c077779d6e60d074ddf", 23)).toEqual({
      listed: true,
      grades: { sidliteNone: 175, sidliteKernalBasic: 255, residfpNone: 201, residfpKernalBasic: 255 },
    });
    // Mach II, Disco Trax 87: unlisted.
    expect(list.lookup("e606e785848c6e778eda16b1f9b35283", 1).listed).toBe(false);
    // DEMOS/A-F/Funky_Drummer.sid: unlisted.
    expect(list.lookup("cfca7f2a6c14fb0e60ff890925dfeffb", 1).listed).toBe(false);
    // Laxity, Sanxion Loader Remix: identical register values without ROMs, so unlisted.
    expect(list.lookup("f0281b3471e0e0917b91f9dc64de1694", 1).listed).toBe(false);
  });
});

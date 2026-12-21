/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { findWasmSourceProblem } from "../../../scripts/check-wasm-source-submodule.mjs";

const VERSION = "1.1.1";
const COMMIT = "f54fbbadeda2b049642e58131703b56f59b51433";
const OTHER_COMMIT = "377b620779a9ec43526f52f082a9846d60f7b638";
const SUBMODULE = "third_party/libsidplayfp-wasm";
const TAG = `refs/tags/v${VERSION}`;
const gitlinkOutput = (commit: string, mode = "160000", stage = 0) => `${mode} ${commit} ${stage}\t${SUBMODULE}\n`;
const tagOutput = `${COMMIT}\t${TAG}\n`;

describe("findWasmSourceProblem", () => {
  it("accepts a gitlink matching the npm release tag commit", () => {
    expect(findWasmSourceProblem(VERSION, gitlinkOutput(COMMIT), tagOutput)).toBeNull();
  });

  it("reports both commits and the release version when the gitlink does not match", () => {
    expect(findWasmSourceProblem(VERSION, gitlinkOutput(OTHER_COMMIT), tagOutput)).toBe(
      `${SUBMODULE} commit ${OTHER_COMMIT} does not match libsidplayfp-wasm release v${VERSION} tag commit ${COMMIT}`,
    );
  });

  it.each(["", gitlinkOutput(COMMIT, "100644"), gitlinkOutput(COMMIT, "160000", 2)])(
    "requires a stage-0 gitlink with mode 160000 (%j)",
    (output) => {
      expect(findWasmSourceProblem(VERSION, output, tagOutput)).toBe(
        `${SUBMODULE} is missing a stage-0 gitlink (mode 160000)`,
      );
    },
  );

  it("reports when the npm release has no corresponding tag yet", () => {
    expect(findWasmSourceProblem(VERSION, gitlinkOutput(COMMIT), "")).toBe(
      `libsidplayfp-wasm release v${VERSION} has no tag yet`,
    );
  });

  it("compares the peeled commit of an annotated tag", () => {
    const annotatedTagOutput = `${OTHER_COMMIT}\t${TAG}\n${COMMIT}\t${TAG}^{}\n`;
    expect(findWasmSourceProblem(VERSION, gitlinkOutput(COMMIT), annotatedTagOutput)).toBeNull();
  });
});

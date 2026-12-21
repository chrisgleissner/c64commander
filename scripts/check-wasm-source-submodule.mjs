#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SUBMODULE = "third_party/libsidplayfp-wasm";
const REPOSITORY = "https://github.com/chrisgleissner/libsidplayfp-wasm";

const readGitlinkCommit = (output) => /^160000 ([0-9a-f]{40}) 0\tthird_party\/libsidplayfp-wasm$/m.exec(output)?.[1];

export const findWasmSourceProblem = (version, gitlinkOutput, tagOutput) => {
  const gitlinkCommit = readGitlinkCommit(gitlinkOutput);
  if (!gitlinkCommit) return `${SUBMODULE} is missing a stage-0 gitlink (mode 160000)`;

  const tagRef = `refs/tags/v${version}`;
  const refs = new Map(
    tagOutput
      .trim()
      .split("\n")
      .map((line) => {
        const [commit, ref] = line.split("\t");
        return [ref, commit];
      }),
  );
  // An annotated tag has a separate object ID and a peeled commit ID.
  const tagCommit = refs.get(`${tagRef}^{}`) ?? refs.get(tagRef);
  if (!tagCommit) return `libsidplayfp-wasm release v${version} has no tag yet`;
  if (gitlinkCommit !== tagCommit) {
    return `${SUBMODULE} commit ${gitlinkCommit} does not match libsidplayfp-wasm release v${version} tag commit ${tagCommit}`;
  }
  return null;
};

const runGit = (root, args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw new Error(`Could not run git ${args.join(" ")} to check the WebAssembly source submodule`, { cause: error });
  }
};

const readLockedVersion = (root) => {
  try {
    const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
    const version = lock.packages?.["node_modules/libsidplayfp-wasm"]?.version;
    if (typeof version !== "string" || !version) throw new Error("Missing dependency version");
    return version;
  } catch (error) {
    throw new Error("Could not read the locked libsidplayfp-wasm version from package-lock.json", { cause: error });
  }
};

const main = () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const version = readLockedVersion(root);
  const gitlinkOutput = runGit(root, ["ls-files", "-s", SUBMODULE]);
  const tagRef = `refs/tags/v${version}`;
  const tagOutput = readGitlinkCommit(gitlinkOutput)
    ? runGit(root, ["ls-remote", REPOSITORY, tagRef, `${tagRef}^{}`])
    : "";
  const problem = findWasmSourceProblem(version, gitlinkOutput, tagOutput);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  console.log(`WebAssembly source submodule matches libsidplayfp-wasm release v${version}: OK.`);
};

const isDirectInvocation = () => {
  const entry = process.argv[1];
  return Boolean(entry) && path.resolve(entry) === fileURLToPath(import.meta.url);
};

if (isDirectInvocation()) main();

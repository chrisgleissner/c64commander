/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { execFileSync } from "node:child_process";

const GH_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

export class ReleaseError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "ReleaseError";
  }
}

export const isReleaseCandidateTag = (tag) => tag.includes("-rc");

export const parseCliArguments = (argv, { flags = [] } = {}) => {
  const parsed = { tag: null, options: {} };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument.startsWith("--")) {
      const name = argument.slice(2);
      if (!flags.includes(name)) {
        throw new ReleaseError(`unknown option: ${argument}`);
      }
      const value = argv[(index += 1)];
      if (value === undefined) {
        throw new ReleaseError(`option ${argument} needs a value`);
      }
      parsed.options[name] = value;
    } else if (parsed.tag === null) {
      parsed.tag = argument;
    } else {
      throw new ReleaseError(`unexpected argument: ${argument}`);
    }
  }
  if (!parsed.tag) {
    throw new ReleaseError("a release tag is required");
  }
  return parsed;
};

export const runGh = (args) => {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GH_MAX_BUFFER_BYTES,
    });
  } catch (error) {
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    throw new ReleaseError(`gh ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`, { cause: error });
  }
};

/*
 * GitHub allows several draft releases for one tag, and the three tag workflows can all try to
 * create the release at about the same time. Every workflow therefore works on the same one: the
 * release with the lowest id.
 */
export const canonicalRelease = (releases) =>
  releases.reduce((lowest, release) => (lowest === null || release.id < lowest.id ? release : lowest), null);

export const listReleasesForTag = (repo, tag, gh = runGh) => {
  const pages = JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`]));
  return pages.flat().filter((release) => release.tag_name === tag);
};

export const requireRepository = (value) => {
  if (!value || !/^[^/\s]+\/[^/\s]+$/.test(value)) {
    throw new ReleaseError(`repository must be owner/name, got "${value ?? ""}"; set GITHUB_REPOSITORY or pass --repo`);
  }
  return value;
};

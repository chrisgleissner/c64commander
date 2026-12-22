#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * Makes sure a draft GitHub release exists for a tag, so that the android, ios and manual
 * workflows can each upload their assets into it. Nothing here publishes a release;
 * publish-when-complete.mjs does that once every asset is present.
 *
 * Usage: node scripts/release/ensure-draft-release.mjs <tag> [--repo owner/name] [--sha commit]
 * The repository and commit default to GITHUB_REPOSITORY and GITHUB_SHA. gh needs GH_TOKEN with
 * contents: write.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ReleaseError,
  canonicalRelease,
  findRelease,
  isReleaseCandidateTag,
  listReleasesForTag,
  parseCliArguments,
  requireRepository,
  runGh,
} from "./github-releases.mjs";

const createDraft = ({ tag, sha, gh }) => {
  const args = ["release", "create", tag, "--target", sha, "--verify-tag", "--draft", "--generate-notes"];
  if (isReleaseCandidateTag(tag)) {
    args.push("--prerelease");
  }
  gh(args);
};

const removeEmptyDuplicateDrafts = ({ repo, tag, keep, gh }) => {
  const duplicates = listReleasesForTag(repo, tag, gh).filter(
    (release) => release.id !== keep.id && release.draft && release.assets.length === 0,
  );
  for (const duplicate of duplicates) {
    console.log(`Removing empty duplicate draft release ${duplicate.id} for ${tag}; keeping ${keep.id}`);
    gh(["api", "--method", "DELETE", `repos/${repo}/releases/${duplicate.id}`]);
  }
};

export const ensureDraftRelease = ({ tag, repo, sha, gh = runGh, sleep }) => {
  const existing = canonicalRelease(listReleasesForTag(repo, tag, gh));
  if (existing) {
    console.log(`Release ${existing.id} already exists for ${tag} (${existing.draft ? "draft" : "published"})`);
    return existing;
  }

  let createError = null;
  try {
    createDraft({ tag, sha, gh });
  } catch (error) {
    createError = error;
  }

  const created = findRelease(repo, tag, { gh, sleep });
  if (!created) {
    const reason = createError ? createError.message : "the releases list does not show the release that was created";
    throw new ReleaseError(`could not create a draft release for ${tag}: ${reason}`, {
      cause: createError ?? undefined,
    });
  }
  if (createError) {
    console.warn(
      `Creating the draft release for ${tag} failed, but release ${created.id} exists now: ${createError.message}`,
    );
  }
  removeEmptyDuplicateDrafts({ repo, tag, keep: created, gh });
  console.log(`Release ${created.id} is ready for ${tag} (${created.draft ? "draft" : "published"})`);
  return created;
};

const isDirectInvocation = () => {
  const entry = process.argv[1];
  return Boolean(entry) && path.resolve(entry) === fileURLToPath(import.meta.url);
};

if (isDirectInvocation()) {
  try {
    const { tag, options } = parseCliArguments(process.argv.slice(2), { flags: ["repo", "sha"] });
    const repo = requireRepository(options.repo ?? process.env.GITHUB_REPOSITORY);
    const sha = options.sha ?? process.env.GITHUB_SHA;
    if (!sha) {
      throw new ReleaseError("a commit is required; set GITHUB_SHA or pass --sha");
    }
    ensureDraftRelease({ tag, repo, sha });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

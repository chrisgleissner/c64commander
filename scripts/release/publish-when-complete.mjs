#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * Publishes the draft GitHub release of a tag once every asset the tag workflows attach is present.
 *
 * The android, ios and manual workflows each upload their own assets into the same draft release
 * and each call this script as their last step. A call that finds assets still missing prints them
 * and exits 0. The workflow that attaches the last asset finds nothing missing and publishes. Calls
 * that overlap are harmless: publishing a release that is already published changes nothing.
 *
 * Required assets, for a tag:
 *   - for every variant in repo.publish_defaults.release (or --variants):
 *       <basename>-<tag>-android.apk, <basename>-<tag>-android-next-prev.apk and
 *       <basename>-android-version.txt, plus <basename>-<tag>-android-play.aab when the variant publishes to Google Play;
 *   - <basename>-<tag>-ios.ipa for the default variant, when it declares an iOS platform;
 *   - c64commander-<tag>-manual.pdf when manual.yaml runs for the tag.
 *
 * Usage: node scripts/release/publish-when-complete.mjs <tag> [--repo owner/name] [--variants a,b]
 * gh needs GH_TOKEN with contents: write.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_VARIANTS_PATH, parseVariantSource } from "../generate-variant.mjs";
import {
  ReleaseError,
  findRelease,
  isReleaseCandidateTag,
  parseCliArguments,
  requireRepository,
  runGh,
} from "./github-releases.mjs";

export const MANUAL_BASENAME = "c64commander";

/* The tag filter of .github/workflows/manual.yaml; tests/unit/scripts/publishWhenComplete.test.ts keeps them equal. */
export const MANUAL_TAG_GLOBS = ["[0-9]+.[0-9]+.[0-9]+", "[0-9]+.[0-9]+.[0-9]+-rc[0-9]+"];

const globToRegExp = (glob) => {
  if (!/^[0-9A-Za-z.\-[\]+]+$/.test(glob)) {
    throw new ReleaseError(`unsupported tag glob "${glob}"`);
  }
  return new RegExp(`^${glob.replace(/\./g, "\\.")}$`);
};

export const manualRunsForTag = (tag) => MANUAL_TAG_GLOBS.some((glob) => globToRegExp(glob).test(tag));

export const requiredReleaseAssets = ({ tag, variants, iosBasename = null, manualBasename = MANUAL_BASENAME }) => {
  const required = [];
  for (const variant of variants) {
    const prefix = `${variant.exportedFileBasename}-${tag}`;
    required.push(
      `${prefix}-android.apk`,
      `${prefix}-android-next-prev.apk`,
      `${variant.exportedFileBasename}-android-version.txt`,
    );
    if (variant.publishToGooglePlay) {
      required.push(`${prefix}-android-play.aab`);
    }
  }
  if (iosBasename) {
    required.push(`${iosBasename}-${tag}-ios.ipa`);
  }
  if (manualBasename && manualRunsForTag(tag)) {
    required.push(`${manualBasename}-${tag}-manual.pdf`);
  }
  return required;
};

export const missingReleaseAssets = ({
  tag,
  variants,
  assets,
  iosBasename = null,
  manualBasename = MANUAL_BASENAME,
}) => {
  const present = new Set(assets);
  return requiredReleaseAssets({ tag, variants, iosBasename, manualBasename }).filter((name) => !present.has(name));
};

export const resolveRequirements = ({ config, variantIds }) => {
  const ids = variantIds && variantIds.length > 0 ? variantIds : config.repo.publishDefaults.release;
  const variants = ids.map((id) => {
    const variant = config.variants[id];
    if (!variant) {
      throw new ReleaseError(`unknown release variant "${id}"`);
    }
    return variant;
  });
  const defaultVariant = config.variants[config.repo.defaultVariant];
  return { variants, iosBasename: defaultVariant?.platform?.ios ? defaultVariant.exportedFileBasename : null };
};

export const publishWhenComplete = ({ tag, repo, requirements, gh = runGh, sleep }) => {
  const listed = findRelease(repo, tag, { gh, sleep });
  if (!listed) {
    throw new ReleaseError(`no release found for ${tag} in ${repo}; nothing to publish`);
  }
  /* The list can also show an older set of assets; a release read by its id does not. */
  const release = JSON.parse(gh(["api", `repos/${repo}/releases/${listed.id}`]));
  if (!release.draft) {
    console.log(`Release ${tag} is already published; nothing to do`);
    return "already-published";
  }

  const assets = release.assets.filter((asset) => asset.state === "uploaded").map((asset) => asset.name);
  const missing = missingReleaseAssets({ tag, assets, ...requirements });
  if (missing.length > 0) {
    console.log(`Release ${tag} stays a draft; still missing ${missing.length} asset(s):`);
    missing.forEach((name) => console.log(`  - ${name}`));
    return "incomplete";
  }

  const prerelease = isReleaseCandidateTag(tag);
  gh([
    "api",
    "--method",
    "PATCH",
    `repos/${repo}/releases/${release.id}`,
    "-F",
    "draft=false",
    "-F",
    `prerelease=${prerelease}`,
  ]);
  console.log(`Published ${prerelease ? "prerelease" : "release"} ${tag}; all ${assets.length} asset(s) are attached`);
  return "published";
};

const isDirectInvocation = () => {
  const entry = process.argv[1];
  return Boolean(entry) && path.resolve(entry) === fileURLToPath(import.meta.url);
};

if (isDirectInvocation()) {
  try {
    const { tag, options } = parseCliArguments(process.argv.slice(2), { flags: ["repo", "variants"] });
    const repo = requireRepository(options.repo ?? process.env.GITHUB_REPOSITORY);
    const config = parseVariantSource(fs.readFileSync(DEFAULT_VARIANTS_PATH, "utf8"));
    const variantIds = (options.variants ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    publishWhenComplete({ tag, repo, requirements: resolveRequirements({ config, variantIds }) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/*
 * Static check of the repository properties that reproducible, Google-free builds and store listings need.
 * It reads files only; it does not build anything.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GRADLE_FILES = [
  "android/build.gradle",
  "android/app/build.gradle",
  "android/settings.gradle",
  "android/next-prev/build.gradle",
  "android/app/capacitor.build.gradle",
];

export const PROPRIETARY_PATTERNS = [
  "com.google.gms",
  "google-services",
  "com.google.firebase",
  "firebase-",
  "crashlytics",
  "com.google.android.gms",
];

export const THIRD_PARTY_REPOSITORIES = ["jitpack.io"];

export const WRAPPER_PROPERTIES = "android/gradle/wrapper/gradle-wrapper.properties";
export const APP_GRADLE = "android/app/build.gradle";
export const PUBLISHED_APP_GRADLES = [APP_GRADLE, "android/next-prev/build.gradle"];
export const SEVENZIP_SCRIPT = "android/scripts/build-upstream-7zip.sh";
export const FASTLANE_DIR = "fastlane/metadata/android/en-US";

export const LIMITS = {
  titleChars: 50,
  shortDescriptionChars: 80,
  fullDescriptionChars: 4000,
  changelogChars: 500,
  iconPx: [512, 512],
  featureGraphicPx: [1024, 500],
  minPhoneScreenshots: 2,
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isCommentLine = (line) => {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
};

const findLinesContaining = (content, patterns) => {
  const hits = [];
  content.split("\n").forEach((line, index) => {
    if (isCommentLine(line)) return;
    const pattern = patterns.find((candidate) => line.includes(candidate));
    if (pattern) hits.push({ line: index + 1, pattern });
  });
  return hits;
};

export const findProprietaryReferences = (files) =>
  files.flatMap(({ file, content }) =>
    findLinesContaining(content, PROPRIETARY_PATTERNS).map(
      ({ line, pattern }) =>
        `${file}:${line} references ${pattern}; reproducible, Google-free builds require no Google Play Services, Firebase or other proprietary build dependencies`,
    ),
  );

export const findThirdPartyRepositories = (files) =>
  files.flatMap(({ file, content }) =>
    findLinesContaining(content, THIRD_PARTY_REPOSITORIES).map(
      ({ line, pattern }) =>
        `${file}:${line} references ${pattern}; reproducible builds require standard Maven repositories only, so an unneeded third-party repository is not allowed`,
    ),
  );

export const findWrapperChecksumProblems = (content, file = WRAPPER_PROPERTIES) => {
  if (content === null)
    return [`${file} is missing; reproducible builds verify the Gradle distribution through its checksum`];
  const match = /^distributionSha256Sum=(.*)$/m.exec(content);
  if (!match) {
    return [`${file} has no distributionSha256Sum; reproducible builds require a pinned Gradle distribution checksum`];
  }
  if (!/^[0-9a-fA-F]{64}$/.test(match[1].trim())) {
    return [`${file} has a distributionSha256Sum that is not 64 hex digits; the Gradle download cannot be verified`];
  }
  return [];
};

export const findSigningProblems = (content, file = APP_GRADLE) => {
  if (content === null)
    return [`${file} is missing; an external builder that signs the release itself needs this file`];
  const problems = [];
  if (!content.includes("project.hasProperty('unsignedRelease')")) {
    problems.push(
      `${file} does not read project.hasProperty('unsignedRelease'); an external builder must be able to build an unsigned release and sign it with its own key`,
    );
  }
  if (!content.includes("signingConfig = unsignedRelease ? null : signingConfigs.release")) {
    problems.push(
      `${file} does not tie the release signingConfig to unsignedRelease; the release must stay signed by default and unsigned only on request`,
    );
  }
  return problems;
};

export const findDependencyMetadataProblems = (content, file) => {
  if (content === null) return [`${file} is missing; it must keep dependency metadata out of the APK`];
  if (!/^\s*includeInApk = false$/m.test(content)) {
    return [
      `${file} does not set dependenciesInfo.includeInApk = false; the Android Gradle Plugin would add a dependency list, encrypted for Google Play, to the APK Signing Block`,
    ];
  }
  return [];
};

export const findRarProblems = (content, file = SEVENZIP_SCRIPT) => {
  if (content === null) return [`${file} is missing; the native 7-Zip build must exclude the unRAR code`];
  if (!content.includes("DISABLE_RAR=1")) {
    return [
      `${file} does not set DISABLE_RAR=1; Google-free, fully open-source builds require excluding the non-free unRAR license in the 7-Zip sources`,
    ];
  }
  return [];
};

export const readPngSize = (buffer) => {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};

const charCount = (text) => [...text].length;

const findTextProblems = (dir, name, { maxChars, mustNotEndWithPeriod = false, store }) => {
  const file = `${dir}/${name}`;
  const text = readOptionalText(store, name);
  if (text === null) return [`${file} is missing; store metadata requires it for the app page`];
  const trimmed = text.trim();
  const problems = [];
  if (trimmed.length === 0) problems.push(`${file} is empty; store metadata requires it for the app page`);
  if (charCount(trimmed) > maxChars) {
    problems.push(
      `${file} has ${charCount(trimmed)} characters, over the limit of ${maxChars} that store metadata enforces`,
    );
  }
  if (mustNotEndWithPeriod && trimmed.endsWith(".")) {
    problems.push(`${file} ends with a period; the store metadata style guide forbids it in the short description`);
  }
  return problems;
};

const readOptionalText = (store, relativePath) => {
  const full = path.join(store, relativePath);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
};

const findImageProblems = (dir, store, name, [width, height]) => {
  const relative = `images/${name}`;
  const file = `${dir}/${relative}`;
  const full = path.join(store, relative);
  if (!existsSync(full)) return [`${file} is missing; store metadata requires it for the app page`];
  const size = readPngSize(readFileSync(full));
  if (size === null) return [`${file} is not a PNG; store metadata requires a readable PNG graphic`];
  if (size.width !== width || size.height !== height) {
    return [
      `${file} is ${size.width}x${size.height}, not ${width}x${height}; store metadata requires exactly this size`,
    ];
  }
  return [];
};

export const findFastlaneProblems = (store, dir = FASTLANE_DIR) => {
  const problems = [
    ...findTextProblems(dir, "title.txt", { maxChars: LIMITS.titleChars, store }),
    ...findTextProblems(dir, "short_description.txt", {
      maxChars: LIMITS.shortDescriptionChars,
      mustNotEndWithPeriod: true,
      store,
    }),
    ...findTextProblems(dir, "full_description.txt", { maxChars: LIMITS.fullDescriptionChars, store }),
    ...findTextProblems(dir, "changelogs/default.txt", { maxChars: LIMITS.changelogChars, store }),
    ...findImageProblems(dir, store, "icon.png", LIMITS.iconPx),
    ...findImageProblems(dir, store, "featureGraphic.png", LIMITS.featureGraphicPx),
  ];

  const screenshotsDir = path.join(store, "images/phoneScreenshots");
  const screenshots = existsSync(screenshotsDir)
    ? readdirSync(screenshotsDir).filter((name) => name.endsWith(".png"))
    : [];
  if (screenshots.length < LIMITS.minPhoneScreenshots) {
    problems.push(
      `${dir}/images/phoneScreenshots has ${screenshots.length} PNG files, fewer than ${LIMITS.minPhoneScreenshots}; store metadata requires at least that many to show the app`,
    );
  }
  return problems;
};

const readIfPresent = (root, relativePath) => {
  const full = path.join(root, relativePath);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
};

export const collectProblems = (root) => {
  const gradleFiles = GRADLE_FILES.map((file) => ({ file, content: readIfPresent(root, file) })).filter(
    ({ content }) => content !== null,
  );
  return [
    ...findProprietaryReferences(gradleFiles),
    ...findThirdPartyRepositories(gradleFiles),
    ...findWrapperChecksumProblems(readIfPresent(root, WRAPPER_PROPERTIES)),
    ...findSigningProblems(readIfPresent(root, APP_GRADLE)),
    ...PUBLISHED_APP_GRADLES.flatMap((file) => findDependencyMetadataProblems(readIfPresent(root, file), file)),
    ...findRarProblems(readIfPresent(root, SEVENZIP_SCRIPT)),
    ...findFastlaneProblems(path.join(root, FASTLANE_DIR)),
  ];
};

const main = () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const problems = collectProblems(root);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log("Release hygiene: Gradle files, wrapper checksum, signing, 7-Zip build and Fastlane metadata OK.");
};

const isDirectInvocation = () => {
  const entry = process.argv[1];
  return Boolean(entry) && path.resolve(entry) === fileURLToPath(import.meta.url);
};

if (isDirectInvocation()) main();

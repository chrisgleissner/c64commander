/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PUBLISHED_APP_GRADLES,
  collectProblems,
  findDependencyMetadataProblems,
  findFastlaneProblems,
  findProprietaryReferences,
  findRarProblems,
  findSigningProblems,
  findThirdPartyRepositories,
  findWrapperChecksumProblems,
  readPngSize,
} from "../../../scripts/check-release-hygiene.mjs";

const RELEASE_LINE = "signingConfig = unsignedRelease ? null : signingConfigs.release";
const UNSIGNED_FLAG = "def unsignedRelease = project.hasProperty('unsignedRelease')";
const SHA = "4f2135b741f272acc88c168a52202a0a63fceee0cd61ee753da79694cd2b1e4b";

const pngBytes = (width: number, height: number) => {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
};

describe("findProprietaryReferences", () => {
  it("accepts a Gradle file without proprietary references", () => {
    const files = [{ file: "android/build.gradle", content: "classpath 'com.android.tools.build:gradle:8.7.0'" }];
    expect(findProprietaryReferences(files)).toEqual([]);
  });

  it.each([
    "com.google.gms",
    "google-services",
    "com.google.firebase",
    "firebase-",
    "crashlytics",
    "com.google.android.gms",
  ])("reports %s with file, line and the reason", (pattern) => {
    const content = `plugins {\n    id 'x'\n    implementation '${pattern}:thing:1.0'\n}`;
    const problems = findProprietaryReferences([{ file: "android/app/build.gradle", content }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`android/app/build.gradle:3 references ${pattern}`);
    expect(problems[0]).toContain("reproducible, Google-free builds require");
  });

  it("ignores lines that are comments", () => {
    const content = [
      "// classpath 'com.google.gms:google-services:4.6.0'",
      " * firebase-bom",
      "/* crashlytics */",
    ].join("\n");
    expect(findProprietaryReferences([{ file: "android/build.gradle", content }])).toEqual([]);
  });
});

describe("findThirdPartyRepositories", () => {
  it("accepts Gradle files that use only the standard repositories", () => {
    const files = [{ file: "android/build.gradle", content: "google()\nmavenCentral()" }];
    expect(findThirdPartyRepositories(files)).toEqual([]);
  });

  it("reports jitpack.io with its line number", () => {
    const content = "repositories {\n    maven { url 'https://jitpack.io' }\n}";
    const problems = findThirdPartyRepositories([{ file: "android/build.gradle", content }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("android/build.gradle:2 references jitpack.io");
  });

  it("ignores a commented jitpack.io line", () => {
    const files = [{ file: "android/build.gradle", content: "// maven { url 'https://jitpack.io' }" }];
    expect(findThirdPartyRepositories(files)).toEqual([]);
  });
});

describe("findWrapperChecksumProblems", () => {
  it("accepts a 64 digit hex checksum", () => {
    expect(findWrapperChecksumProblems(`distributionUrl=x\ndistributionSha256Sum=${SHA}\n`)).toEqual([]);
  });

  it("reports a missing checksum line", () => {
    const [problem] = findWrapperChecksumProblems("distributionUrl=x\n");
    expect(problem).toContain("no distributionSha256Sum");
  });

  it("reports a checksum that is not 64 hex digits", () => {
    const [problem] = findWrapperChecksumProblems(`distributionSha256Sum=${SHA.slice(1)}\n`);
    expect(problem).toContain("not 64 hex digits");
    const [nonHex] = findWrapperChecksumProblems(`distributionSha256Sum=${"g".repeat(64)}\n`);
    expect(nonHex).toContain("not 64 hex digits");
  });

  it("reports a missing wrapper file", () => {
    expect(findWrapperChecksumProblems(null)[0]).toContain("is missing");
  });
});

describe("findSigningProblems", () => {
  it("accepts the opt-out unsigned release wiring", () => {
    expect(findSigningProblems(`${UNSIGNED_FLAG}\nrelease {\n    ${RELEASE_LINE}\n}`)).toEqual([]);
  });

  it("reports a build file without the unsignedRelease property", () => {
    const problems = findSigningProblems(`release {\n    ${RELEASE_LINE}\n}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("project.hasProperty('unsignedRelease')");
  });

  it("reports a release type that always signs", () => {
    const problems = findSigningProblems(`${UNSIGNED_FLAG}\nrelease {\n    signingConfig = signingConfigs.release\n}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("release signingConfig");
  });

  it("reports a missing build file", () => {
    expect(findSigningProblems(null)[0]).toContain("is missing");
  });
});

describe("findDependencyMetadataProblems", () => {
  const file = "android/app/build.gradle";

  it("accepts a build file that keeps dependency metadata out of the APK", () => {
    const content = "dependenciesInfo {\n        includeInApk = false\n    }";
    expect(findDependencyMetadataProblems(content, file)).toEqual([]);
  });

  it.each([
    ["leaves the default", "android {\n}"],
    ["turns it on", "dependenciesInfo {\n    includeInApk = true\n}"],
    ["only mentions it in a comment", "    // includeInApk = false"],
  ])("reports a build file that %s", (_, content) => {
    const problems = findDependencyMetadataProblems(content, file);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("dependenciesInfo.includeInApk = false");
  });

  it("holds for both APKs that a release publishes", () => {
    for (const gradleFile of PUBLISHED_APP_GRADLES) {
      expect(findDependencyMetadataProblems(readFileSync(gradleFile, "utf8"), gradleFile)).toEqual([]);
    }
  });
});

describe("findRarProblems", () => {
  it("accepts a 7-Zip build script that disables RAR", () => {
    expect(findRarProblems("make \\\n    DISABLE_RAR=1 \\\n    all")).toEqual([]);
  });

  it("reports a 7-Zip build script that keeps the unRAR code", () => {
    const [problem] = findRarProblems("make all");
    expect(problem).toContain("DISABLE_RAR=1");
    expect(problem).toContain("unRAR");
  });

  it("reports a missing script", () => {
    expect(findRarProblems(null)[0]).toContain("is missing");
  });
});

describe("readPngSize", () => {
  it("reads width and height big-endian from the IHDR chunk", () => {
    expect(readPngSize(pngBytes(1024, 500))).toEqual({ width: 1024, height: 500 });
  });

  it("returns null for data that is not a PNG", () => {
    expect(readPngSize(Buffer.from("not a png at all, but long enough to hold an IHDR header"))).toBeNull();
    expect(readPngSize(Buffer.alloc(4))).toBeNull();
  });
});

describe("findFastlaneProblems", () => {
  let root: string;

  const write = (relative: string, content: string | Buffer) => {
    const full = path.join(root, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  const writeValidMetadata = () => {
    write("title.txt", "C64 Commander\n");
    write("short_description.txt", "Control your C64 Ultimate\n");
    write("full_description.txt", "A long description.\n");
    write("changelogs/default.txt", "Fixes.\n");
    write("images/icon.png", pngBytes(512, 512));
    write("images/featureGraphic.png", pngBytes(1024, 500));
    write("images/phoneScreenshots/1.png", pngBytes(1080, 1920));
    write("images/phoneScreenshots/2.png", pngBytes(1080, 1920));
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "release-hygiene-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("accepts complete metadata within every limit", () => {
    writeValidMetadata();
    expect(findFastlaneProblems(root)).toEqual([]);
  });

  it("reports every required file when the directory is empty", () => {
    const problems = findFastlaneProblems(root);
    expect(problems).toHaveLength(7);
    expect(problems.join("\n")).toContain("title.txt is missing");
    expect(problems.join("\n")).toContain("changelogs/default.txt is missing");
    expect(problems.join("\n")).toContain("images/icon.png is missing");
    expect(problems.join("\n")).toContain("phoneScreenshots has 0 PNG files");
  });

  it("accepts a title of exactly 50 characters and rejects 51", () => {
    writeValidMetadata();
    write("title.txt", `${"a".repeat(50)}\n`);
    expect(findFastlaneProblems(root)).toEqual([]);
    write("title.txt", "a".repeat(51));
    expect(findFastlaneProblems(root)[0]).toContain("title.txt has 51 characters, over the limit of 50");
  });

  it("counts characters rather than UTF-16 code units", () => {
    writeValidMetadata();
    write("title.txt", "\u{1F600}".repeat(50));
    expect(findFastlaneProblems(root)).toEqual([]);
  });

  it("rejects a short description over 80 characters", () => {
    writeValidMetadata();
    write("short_description.txt", "a".repeat(81));
    expect(findFastlaneProblems(root)[0]).toContain("short_description.txt has 81 characters");
  });

  it("rejects a short description that ends with a period", () => {
    writeValidMetadata();
    write("short_description.txt", "Control your C64 Ultimate.\n");
    expect(findFastlaneProblems(root)[0]).toContain("short_description.txt ends with a period");
  });

  it("rejects a full description over 4000 characters", () => {
    writeValidMetadata();
    write("full_description.txt", "a".repeat(4001));
    expect(findFastlaneProblems(root)[0]).toContain("full_description.txt has 4001 characters");
    write("full_description.txt", "a".repeat(4000));
    expect(findFastlaneProblems(root)).toEqual([]);
  });

  it("rejects a changelog over 500 characters", () => {
    writeValidMetadata();
    write("changelogs/default.txt", "a".repeat(501));
    expect(findFastlaneProblems(root)[0]).toContain("changelogs/default.txt has 501 characters");
  });

  it("rejects an icon that is not 512x512", () => {
    writeValidMetadata();
    write("images/icon.png", pngBytes(192, 192));
    expect(findFastlaneProblems(root)[0]).toContain("images/icon.png is 192x192, not 512x512");
  });

  it("rejects a feature graphic that is not 1024x500", () => {
    writeValidMetadata();
    write("images/featureGraphic.png", pngBytes(1024, 512));
    expect(findFastlaneProblems(root)[0]).toContain("images/featureGraphic.png is 1024x512, not 1024x500");
  });

  it("rejects an icon file that is not a PNG", () => {
    writeValidMetadata();
    write("images/icon.png", "plain text, not an image, padded to be longer than a PNG header");
    expect(findFastlaneProblems(root)[0]).toContain("images/icon.png is not a PNG");
  });

  it("requires at least two phone screenshots and ignores other file types", () => {
    writeValidMetadata();
    rmSync(path.join(root, "images/phoneScreenshots/2.png"));
    write("images/phoneScreenshots/notes.txt", "x");
    expect(findFastlaneProblems(root)[0]).toContain("phoneScreenshots has 1 PNG files, fewer than 2");
  });
});

describe("collectProblems", () => {
  it("runs every check against a repository layout and skips absent Gradle files", () => {
    const root = mkdtempSync(path.join(tmpdir(), "release-hygiene-root-"));
    try {
      const write = (relative: string, content: string) => {
        const full = path.join(root, relative);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, content);
      };
      write("android/build.gradle", "classpath 'com.google.gms:google-services:4.6.0'\n");
      write("android/app/build.gradle", `${UNSIGNED_FLAG}\n${RELEASE_LINE}\n`);
      write("android/gradle/wrapper/gradle-wrapper.properties", `distributionSha256Sum=${SHA}\n`);
      write("android/scripts/build-upstream-7zip.sh", "DISABLE_RAR=1\n");

      const problems = collectProblems(root);
      expect(
        problems.filter((problem: string) => problem.startsWith("android/build.gradle:1 references com.google.gms")),
      ).toHaveLength(1);
      expect(problems.some((problem: string) => problem.includes("android/settings.gradle"))).toBe(false);
      expect(problems.some((problem: string) => problem.includes("title.txt is missing"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

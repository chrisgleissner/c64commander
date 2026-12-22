/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(path.resolve(process.cwd(), relative), "utf8");
const buildGradle = read("android/app/build.gradle");
const PINNED = /^def pinnedNdkVersion = "(.+)"$/m.exec(buildGradle)?.[1] ?? "";
const RUNNER_DEFAULT = "27.3.13750724";

describe("select-ndk.sh", () => {
  let root: string;

  const ndk = (name: string, revision: string) => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "source.properties"), `Pkg.Desc = Android NDK\nPkg.Revision = ${revision}\n`);
    return dir;
  };
  const select = (...candidates: string[]) =>
    spawnSync("bash", ["android/scripts/select-ndk.sh", PINNED, ...candidates], { encoding: "utf8" });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "select ndk-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("passes over the build machine's preferred NDK when it is not the pinned version", () => {
    const pinned = ndk("pinned", PINNED);
    const result = select(ndk("preferred", RUNNER_DEFAULT), pinned);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${pinned}\n`);
  });

  it("fails and names every rejected directory when the pinned version is not installed", () => {
    const result = select(ndk("preferred", RUNNER_DEFAULT), path.join(root, "absent"));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Android NDK ${PINNED} is required`);
    expect(result.stderr).toContain(`preferred: ${RUNNER_DEFAULT}`);
    expect(result.stderr).toContain("absent: no NDK found");
  });

  it("does not accept a version that only starts with the pinned one", () => {
    expect(select(ndk("longer", `${PINNED}-beta1`)).status).toBe(1);
  });
});

describe("native library builds", () => {
  it("take the NDK from select-ndk.sh in both native tasks", () => {
    expect(buildGradle).toContain('def selectNdkScript = rootProject.file("scripts/select-ndk.sh")');
    expect(buildGradle).toContain("['bash', selectNdkScript.absolutePath, pinnedNdkVersion, *candidates].execute()");
    expect(buildGradle.match(/def ndkDir = resolvePinnedNdkDir\(\)/g)).toHaveLength(2);
    expect(buildGradle.match(/inputs\.file\(selectNdkScript\)/g)).toHaveLength(2);
  });

  it("package the libraries as built, whichever NDKs the machine has", () => {
    expect(buildGradle).toMatch(/jniLibs \{[^}]*keepDebugSymbols \+= \["\*\*\/\*\.so"\]/);
  });
});

describe("CI jobs that build the native libraries", () => {
  type Job = { steps?: { run?: string }[] };
  const GRADLE_BUILD = /\.\/gradlew |npm run android:apk|build-android-apks\.mjs/;
  const jobs = readdirSync(path.resolve(process.cwd(), ".github/workflows"))
    .filter((file) => file.endsWith(".yaml"))
    .flatMap((file) =>
      Object.entries((yaml.load(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs).map(
        ([name, job]) => ({ id: `${file}/${name}`, runs: (job.steps ?? []).map((step) => step.run ?? "") }),
      ),
    )
    .filter(({ runs }) => runs.some((run) => GRADLE_BUILD.test(run)));

  it("include the release packaging job", () => {
    expect(jobs.map(({ id }) => id)).toContain("android.yaml/android-packaging");
  });

  it.each(jobs)("$id installs the pinned NDK before its first Gradle command", ({ runs }) => {
    const install = runs.findIndex((run) => run.includes("scripts/install-android-ndk.sh"));
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(runs.findIndex((run) => GRADLE_BUILD.test(run)));
  });
});

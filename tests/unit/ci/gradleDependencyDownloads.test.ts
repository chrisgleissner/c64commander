import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

type Job = { steps?: { run?: string; uses?: string; with?: Record<string, unknown> }[] };
type Workflow = { env?: Record<string, string>; jobs: Record<string, Job> };

const WORKFLOW_DIR = path.join(process.cwd(), ".github/workflows");
const MIRROR_SCRIPT = ".github/gradle/maven-central-mirror.init.gradle";
const GRADLE_COMMAND = /\.\/gradlew |npm run android:apk|build-android-apks\.mjs/;

const readWorkflow = (file: string) => yaml.load(readFileSync(path.join(WORKFLOW_DIR, file), "utf8")) as Workflow;
const runsOf = (job: Job) => (job.steps ?? []).map((step) => step.run ?? "");

const gradleJobs = readdirSync(WORKFLOW_DIR)
  .filter((file) => file.endsWith(".yaml"))
  .flatMap((file) => Object.entries(readWorkflow(file).jobs).map(([name, job]) => ({ id: `${file}/${name}`, job })))
  .filter(({ job }) => runsOf(job).some((run) => GRADLE_COMMAND.test(run)));

describe("Gradle dependency downloads in CI", () => {
  it("finds the jobs that run Gradle", () => {
    expect(gradleJobs.map(({ id }) => id).sort()).toEqual([
      "android.yaml/android-maestro",
      "android.yaml/android-packaging",
      "android.yaml/android-tests",
      "waydroid-smoke.yaml/waydroid-smoke",
    ]);
  });

  it.each(gradleJobs)("$id installs the Maven Central mirror before its first Gradle command", ({ job }) => {
    const runs = runsOf(job);
    const installsMirror = runs.findIndex((run) => run.includes("~/.gradle/init.d") && run.includes(MIRROR_SCRIPT));

    expect(installsMirror).toBeGreaterThanOrEqual(0);
    expect(installsMirror).toBeLessThan(runs.findIndex((run) => GRADLE_COMMAND.test(run)));
    expect(existsSync(path.join(process.cwd(), MIRROR_SCRIPT))).toBe(true);
  });

  it("assembles every module in the job that saves the Gradle cache packaging restores", () => {
    const runs = runsOf(readWorkflow("android.yaml").jobs["android-tests"]);

    expect(runs.some((run) => /\.\/gradlew assembleDebug\b/.test(run))).toBe(true);
  });

  it("retries for at least a minute through the property names that Gradle reads", () => {
    const options = readWorkflow("android.yaml").env?.GRADLE_OPTS ?? "";
    const attempts = Number(options.match(/-Dorg\.gradle\.internal\.repository\.max\.tentatives=(\d+)/)?.[1]);
    const initialBackoffMs = Number(options.match(/-Dorg\.gradle\.internal\.repository\.initial\.backoff=(\d+)/)?.[1]);

    expect(initialBackoffMs * (2 ** (attempts - 1) - 1)).toBeGreaterThanOrEqual(60_000);
  });
});

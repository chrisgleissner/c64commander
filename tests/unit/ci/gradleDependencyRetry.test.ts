import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

const workflow = yaml.load(readFileSync(path.join(process.cwd(), ".github/workflows/android.yaml"), "utf8")) as {
  env?: Record<string, string>;
};

const gradleOption = (name: string) =>
  Number(workflow.env?.GRADLE_OPTS?.match(new RegExp(`-D${name.replace(/\./g, "\\.")}=(\\d+)`))?.[1]);

describe("Gradle dependency downloads in the android workflow", () => {
  it("retry long enough to outlast a rate-limiting repository", () => {
    const attempts = gradleOption("org.gradle.internal.repository.max.retries");
    const initialBackoffMs = gradleOption("org.gradle.internal.repository.initial.backoff");
    const totalWaitMs = initialBackoffMs * (2 ** (attempts - 1) - 1);

    expect(totalWaitMs).toBeGreaterThanOrEqual(60_000);
  });
});

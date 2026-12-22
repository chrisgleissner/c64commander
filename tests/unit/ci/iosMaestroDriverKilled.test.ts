import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";

describe("iOS Maestro driver stopped by iOS", () => {
  /**
   * In run 51155780199 iOS stopped the Maestro driver 4 s into the flow because it had started too
   * slowly. The app was never launched, and the job failed after one of two attempts.
   */
  it("runs the flow again only when iOS stopped the driver, and keeps Maestro's log of every attempt", () => {
    const harness = path.resolve(process.cwd(), "tests", "unit", "ci", "ios_maestro_driver_killed.test.sh");
    const result = spawnSync("bash", [harness], { encoding: "utf8" });

    expect(result.stdout, result.stderr).toContain("Failed: 0");
    expect(result.stdout).toContain("Passed: 4");
    expect(result.status).toBe(0);
  }, 180_000);
});

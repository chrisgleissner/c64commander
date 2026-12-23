import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";

describe("iOS Maestro web view warm-up", () => {
  /**
   * In run 51074534547 the page needed 218 s to load on a simulator that had not shown a web view
   * before. The smoke flow gave up on a blank page 28 s before the app appeared. In run 51199045417
   * the app's process started only 607 s after the launch, because the simulator was still busy
   * starting another app.
   */
  it("starts the first flow only after the app's page has loaded at normal speed", () => {
    const harness = path.resolve(process.cwd(), "tests", "unit", "ci", "ios_maestro_web_view_warm_up.test.sh");
    const result = spawnSync("bash", [harness], { encoding: "utf8" });

    expect(result.stdout, result.stderr).toContain("Failed: 0");
    expect(result.stdout).toContain("Passed: 6");
    expect(result.status).toBe(0);
  }, 180_000);
});

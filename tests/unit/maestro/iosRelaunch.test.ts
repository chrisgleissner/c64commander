import { loadAll } from "js-yaml";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Run 50931216554 failed with "App crashed or stopped while executing flow". The flow launched the
 * app and then ran a subflow that stops and launches it again. The second stop took 4.8 s to end the
 * process, and the launch in between returned the process that was already being stopped.
 */

type Step = string | Record<string, unknown>;

const maestroRoot = path.resolve(process.cwd(), ".maestro");

const stepsOf = (file: string): Step[] => (loadAll(readFileSync(file, "utf8")) as unknown[]).at(-1) as Step[];

const isLaunch = (step: Step): boolean =>
  step === "launchApp" || (typeof step === "object" && step !== null && "launchApp" in step);

const subflowOf = (step: Step, file: string): string | null => {
  const target = typeof step === "object" && step !== null ? step.runFlow : undefined;
  return typeof target === "string" ? path.resolve(path.dirname(file), target) : null;
};

const beginsWithLaunch = (file: string): boolean => {
  const first = stepsOf(file).find((step) => !(typeof step === "object" && step !== null && "pressKey" in step));
  if (first === undefined) return false;
  const subflow = subflowOf(first, file);
  return isLaunch(first) || (subflow !== null && beginsWithLaunch(subflow));
};

const launchesTwiceInARow = (file: string): boolean =>
  stepsOf(file).some((step, index, steps) => {
    const next = steps[index + 1];
    if (!isLaunch(step) || next === undefined) return false;
    const subflow = subflowOf(next, file);
    return isLaunch(next) || (subflow !== null && beginsWithLaunch(subflow));
  });

const iosFlows = readdirSync(maestroRoot)
  .filter((name) => /^ios-.*\.yaml$/.test(name))
  .map((name) => path.join(maestroRoot, name));

describe("iOS Maestro relaunch", () => {
  it("never launches the app immediately before a subflow that stops and launches it again", () => {
    expect(iosFlows.length).toBeGreaterThan(0);
    expect(iosFlows.filter(launchesTwiceInARow).map((file) => path.basename(file))).toEqual([]);
  });

  it.each(["ios-secure-storage-persist.yaml", "ios-config-persistence.yaml"])("%s still restarts the app", (name) => {
    const file = path.join(maestroRoot, name);
    const launchingSubflows = stepsOf(file)
      .map((step) => subflowOf(step, file))
      .filter((subflow) => subflow !== null && beginsWithLaunch(subflow));
    expect(launchingSubflows).toHaveLength(2);
  });

  it("detects a planted double launch through a nested subflow", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ios-relaunch-"));
    try {
      const write = (name: string, steps: string) => writeFileSync(path.join(dir, name), `appId: x\n---\n${steps}\n`);
      write("inner.yaml", "- pressKey: Home\n- launchApp:\n    stopApp: true");
      write("outer.yaml", "- runFlow: inner.yaml");
      write("flow.yaml", "- launchApp\n- runFlow: outer.yaml");
      expect(launchesTwiceInARow(path.join(dir, "flow.yaml"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

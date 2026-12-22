import { loadAll } from "js-yaml";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Run 50919657045 failed because the only tap on the Settings tab was held for 179 ms on a slow
 * runner. WebKit did not treat it as a tap, so the app stayed on Home until the wait timed out.
 */

type Command = string | Record<string, unknown>;

const maestroRoot = path.resolve(process.cwd(), ".maestro");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const tapsTabBar = (command: Command): boolean => {
  const tap = isRecord(command) ? command.tapOn : undefined;
  if (!isRecord(tap)) return false;
  return String(tap.id ?? "").startsWith("tab-") || /,\s*95%$/.test(String(tap.point ?? ""));
};

const waitsForPage = (command: Command): boolean => isRecord(command) && "extendedWaitUntil" in command;

const countTabTaps = (commands: Command[]): { retried: number; unretried: number } => {
  let retried = 0;
  let unretried = 0;
  const walk = (list: Command[], insideWaitingRetry: boolean): void => {
    for (const command of list) {
      if (tapsTabBar(command) && insideWaitingRetry) retried += 1;
      if (tapsTabBar(command) && !insideWaitingRetry) unretried += 1;
      if (!isRecord(command)) continue;
      if (isRecord(command.retry)) {
        const nested = (command.retry.commands ?? []) as Command[];
        walk(nested, insideWaitingRetry || nested.some(waitsForPage));
      }
      if (isRecord(command.runFlow)) walk((command.runFlow.commands ?? []) as Command[], insideWaitingRetry);
    }
  };
  walk(commands, false);
  return { retried, unretried };
};

const tabTapsIn = (file: string) =>
  countTabTaps((loadAll(readFileSync(file, "utf8")) as unknown[]).at(-1) as Command[]);

const iosFlows = [maestroRoot, path.join(maestroRoot, "subflows")].flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => /^ios-.*\.yaml$/.test(name))
    .map((name) => path.join(dir, name)),
);

describe("iOS Maestro tab taps", () => {
  it("repeats every tab bar tap until the page it opens is on screen", () => {
    const counts = iosFlows.map((file) => ({ name: path.basename(file), ...tabTapsIn(file) }));
    expect(counts.filter(({ unretried }) => unretried > 0)).toEqual([]);
    expect(counts.reduce((total, { retried }) => total + retried, 0)).toBeGreaterThan(0);
  });

  it("detects a planted tab tap that is not repeated, and a retry that does not wait for the page", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ios-tab-tap-"));
    try {
      const file = path.join(dir, "flow.yaml");
      writeFileSync(
        file,
        'appId: x\n---\n- tapOn:\n    id: "tab-play"\n- retry:\n    commands:\n      - tapOn:\n          point: "25%,95%"\n',
      );
      expect(tabTapsIn(file)).toEqual({ retried: 0, unretried: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

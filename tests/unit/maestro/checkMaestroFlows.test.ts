// @vitest-environment node

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { checkMaestroFlows } from "../../../scripts/check-maestro-flows.mjs";

const flow = (steps: string) => `appId: example.app\n---\n${steps}\n`;

describe("Maestro CI flow policy", () => {
  it("rejects an unrun flow and optional behavior in a nested CI subflow", () => {
    const root = mkdtempSync(join(tmpdir(), "maestro-flow-policy-"));
    try {
      for (const dir of [".maestro/subflows", "scripts", ".github/workflows"]) {
        mkdirSync(join(root, dir), { recursive: true });
      }
      writeFileSync(
        join(root, "scripts/run-maestro-gating.sh"),
        'CI_FLOW_FILES=(\n  "$ROOT_DIR/.maestro/android.yaml"\n)\n  REQUIRED_FLOWS=(\n    "android"\n  )\n',
      );
      writeFileSync(
        join(root, ".github/workflows/ios.yaml"),
        "jobs:\n  ios-maestro-tests:\n    env:\n      IOS_MAESTRO_FLOWS: ios\n",
      );
      writeFileSync(join(root, ".maestro/android.yaml"), flow("- runFlow: subflows/action.yaml"));
      writeFileSync(join(root, ".maestro/ios.yaml"), flow("- assertVisible: Home"));
      writeFileSync(join(root, ".maestro/orphan.yaml"), flow("- assertVisible: Home"));
      writeFileSync(
        join(root, ".maestro/subflows/action.yaml"),
        flow("- retry:\n    maxRetries: 2\n    commands:\n      - tapOn: { text: Local, optional: true }"),
      );

      expect(checkMaestroFlows(root)).toEqual([
        expect.stringContaining(".maestro/orphan.yaml: flow is absent from CI"),
        expect.stringMatching(/subflows\/action\.yaml.*optional: true/),
      ]);

      rmSync(join(root, ".maestro/orphan.yaml"));
      writeFileSync(join(root, ".maestro/subflows/action.yaml"), flow("- tapOn: Local"));
      expect(checkMaestroFlows(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

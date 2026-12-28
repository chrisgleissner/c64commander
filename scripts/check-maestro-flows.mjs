import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { load, loadAll } from "js-yaml";

const androidRunner = "scripts/run-maestro-gating.sh";
const standaloneProbes = {
  "probe-health.yaml": "scripts/smoke-android-emulator.sh",
  "ios-subflow-open-play-tab-probe.yaml": "scripts/ci/validate-ios-maestro-shared-subflows.sh",
  "ios-subflow-open-settings-tab-probe.yaml": "scripts/ci/validate-ios-maestro-shared-subflows.sh",
  "ios-subflow-open-play-add-items-probe.yaml": "scripts/ci/validate-ios-maestro-shared-subflows.sh",
};

// The benchmark runner selects these by tag. The setup flow calls setup-playlist.
const benchmarkRunner = "scripts/run-hvsc-android-benchmark.sh";
const benchmarkFlows = [
  "perf-hvsc-baseline.yaml",
  "perf-hvsc-browse-traversal.yaml",
  "perf-hvsc-filter-high.yaml",
  "perf-hvsc-filter-low.yaml",
  "perf-hvsc-filter-zero.yaml",
  "perf-hvsc-playback.yaml",
  "perf-hvsc-setup-playlist.yaml",
];

const optionalDismissals = {
  // A bounded wait for the image to be saved. run-maestro-gating.sh fails the run when the gallery has none.
  "smoke-demo-screenshot.yaml": [{ extendedWaitUntil: { visible: "Saved.*", timeout: 30000, optional: true } }],
  // A fixed pause between clearing the app and starting it. It asserts nothing.
  "subflows/clear-app-state.yaml": [
    { extendedWaitUntil: { visible: "Nothing shows this text", timeout: 3000, optional: true } },
  ],
  "subflows/dismiss-tour.yaml": [
    { extendedWaitUntil: { visible: { text: "Skip tour" }, timeout: 2500, optional: true } },
    { tapOn: { text: "Skip tour", optional: true } },
  ],
  "subflows/launch-and-wait.yaml": ["Got it", "Don't show again", "OK"].map((text) => ({
    tapOn: { text, optional: true },
  })),
  "subflows/common-navigation.yaml": [{ tapOn: { text: "Got it", optional: true } }],
};

export function checkMaestroFlows(root) {
  const read = (file) => readFileSync(join(root, file), "utf8");
  const flowDir = join(root, ".maestro");
  const runner = read(androidRunner);
  const android = [
    ...(runner.match(/^CI_FLOW_FILES=\(\n([\s\S]*?)^\)/m)?.[1] ?? "").matchAll(
      /^\s*"\$ROOT_DIR\/\.maestro\/([^"/]+\.ya?ml)"\s*$/gm,
    ),
  ].map((match) => match[1]);
  const required = [
    ...(runner.match(/^  REQUIRED_FLOWS=\(\n([\s\S]*?)^  \)/m)?.[1] ?? "").matchAll(/^\s*"([^"]+)"\s*$/gm),
  ].map((match) => match[1]);
  const ios = load(read(".github/workflows/ios.yaml"))
    .jobs["ios-maestro-tests"].env.IOS_MAESTRO_FLOWS.split(",")
    .map((name) => `${name.trim()}.yaml`);
  const ci = new Set([...android, ...ios]);
  const errors = [];
  if (
    !android.length ||
    [...android.map((name) => name.replace(/\.ya?ml$/, ""))].sort().join() !== required.sort().join()
  ) {
    errors.push(`${androidRunner}: CI_FLOW_FILES and REQUIRED_FLOWS must list the same flows`);
  }

  for (const entry of readdirSync(flowDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue;
    const file = relative(flowDir, join(entry.parentPath, entry.name));
    if (file.startsWith("subflows/") || /^config\.ya?ml$/.test(file) || ci.has(file)) continue;
    if (benchmarkFlows.includes(file) && read(benchmarkRunner).includes('SETUP_TAGS="hvsc-perf-setup"')) continue;
    const caller = standaloneProbes[file];
    if (caller && read(caller).includes(file.replace(/\.yaml$/, ""))) continue;
    errors.push(`.maestro/${file}: flow is absent from CI and has no allowlisted script caller`);
  }

  const visited = new Set();
  function checkFile(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const path = join(flowDir, file);
    const [, steps] = loadAll(readFileSync(path, "utf8"));
    function visit(node, command, trail) {
      if (!node || typeof node !== "object") return;
      if (
        Object.hasOwn(node, "optional") &&
        node.optional !== false &&
        !(optionalDismissals[file] ?? []).some((entry) => isDeepStrictEqual(entry[command], node))
      ) {
        errors.push(`.maestro/${file}${trail}: optional: true is reserved for allowlisted popup dismissals`);
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "runFlow") {
          const target = typeof value === "string" ? value : value?.file;
          if (target) checkFile(relative(flowDir, resolve(dirname(path), target)));
        }
        visit(value, key, `${trail}.${key}`);
      }
    }
    visit(steps, "", "");
  }
  for (const file of ci) checkFile(file);
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkMaestroFlows(resolve(dirname(process.argv[1]), ".."));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}

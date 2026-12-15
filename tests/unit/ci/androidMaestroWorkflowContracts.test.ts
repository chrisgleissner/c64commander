import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const readRepoFile = (...parts: string[]) => readFileSync(path.resolve(process.cwd(), ...parts), "utf8");

describe("Android Maestro workflow contracts", () => {
  it("avoids blind bottom-edge taps in the shared launch subflow", () => {
    const flow = readRepoFile(".maestro", "subflows", "launch-and-wait.yaml");
    expect(flow).toContain('visible: "Home"');
    expect(flow).toContain('text: "Don\'t show again"');
    expect(flow).toContain('text: "OK"');
    expect(flow).not.toContain('visible: "C64 Commander"');
    expect(flow).not.toContain('point: "8%,95%"');
  });

  it("answers the first-run welcome by choosing the simulated C64, and dismisses the tour by its accessible name", () => {
    const launch = readRepoFile(".maestro", "subflows", "launch-and-wait.yaml");
    const continueDemo = readRepoFile(".maestro", "subflows", "continue-demo.yaml");
    const dismissTour = readRepoFile(".maestro", "subflows", "dismiss-tour.yaml");

    const resumeSelector = launch.match(/visible: "(\(Continue in Demo Mode\|[^"]+\))"/)?.[1];
    expect(resumeSelector).toBeDefined();
    const canResume = new RegExp(`^${resumeSelector}$`);
    for (const label of [
      "Continue in Demo Mode",
      "Welcome to C64 Commander",
      "How do you want to start?",
      "This is a simulated C64",
    ]) {
      expect(label).toMatch(canResume);
    }
    expect(launch).toContain("file: continue-demo.yaml");
    expect(continueDemo).toContain('visible: "Welcome to .*"');
    expect(continueDemo).toContain('tapOn: "Try Demo Mode.*"');
    expect(continueDemo).not.toContain('"Skip"');
    expect(dismissTour).toContain('text: "Skip tour"');
    expect(dismissTour).not.toContain('text: "Skip"');
  });

  it("opens the play tab through app selectors instead of bottom-edge coordinates", () => {
    const flow = readRepoFile(".maestro", "perf-hvsc-baseline.yaml");
    expect(flow).toContain('visible: "Status: Ready"');
    expect(flow).toContain('assertVisible: "HVSC ready"');
    expect(flow).toContain('visible: "Run Ingest HVSC"');
    expect(flow).toContain('id: "hvsc-ingest"');
    expect(flow).toContain('visible: "Indexed "');
    expect(flow).toContain('assertVisible: "Playlist"');
    expect(flow).toContain("runFlow: perf-hvsc-setup-playlist.yaml");
    expect(flow).toContain('text: "Done"');
    expect(flow).toContain('text: "Retry connection"');
    expect(flow).not.toContain("10_Orbyte.sid");
  });

  it("covers deep HVSC browse traversal scenarios with explicit Hubbard_Rob navigation", () => {
    const flow = readRepoFile(".maestro", "perf-hvsc-browse-traversal.yaml");
    expect(flow).toContain('visible: "Open MUSICIANS"');
    expect(flow).toContain('tapOn: "Open MUSICIANS"');
    expect(flow).toContain('visible: "Open H"');
    expect(flow).toContain('tapOn: "Open H"');
    expect(flow).toContain('visible: "Open Hubbard_Rob"');
    expect(flow).toContain('tapOn: "Open Hubbard_Rob"');
    expect(flow).toContain('tapOn: "Root"');
  });

  it("covers playlist build, filter, and playback HVSC perf flows", () => {
    const playlistFlow = readRepoFile(".maestro", "perf-hvsc-setup-playlist.yaml");
    const filterHighFlow = readRepoFile(".maestro", "perf-hvsc-filter-high.yaml");
    const filterZeroFlow = readRepoFile(".maestro", "perf-hvsc-filter-zero.yaml");
    const filterLowFlow = readRepoFile(".maestro", "perf-hvsc-filter-low.yaml");
    const playbackFlow = readRepoFile(".maestro", "perf-hvsc-playback.yaml");

    expect(playlistFlow).toContain('visible: "Open DEMOS"');
    expect(playlistFlow).toContain('point: "9%, 45%"');
    expect(playlistFlow).toContain('point: "9%, 57%"');
    expect(playlistFlow).toContain('point: "9%, 62%"');
    expect(playlistFlow).toContain('tapOn: "Add to playlist"');
    expect(playlistFlow).toContain('visible: "Clear playlist"');
    expect(playlistFlow).toContain('text: "Root"');
    expect(playlistFlow).toContain("hvsc-perf-playlist");
    expect(playlistFlow).not.toContain("hvsc-perf-setup");
    expect(filterHighFlow).toContain('inputText: "hubbard"');
    expect(filterZeroFlow).toContain('inputText: "xyzzy123"');
    expect(filterLowFlow).toContain('inputText: "Commando"');
    expect(playbackFlow).toContain('id: "playlist-play"');
    expect(playbackFlow).toContain('visible: "Pause"');
  });

  it("Android benchmark runner exposes multi-loop and warmup parameters", () => {
    const script = readRepoFile("scripts", "run-hvsc-android-benchmark.sh");
    expect(script).toContain("--loops");
    expect(script).toContain("--warmup");
    expect(script).toContain('LOOPS="${LOOPS:-3}"');
    expect(script).toContain('WARMUP="${WARMUP:-1}"');
    expect(script).toContain("TOTAL_LOOPS=$((WARMUP + LOOPS))");
    expect(script).toContain("clear_smoke_snapshots");
    expect(script).toContain("pull_smoke_snapshots");
    expect(script).toContain("MEASURED_SMOKE_FILES");
  });

  it("Android budget assertion script exists with UX1 and T1-T6 coverage", () => {
    const script = readRepoFile("scripts", "hvsc", "assert-android-perf-budgets.mjs");
    expect(script).toContain("targetEvidence");
    expect(script).toContain("UX1");
    expect(script).toContain("T1");
    expect(script).toContain("T2");
    expect(script).toContain("T3");
    expect(script).toContain("T4");
    expect(script).toContain("T5");
    expect(script).toContain("T6");
    expect(script).toContain("HVSC_ANDROID_BUDGET_ENFORCE");
    expect(script).toContain("observation-only");
  });

  it("uses warm launch (no app restart) for flows that need the in-memory browse index", () => {
    const playlistFlow = readRepoFile(".maestro", "perf-hvsc-setup-playlist.yaml");
    const browseFlow = readRepoFile(".maestro", "perf-hvsc-browse-traversal.yaml");
    const launchWarm = readRepoFile(".maestro", "subflows", "launch-warm.yaml");

    // Both flows must use launch-warm, not launch-and-wait, to preserve the browse index
    expect(playlistFlow).toContain("runFlow: subflows/launch-warm.yaml");
    expect(browseFlow).toContain("runFlow: subflows/launch-warm.yaml");
    expect(playlistFlow).not.toContain("runFlow: subflows/launch-and-wait.yaml");
    expect(browseFlow).not.toContain("runFlow: subflows/launch-and-wait.yaml");

    // launch-warm must not stop the app
    expect(launchWarm).toContain("stopApp: false");
    expect(launchWarm).not.toContain("stopApp: true");
  });

  it("retries Maestro SDK system image installs after clearing corrupt cached downloads", () => {
    const workflow = readRepoFile(".github", "workflows", "android.yaml");

    expect(workflow).toContain("install_android_sdk_components() {");
    expect(workflow).toContain("for attempt in 1 2 3; do");
    expect(workflow).toContain(
      "sdkmanager attempt ${attempt} failed; clearing cached Android system image artifacts before retry",
    );
    expect(workflow).toContain('rm -rf "$HOME/.android/cache"');
    expect(workflow).toContain("install_android_sdk_components");
  });

  /**
   * The step named "Assert memory class logging" reported every failure as a ::warning:: and
   * then exited zero, so a MainActivity that had stopped logging its detected memory class kept
   * the job green. It also relaunched with a plain `am start`, which does not re-enter onCreate
   * when MainActivity is already on top after the Maestro flows, so the log line could be
   * missing for a reason that has nothing to do with the app.
   */
  it("fails the job when MainActivity does not log its detected memory class after a forced relaunch", () => {
    const workflow = readRepoFile(".github", "workflows", "android.yaml");
    const step = workflow.slice(
      workflow.indexOf("- name: Assert memory class logging"),
      workflow.indexOf("- name: Stop Android telemetry monitor"),
    );

    expect(step).not.toBe("");
    expect(step).not.toContain("::warning::");
    expect(step).toContain('echo "::error::No emulator serial found for the memory class assertion"');
    expect(step).toContain(
      'echo "::error::MainActivity did not log the detected Android memory class after a forced relaunch"',
    );
    expect(step.match(/exit 1/g) ?? []).toHaveLength(2);

    // A forced stop plus `am start -S` is what guarantees the fresh onCreate the grep depends on.
    expect(step).toContain('adb -s "$SERIAL" shell am force-stop "$ANDROID_APPLICATION_ID"');
    expect(step).toContain('adb -s "$SERIAL" shell am start -S -W -n "$ANDROID_APPLICATION_ID/.MainActivity"');

    const forceStopIndex = step.indexOf("shell am force-stop");
    const clearIndex = step.indexOf("logcat -c");
    const startIndex = step.indexOf("shell am start -S");
    expect(clearIndex).toBeGreaterThan(forceStopIndex);
    expect(startIndex).toBeGreaterThan(clearIndex);
  });

  it("keeps the memory class log line the assertion greps for in MainActivity", () => {
    const mainActivity = readRepoFile(
      "android",
      "app",
      "src",
      "main",
      "java",
      "uk",
      "gleissner",
      "c64commander",
      "MainActivity.kt",
    );

    expect(mainActivity).toContain('"Android memory class detected: memoryClass=$memoryClass');
  });
});

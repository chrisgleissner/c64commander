import { describe, expect, it } from "vitest";
import { loadAll } from "js-yaml";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FEATURE_FLAG_DEFINITIONS, FEATURE_FLAG_GROUPS } from "@/lib/config/featureFlagsRegistry.generated";
import { TAB_ROUTES } from "@/lib/navigation/tabRoutes";
import { SOURCE_LABELS } from "@/lib/sourceNavigation/sourceTerms";
import { resolveUltimateSourceName } from "@/lib/sourceNavigation/useUltimateSourceLocation";
import { welcomeCopy } from "@/lib/welcome/welcomeCopy";

/*
 * The iOS Maestro flows failed on three text anchors that production has never presented as a
 * whole element text, while the screenshots showed the app on the right page:
 *
 *   "Connection"            the Settings section header is a single <button> holding the <h2>
 *                           title and an sr-only summary, so its whole text is
 *                           "Connection Saved devices, discovery, passwords, Demo Mode".
 *   "Playlist"              PlaylistPanel's title is below the fold on the iOS screen and
 *                           assertVisible only counts what is on screen.
 *   "Enable HVSC downloads" no such string exists; the flag title is "HVSC downloads" and the
 *                           row is a <label>, so the checkbox's whole text also carries the
 *                           flag description.
 *
 * Maestro matches a text selector as a regex against an element's whole text, so each anchor
 * below is checked against the accessible name this repository actually builds. A rename in
 * production fails this test rather than a 25-40 minute runner cycle.
 */

const repoRoot = path.resolve(process.cwd());
const maestroRoot = path.resolve(repoRoot, ".maestro");

const readSource = (relativePath: string): string => readFileSync(path.resolve(repoRoot, relativePath), "utf8");

/** Maestro compiles a text selector as a regex and requires it to match the whole text. */
const matchesWholeText = (selector: string, text: string): boolean => new RegExp(`^(?:${selector})$`).test(text);

/** The flows the iOS workflow actually runs, read from the workflow rather than copied. */
const ciFlowNames = (): string[] => {
  const workflow = readSource(".github/workflows/ios.yaml");
  const match = /IOS_MAESTRO_FLOWS:\s*(\S+)/.exec(workflow);
  if (!match) throw new Error("ios.yaml no longer declares IOS_MAESTRO_FLOWS");
  return match[1].split(",").map((name) => name.trim());
};

/**
 * The accessible name of a `CollapsibleSection` header: the title and the summary concatenated,
 * because both live inside the one toggle <button>.
 */
const settingsSectionName = (sectionId: string): string => {
  const source = readSource("src/pages/SettingsPage.tsx");
  const anchor = source.indexOf(`id="${sectionId}"`);
  if (anchor === -1) throw new Error(`SettingsPage no longer declares a section with id="${sectionId}"`);
  const props = source.slice(anchor, anchor + 400);
  const title = /title="([^"]+)"/.exec(props);
  const summary = /summary="([^"]+)"/.exec(props);
  if (!title || !summary) throw new Error(`the ${sectionId} section no longer declares both title and summary`);
  return `${title[1]} ${summary[1]}`;
};

/**
 * The accessible name of a feature-flag row: the whole row is a <label> wrapping the flag title,
 * its description and the checkbox, so the checkbox carries both strings.
 */
const featureFlagRowName = (flagId: string): string => {
  const definition = FEATURE_FLAG_DEFINITIONS.find((candidate) => candidate.id === flagId);
  if (!definition) throw new Error(`FEATURE_FLAG_DEFINITIONS no longer defines ${flagId}`);
  return `${definition.title} ${definition.description}`;
};

const iosFlowFiles = (): string[] => {
  const files: string[] = [];
  for (const dir of [maestroRoot, path.join(maestroRoot, "subflows")]) {
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith("ios-") && entry.endsWith(".yaml")) files.push(path.join(dir, entry));
    }
  }
  return files;
};

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Every string an iOS flow matches an element by, as `visible`, `assertVisible`, or `text`. */
const collectTextSelectors = (value: JsonValue, out: string[]): void => {
  if (Array.isArray(value)) {
    value.forEach((entry) => collectTextSelectors(entry, out));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (
      (key === "visible" || key === "assertVisible" || key === "notVisible" || key === "text") &&
      typeof child === "string"
    ) {
      out.push(child);
    }
    collectTextSelectors(child as JsonValue, out);
  }
};

const selectorsIn = (filePath: string): string[] => {
  const out: string[] = [];
  collectTextSelectors(loadAll(readFileSync(filePath, "utf8")) as JsonValue, out);
  return out;
};

const CONNECTION_ANCHOR = "Connection.*";
const HVSC_FLAG_ANCHOR = "HVSC downloads.*";
const PLAY_ANCHOR = "(Your playlist|Select a playlist item to start|Playlist)";
const FEATURE_GROUP_ANCHOR = "Stable.*";
const DEMO_OFFER_ANCHOR = "Continue in Demo Mode";
const WELCOME_ANCHOR = "Welcome to .*";
const WELCOME_CHOICE_ANCHOR = "How do you want to start[?]";
const WELCOME_DEMO_ANCHOR = "This is a simulated C64";
const DEMO_CONTINUE_ANCHOR =
  "(Continue in Demo Mode|Welcome to .*|How do you want to start[?]|This is a simulated C64)";

/**
 * Every `scrollUntilVisible` node in a flow, so the guard below can read its options.
 */
const scrollUntilVisibleNodes = (value: JsonValue, out: { [key: string]: JsonValue }[]): void => {
  if (Array.isArray(value)) {
    value.forEach((entry) => scrollUntilVisibleNodes(entry, out));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "scrollUntilVisible" && child && typeof child === "object" && !Array.isArray(child)) {
      out.push(child as { [key: string]: JsonValue });
    }
    scrollUntilVisibleNodes(child as JsonValue, out);
  }
};

/**
 * The highest `visibilityPercentage` a `scrollUntilVisible` may ask for when it is anchored on a
 * row that fills the width of the page.
 *
 * Maestro 2.2.0 defaults `visibilityPercentage` to 100 and computes it in `UiElement`
 * `getVisiblePercentage` as the element's bounds clipped to the screen, divided by the element's
 * own area. WKWebView reports accessibility frames for this app's full-width rows wider than the
 * screen: on run 33849007627 the simulator was 390 points wide and every Settings row in the
 * accessibility dump had bounds `[0,y][615,y+54]`, which caps horizontal visibility at
 * 390/615 = 63%. The vertical coordinates in that dump match the failure screenshot exactly, so
 * the width is one the app does not control rather than a layout that overflows on screen.
 *
 * A full-width row can therefore never reach 100%. `scrollUntilVisible` scrolls to the end of the
 * page and fails with `No visible element found` while the element is plainly on screen, which is
 * how runs 33842686343 and 33849007627 both failed `ios-config-persistence` on `"Stable.*"`.
 * 60 is the ceiling this guard enforces: below the 63% cap, and high enough that the row must
 * also be mostly visible vertically before the scroll stops, which keeps a following `tapOn` on a
 * centre point that is on screen. The flows themselves ask for 50, which leaves margin under the
 * cap and still requires about four fifths of the row's height to be on screen.
 *
 * A narrower control is not affected: `"Add items to playlist"` is reported inside the screen and
 * has passed at 100 on every run, and lowering its threshold would let the scroll stop with the
 * button's centre off screen.
 */
const MAX_IOS_VISIBILITY_PERCENTAGE = 60;

/** The anchors of elements the app draws as a row spanning the page width. */
const FULL_WIDTH_ROW_ANCHORS = [CONNECTION_ANCHOR, HVSC_FLAG_ANCHOR, FEATURE_GROUP_ANCHOR];

/** Anchors that read as correct and match nothing, so a flow burns its timeout and fails later. */
const RETIRED_ANCHORS = ["Connection", "Playlist", "Enable HVSC downloads"];

/**
 * Every `retry` block that scrolls to an anchor it also taps unconditionally, reported as
 * `<flow> <anchor>`.
 *
 * A `retry` re-runs its whole command list, but only the command that failed is known to have
 * failed. The commands before it succeeded and their effects are still on screen, so an attempt
 * that taps a button and then fails on a later command leaves the next attempt scrolling for a
 * button it has already pressed. When the tap opens a modal, that button is behind the modal and
 * no scroll can reach it, and on iOS the scroll gesture itself lands on whatever the modal draws
 * under the swipe. Run 33845624818 failed `ios-secure-storage-persist` with
 * `No visible element found: "Add items to playlist"` while its failure screenshot shows the
 * Add items dialog open on the CommoServe browser — a source no command in that flow or its
 * subflows taps.
 *
 * A tap inside a `retry` on an anchor the same block scrolls to therefore has to sit behind a
 * `runFlow` condition that is false once the tap has taken effect, so the attempt re-establishes
 * its starting state instead of repeating a step that already succeeded.
 */
const retryTapsWhatItScrollsFor = (entryPath: string): string[] => {
  const out: string[] = [];
  const collect = (value: JsonValue, guarded: boolean, scrolls: string[], taps: string[]): void => {
    if (Array.isArray(value)) {
      for (const child of value) collect(child, guarded, scrolls, taps);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as { [key: string]: JsonValue };
    const runFlow = node.runFlow;
    const conditional =
      guarded ||
      (Boolean(runFlow) && typeof runFlow === "object" && !Array.isArray(runFlow) && "when" in (runFlow as object));
    if (node.scrollUntilVisible) {
      collectTextSelectors((node.scrollUntilVisible as { [key: string]: JsonValue }).element ?? null, scrolls);
    }
    if (node.tapOn && !conditional) collectTextSelectors(node.tapOn, taps);
    for (const child of Object.values(node)) collect(child, conditional, scrolls, taps);
  };
  const walk = (value: JsonValue, file: string): void => {
    if (Array.isArray(value)) {
      for (const child of value) walk(child, file);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as { [key: string]: JsonValue };
    if (node.retry) {
      const scrolls: string[] = [];
      const taps: string[] = [];
      collect(node.retry, false, scrolls, taps);
      for (const anchor of new Set(scrolls.filter((candidate) => taps.includes(candidate)))) {
        out.push(`${file} ${anchor}`);
      }
    }
    for (const child of Object.values(node)) walk(child, file);
  };
  for (const file of flowClosure(entryPath)) {
    walk(loadAll(readFileSync(file, "utf8")) as JsonValue, path.relative(maestroRoot, file));
  }
  return out;
};

/**
 * Every scroll for a button the flow then taps that does not ask for `centerElement`, reported as
 * `<flow> <anchor>`.
 *
 * WKWebView reports the frame of an element that the page's scroll container clips behind the tab
 * bar, so Maestro counts a button at the bottom edge as fully visible and stops scrolling. The
 * tap at its centre then lands on the tab beneath it. With the Playlist card open on the Play
 * page, "Add items to playlist" first appears at that edge, and the tap opened Settings.
 */
const TAPPED_BUTTON_ANCHORS = ["Add items to playlist"];

const scrollsWithoutCentering = (entryPath: string): string[] => {
  const out: string[] = [];
  for (const file of flowClosure(entryPath)) {
    const nodes: { [key: string]: JsonValue }[] = [];
    scrollUntilVisibleNodes(loadAll(readFileSync(file, "utf8")) as JsonValue, nodes);
    for (const node of nodes) {
      const anchors: string[] = [];
      collectTextSelectors(node.element ?? null, anchors);
      for (const anchor of anchors.filter((candidate) => TAPPED_BUTTON_ANCHORS.includes(candidate))) {
        if (node.centerElement !== true) out.push(`${path.relative(maestroRoot, file)} ${anchor}`);
      }
    }
  }
  return out;
};

describe("iOS Maestro text anchors", () => {
  it("reads the iOS flows and the CI flow list it claims to cover", () => {
    const files = iosFlowFiles();
    expect(files.length, "no iOS flow files were found, so this guard checks nothing").toBeGreaterThan(5);
    expect(
      files.some((file) => file.includes(`${path.sep}subflows${path.sep}`)),
      "no iOS subflow was read",
    ).toBe(true);
    expect(ciFlowNames()).toEqual(["ios-ci-smoke", "ios-secure-storage-persist", "ios-config-persistence"]);
    for (const name of ciFlowNames()) {
      expect(
        selectorsIn(path.join(maestroRoot, `${name}.yaml`)).length,
        `${name} matches nothing by text`,
      ).toBeGreaterThan(0);
    }
  });

  it("anchors the Settings section on the header button's whole text", () => {
    const name = settingsSectionName("connection");

    expect(name).toBe("Connection Saved devices, discovery, passwords, Demo Mode");
    expect(matchesWholeText(CONNECTION_ANCHOR, name)).toBe(true);
    // The negative half: the bare title is what the flows used and what failed.
    expect(matchesWholeText("Connection", name)).toBe(false);

    const settingsSubflow = readFileSync(path.join(maestroRoot, "subflows", "ios-open-settings-tab.yaml"), "utf8");
    expect(settingsSubflow).toContain(`"${CONNECTION_ANCHOR}"`);
  });

  it("anchors the HVSC flag on the label row's whole text", () => {
    const name = featureFlagRowName("hvsc_enabled");

    expect(name).toBe("HVSC downloads Show the HVSC source in Add items.");
    expect(matchesWholeText(HVSC_FLAG_ANCHOR, name)).toBe(true);
    expect(matchesWholeText("Enable HVSC downloads", name)).toBe(false);

    const flow = readFileSync(path.join(maestroRoot, "ios-config-persistence.yaml"), "utf8");
    expect(flow).toContain(`"${HVSC_FLAG_ANCHOR}"`);
  });

  it("opens the feature-group section the flag row lives in", () => {
    // `connection` is the only section SettingsPage opens by default, so the feature groups render
    // closed and their bodies are not in the tree. Scrolling alone never reaches the flag row.
    const settingsSource = readSource("src/pages/SettingsPage.tsx");
    expect(settingsSource.match(/defaultOpen/g)?.length).toBe(1);
    const connectionAnchor = settingsSource.indexOf('id="connection"');
    expect(settingsSource.indexOf("defaultOpen")).toBeGreaterThan(connectionAnchor);

    const stable = FEATURE_FLAG_GROUPS.stable;
    const experimental = FEATURE_FLAG_GROUPS.experimental;
    // The header button holds the title, a "N/M on" badge and the description, so the anchor has
    // to be a prefix match. It must not also match the experimental group's header.
    expect(matchesWholeText(FEATURE_GROUP_ANCHOR, `${stable.label} 4/4 on ${stable.description}`)).toBe(true);
    expect(matchesWholeText(FEATURE_GROUP_ANCHOR, `${experimental.label} 0/2 on ${experimental.description}`)).toBe(
      false,
    );

    // The header title is drawn by FittedText. While it hid the drawn wording behind `aria-hidden`
    // and named the span with `aria-label` alone, WebKit dropped the title from the accessibility
    // tree: on run 33842686343 this anchor matched nothing while "Stable Features 9/9 on" was on
    // screen. The wording stays readable when it is the accessible name, and is restated in a
    // visually hidden node when an abbreviation is drawn instead.
    const fitted = readSource("src/components/ui/FittedText.tsx");
    expect(fitted).toContain("aria-hidden={drawnIsAccessibleName ? undefined : true}");
    expect(fitted).toContain('<span className="sr-only">{accessibleName}</span>');

    const flow = readFileSync(path.join(maestroRoot, "ios-config-persistence.yaml"), "utf8");
    // Once before the restart and once after it.
    expect(flow.match(new RegExp(`tapOn:\\n\\s+text: "${FEATURE_GROUP_ANCHOR}"`, "g"))?.length).toBe(2);
  });

  it("never asks an iOS scroll for more of a full-width row than WKWebView reports on screen", () => {
    const implicit: string[] = [];
    const tooDemanding: string[] = [];
    let checked = 0;
    for (const file of ciFlowNames().flatMap((name) => flowClosure(path.join(maestroRoot, `${name}.yaml`)))) {
      const nodes: { [key: string]: JsonValue }[] = [];
      scrollUntilVisibleNodes(loadAll(readFileSync(file, "utf8")) as JsonValue, nodes);
      for (const node of nodes) {
        checked += 1;
        const percentage = node.visibilityPercentage;
        const anchors: string[] = [];
        collectTextSelectors(node.element ?? null, anchors);
        const label = `${path.relative(maestroRoot, file)} ${JSON.stringify(anchors)}`;
        // An inherited default is not a decision, and the default is the value that fails.
        if (typeof percentage !== "number") {
          implicit.push(label);
          continue;
        }
        if (
          anchors.some((anchor) => FULL_WIDTH_ROW_ANCHORS.includes(anchor)) &&
          percentage > MAX_IOS_VISIBILITY_PERCENTAGE
        ) {
          tooDemanding.push(`${label}: ${percentage}`);
        }
      }
    }

    expect(checked, "no scrollUntilVisible was read, so this guard checks nothing").toBeGreaterThan(0);
    expect(implicit, implicit.join("\n")).toEqual([]);
    expect(tooDemanding, tooDemanding.join("\n")).toEqual([]);
  });

  it("never re-scrolls for a button a retry attempt has already tapped", () => {
    const repeated = ciFlowNames().flatMap((name) => retryTapsWhatItScrollsFor(path.join(maestroRoot, `${name}.yaml`)));
    expect([...new Set(repeated)], repeated.join("\n")).toEqual([]);

    // The condition that guards the tap has to distinguish the dialog from the button behind it.
    expect(matchesWholeText("Add items", "Add items to playlist")).toBe(false);
  });

  it("rejects a planted retry that taps the button it scrolls for", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "ios-retry-scroll-"));
    const file = path.join(planted, "planted.yaml");
    writeFileSync(
      file,
      [
        "appId: uk.gleissner.c64commander",
        "---",
        "- retry:",
        "    maxRetries: 3",
        "    commands:",
        "      - scrollUntilVisible:",
        "          element:",
        '            text: "Add items to playlist"',
        "          direction: DOWN",
        "          visibilityPercentage: 100",
        "      - tapOn:",
        '          text: "Add items to playlist"',
        "      - extendedWaitUntil:",
        '          visible: "Choose source"',
        "",
      ].join("\n"),
    );
    try {
      const reported = retryTapsWhatItScrollsFor(file);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toContain("Add items to playlist");
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  it("centers the Add items button before tapping it, so the tab bar is not under the tap", () => {
    const uncentered = ciFlowNames().flatMap((name) => scrollsWithoutCentering(path.join(maestroRoot, `${name}.yaml`)));
    expect(uncentered, uncentered.join("\n")).toEqual([]);
    expect(
      ciFlowNames().flatMap((name) => flowClosure(path.join(maestroRoot, `${name}.yaml`))),
      "the Play subflow that scrolls for the button is not reachable from the CI flows",
    ).toContain(path.join(maestroRoot, "subflows", "ios-open-play-add-items.yaml"));
  });

  it("rejects a planted scroll for the Add items button that does not center it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "ios-center-scroll-"));
    const file = path.join(planted, "planted.yaml");
    writeFileSync(
      file,
      [
        "appId: uk.gleissner.c64commander",
        "---",
        "- scrollUntilVisible:",
        "    element:",
        '      text: "Add items to playlist"',
        "    direction: DOWN",
        "    visibilityPercentage: 100",
        "",
      ].join("\n"),
    );
    try {
      expect(scrollsWithoutCentering(file)).toHaveLength(1);
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  it("anchors the Play page on strings production draws above the fold", () => {
    // Each alternative is one element's whole text, and the first two are on screen with nothing
    // playing, which is the state every iOS flow reaches the Play page in.
    expect(readSource("src/pages/playFiles/components/SidRadioChip.tsx")).toContain(">Your playlist<");
    expect(readSource("src/pages/playFiles/components/PlaybackControlsCard.tsx")).toContain(
      '"Select a playlist item to start"',
    );
    expect(readSource("src/pages/playFiles/components/PlaylistPanel.tsx")).toContain('title="Playlist"');

    expect(matchesWholeText(PLAY_ANCHOR, "Your playlist")).toBe(true);
    expect(matchesWholeText(PLAY_ANCHOR, "Select a playlist item to start")).toBe(true);
    expect(matchesWholeText(PLAY_ANCHOR, "Playlist")).toBe(true);
    // The retired anchor did not match the caption the page actually shows.
    expect(matchesWholeText("Playlist", "Your playlist")).toBe(false);
  });

  it("keeps every iOS flow off the retired anchors", () => {
    const offenders: string[] = [];
    for (const file of iosFlowFiles()) {
      for (const selector of selectorsIn(file)) {
        if (RETIRED_ANCHORS.includes(selector)) {
          offenders.push(`${path.relative(maestroRoot, file)}: ${selector}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("rejects a planted retired anchor", () => {
    const planted: string[] = [];
    collectTextSelectors(
      [{ assertVisible: "Connection" }, { extendedWaitUntil: { visible: "Playlist" } }, { assertVisible: PLAY_ANCHOR }],
      planted,
    );

    expect(planted).toEqual(["Connection", "Playlist", PLAY_ANCHOR]);
    expect(planted.filter((selector) => RETIRED_ANCHORS.includes(selector))).toEqual(["Connection", "Playlist"]);
  });
});

/*
 * The guard above binds the three anchors that had already failed a run. Every other anchor the
 * CI flows depend on was still unbound, and each one costs a runner cycle of over an hour to
 * disprove. The block below closes that gap: it walks the `runFlow` graph of the flows
 * `ios.yaml` runs, collects the selectors that steer a run, and requires each one to be derived
 * from production here. A selector added to a CI flow without a derivation fails this test
 * rather than the run.
 *
 * A steering selector is one that changes what the run does: an assertion, a wait, a `when`
 * condition, or a tap that is not marked optional. `optional: true` is excluded because
 * `launch-and-wait` taps two dozen dismissal buttons that way and none of them has to exist.
 * A `when` is included even though it cannot fail on its own — a `when` that stops matching
 * silently skips the block it guards, which is how the demo-mode dismissal would be lost.
 */

/** Keys whose string value Maestro matches an element by. */
const SELECTOR_KEYS = new Set(["visible", "notVisible", "assertVisible", "assertNotVisible", "text"]);

/** Selectors that steer a run, per the definition above. */
const collectSteeringSelectors = (value: JsonValue, out: string[]): void => {
  if (Array.isArray(value)) {
    value.forEach((entry) => collectSteeringSelectors(entry, out));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as { [key: string]: JsonValue };
  if (node.optional === true) return;
  for (const [key, child] of Object.entries(node)) {
    if (SELECTOR_KEYS.has(key) && typeof child === "string") out.push(child);
    collectSteeringSelectors(child, out);
  }
};

/** Every `runFlow` target of a flow, as a path relative to the flow's own directory. */
const runFlowTargets = (value: JsonValue, out: string[]): void => {
  if (Array.isArray(value)) {
    value.forEach((entry) => runFlowTargets(entry, out));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as { [key: string]: JsonValue };
  const runFlow = node.runFlow;
  if (typeof runFlow === "string") out.push(runFlow);
  else if (runFlow && typeof runFlow === "object" && !Array.isArray(runFlow)) {
    const file = (runFlow as { [key: string]: JsonValue }).file;
    if (typeof file === "string") out.push(file);
  }
  for (const child of Object.values(node)) runFlowTargets(child, out);
};

/** The flow itself plus every flow it reaches through `runFlow`, transitively. */
const flowClosure = (entryPath: string): string[] => {
  const seen = new Set<string>();
  const pending = [path.resolve(entryPath)];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    const targets: string[] = [];
    runFlowTargets(loadAll(readFileSync(current, "utf8")) as JsonValue, targets);
    for (const target of targets) pending.push(path.resolve(path.dirname(current), target));
  }
  return [...seen].sort();
};

const steeringSelectorsOf = (entryPath: string): string[] => {
  const out: string[] = [];
  for (const file of flowClosure(entryPath)) {
    collectSteeringSelectors(loadAll(readFileSync(file, "utf8")) as JsonValue, out);
  }
  return [...new Set(out)];
};

/** The label of a primary tab, which `TabBar` renders as the button's own text. */
const tabLabel = (routePath: string): string => {
  const route = TAB_ROUTES.find((candidate) => candidate.path === routePath);
  if (!route) throw new Error(`TAB_ROUTES no longer declares a tab for ${routePath}`);
  return route.label;
};

/**
 * A translated string's fallback, which is what an untranslated CI build presents. Read from the
 * call site so a reworded fallback fails here.
 */
const translationFallback = (relativePath: string, key: string): string => {
  const match = new RegExp(`t\\("${key.replace(/\./g, "\\.")}",\\s*"([^"]+)"\\)`).exec(readSource(relativePath));
  if (!match) throw new Error(`${relativePath} no longer calls t("${key}", ...) with a literal fallback`);
  return match[1];
};

/** An `aria-label` literal, which is the accessible name WKWebView exposes for a button. */
const ariaLabel = (relativePath: string, label: string): string => {
  if (!readSource(relativePath).includes(`aria-label="${label}"`)) {
    throw new Error(`${relativePath} no longer sets aria-label="${label}"`);
  }
  return label;
};

/**
 * A string production renders as one element's whole text. Read from the source so a reworded
 * caption fails here — `>Choose source<` for a single-line element, or the string alone on its
 * own line for one JSX-formatted across lines.
 */
const elementText = (relativePath: string, text: string): string => {
  const source = readSource(relativePath);
  if (!source.includes(`>${text}<`) && !new RegExp(`^\\s*${text}\\s*$`, "m").test(source)) {
    throw new Error(`${relativePath} no longer renders "${text}" as an element's whole text`);
  }
  return text;
};

/** The title an `ItemSelectionDialog` call site passes, which the dialog draws as its heading. */
const dialogTitle = (relativePath: string, title: string): string => {
  if (!readSource(relativePath).includes(`title="${title}"`)) {
    throw new Error(`${relativePath} no longer opens a dialog with title="${title}"`);
  }
  return title;
};

/** Each steering anchor, with the production value it has to match. */
const anchorDerivations = (): { selector: string; name: string }[] => [
  { selector: "Home", name: tabLabel("/") },
  { selector: "Close", name: elementText("src/components/ui/modal-close-button.tsx", "Close") },
  { selector: "Not now", name: elementText("src/components/DeviceDiscoveryInterstitial.tsx", "Not now") },
  { selector: "Settings", name: tabLabel("/settings") },
  { selector: "Play", name: tabLabel("/play") },
  { selector: CONNECTION_ANCHOR, name: settingsSectionName("connection") },
  { selector: HVSC_FLAG_ANCHOR, name: featureFlagRowName("hvsc_enabled") },
  {
    selector: "Search the app",
    name: translationFallback("src/pages/home/components/HomeSearchField.tsx", "search.openFromHome"),
  },
  { selector: "Something went wrong", name: translationFallback("src/App.tsx", "app.error.title") },
  {
    selector: "Add items to playlist",
    name: ariaLabel("src/pages/playFiles/components/PlaylistPanel.tsx", "Add items to playlist"),
  },
  {
    selector: "Add file / folder from Local",
    name: ariaLabel(
      "src/components/itemSelection/ItemSelectionDialog.tsx",
      `Add file / folder from ${SOURCE_LABELS.local}`,
    ),
  },
  { selector: "Add file / folder from C64U", name: `Add file / folder from ${SOURCE_LABELS.c64u}` },
  { selector: "Add items", name: dialogTitle("src/pages/PlayFilesPage.tsx", "Add items") },
  {
    selector: "Choose source",
    name: elementText("src/components/itemSelection/ItemSelectionDialog.tsx", "Choose source"),
  },
];

describe("iOS CI flow anchors are all bound to production", () => {
  const ciFlowPaths = () => ciFlowNames().map((name) => path.join(maestroRoot, `${name}.yaml`));

  it("follows runFlow into the subflows the CI flows depend on", () => {
    const closure = flowClosure(path.join(maestroRoot, "ios-secure-storage-persist.yaml")).map((file) =>
      path.relative(maestroRoot, file),
    );

    // ios-secure-storage-persist -> ios-open-play-add-items -> launch-and-wait -> continue-demo.
    expect(closure).toContain("ios-secure-storage-persist.yaml");
    expect(closure).toContain(path.join("subflows", "ios-open-play-add-items.yaml"));
    expect(closure).toContain(path.join("subflows", "launch-and-wait.yaml"));
  });

  it("counts assertions, waits and required taps but not optional ones", () => {
    const out: string[] = [];
    collectSteeringSelectors(
      [
        { assertVisible: "Fatal" },
        { tapOn: { text: "Dismissed", optional: true } },
        { extendedWaitUntil: { visible: "Waited", timeout: 1 } },
        { extendedWaitUntil: { visible: "Skipped", optional: true } },
      ],
      out,
    );

    expect(out).toEqual(["Fatal", "Waited"]);
  });

  it("derives every steering anchor of every CI flow from production", () => {
    const derivations = anchorDerivations();
    const derived = new Map(derivations.map((entry) => [entry.selector, entry.name]));

    // Every derivation matches the production string it was read from.
    for (const { selector, name } of derivations) {
      expect(matchesWholeText(selector, name), `${selector} does not match production's "${name}"`).toBe(true);
    }
    // The alternation anchors are checked against their own production strings above.
    const checkedElsewhere = new Set([
      PLAY_ANCHOR,
      FEATURE_GROUP_ANCHOR,
      DEMO_CONTINUE_ANCHOR,
      DEMO_OFFER_ANCHOR,
      WELCOME_ANCHOR,
      WELCOME_CHOICE_ANCHOR,
      WELCOME_DEMO_ANCHOR,
    ]);

    const unbound: string[] = [];
    for (const flow of ciFlowPaths()) {
      for (const selector of steeringSelectorsOf(flow)) {
        if (!derived.has(selector) && !checkedElsewhere.has(selector)) {
          unbound.push(`${path.relative(maestroRoot, flow)}: ${selector}`);
        }
      }
    }

    expect(unbound, "a CI flow steers on an anchor no test binds to production").toEqual([]);
  });

  it("binds the Demo Mode anchors to the Demo Mode offer and to the welcome that answers for it on a first run", () => {
    expect(elementText("src/components/DemoModeInterstitial.tsx", "Continue in Demo Mode")).toBe(
      "Continue in Demo Mode",
    );
    expect(matchesWholeText(DEMO_OFFER_ANCHOR, "Continue in Demo Mode")).toBe(true);
    expect(matchesWholeText(DEMO_CONTINUE_ANCHOR, "Continue in Demo Mode")).toBe(true);

    for (const variantId of ["c64commander", "c64u-remote"]) {
      const copy = welcomeCopy(variantId, "App name");
      expect(matchesWholeText(WELCOME_ANCHOR, copy.intro.title), copy.intro.title).toBe(true);
      expect(matchesWholeText(WELCOME_CHOICE_ANCHOR, copy.choose.title)).toBe(true);
      expect(matchesWholeText(WELCOME_DEMO_ANCHOR, copy.demo.title)).toBe(true);
      for (const title of [copy.intro.title, copy.choose.title, copy.demo.title]) {
        expect(matchesWholeText(DEMO_CONTINUE_ANCHOR, title)).toBe(true);
      }
    }
  });

  it("binds the welcome's Demo Mode card to the words the flow taps, and Next and the tour's Skip label to production", () => {
    const { choose, footer } = welcomeCopy("c64commander", "App name");
    // A card is one button holding its title and its line, so the flow matches the title and a wildcard.
    expect(matchesWholeText("Try Demo Mode.*", `${choose.demo.title} ${choose.demo.line}`)).toBe(true);
    expect(matchesWholeText("Try Demo Mode.*", `${choose.demo.title}${choose.demo.line}`)).toBe(true);
    expect(footer.next).toBe("Next");
    expect(readSource("src/components/tour/TourDriver.tsx")).toContain('testIdPrefix="tour"');
    expect(readSource(".maestro/subflows/continue-demo.yaml")).toContain('tapOn: "Try Demo Mode.*"');
    expect(readSource(".maestro/subflows/dismiss-tour.yaml")).toContain('text: "Skip tour"');
    expect(readSource("src/components/guided/GuidedPanelFooter.tsx")).toContain(
      'aria-label={testIdPrefix === "tour" ? "Skip tour" : undefined}',
    );
  });

  it("proves the C64U source anchor matches the name the Play page gives the mock's product", () => {
    // ItemSelectionDialog names the button after the source's own name, and the Play page names the
    // source after the connected product, so the anchor holds only while the iOS mock reports a C64U.
    const dialog = readSource("src/components/itemSelection/ItemSelectionDialog.tsx");
    expect(dialog).toContain(
      "aria-label={`Add file / folder from ${c64UltimateSource?.name?.trim() || SOURCE_LABELS.c64u}`}",
    );
    expect(SOURCE_LABELS.c64u).toBe("C64U");

    const playPage = readSource("src/pages/PlayFilesPage.tsx");
    expect(playPage).toContain("useUltimateSourceLocation(status.deviceInfo?.product,");
    const mockProduct = /product:\s*"([^"]+)"/.exec(readSource("scripts/maestro-external-mock.mjs"))?.[1];
    expect(mockProduct).toBe("C64 Ultimate");
    expect(resolveUltimateSourceName(mockProduct)).toBe("C64U");
    expect(resolveUltimateSourceName(null)).toBe("C64U");
  });
});

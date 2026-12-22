import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { load } from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runGh } from "../../../scripts/release/github-releases.mjs";
import { ensureDraftRelease } from "../../../scripts/release/ensure-draft-release.mjs";
import {
  MANUAL_TAG_GLOBS,
  manualRunsForTag,
  missingReleaseAssets,
  publishWhenComplete,
  requiredReleaseAssets,
  resolveRequirements,
} from "../../../scripts/release/publish-when-complete.mjs";

const commander = { id: "c64commander", exportedFileBasename: "c64commander", publishToGooglePlay: true };
const remote = { id: "c64u-remote", exportedFileBasename: "c64u-remote", publishToGooglePlay: false };

const allCommanderAssets = (tag: string) => [
  `c64commander-${tag}-android.apk`,
  `c64commander-${tag}-android-next-prev.apk`,
  "c64commander-android-version.txt",
  `c64commander-${tag}-android-play.aab`,
  `c64commander-${tag}-ios.ipa`,
  `c64commander-${tag}-manual.pdf`,
];

describe("missingReleaseAssets", () => {
  it("reports nothing when every Android, iOS and manual asset of a stable tag is present", () => {
    expect(
      missingReleaseAssets({
        tag: "1.2.7",
        variants: [commander],
        iosBasename: "c64commander",
        assets: allCommanderAssets("1.2.7"),
      }),
    ).toEqual([]);
  });

  it("reports the iOS and manual assets while only the Android assets are attached", () => {
    expect(
      missingReleaseAssets({
        tag: "1.2.7-rc1",
        variants: [commander],
        iosBasename: "c64commander",
        assets: allCommanderAssets("1.2.7-rc1").slice(0, 4),
      }),
    ).toEqual(["c64commander-1.2.7-rc1-ios.ipa", "c64commander-1.2.7-rc1-manual.pdf"]);
  });

  it("reports the Android assets while only the iOS and manual assets are attached", () => {
    expect(
      missingReleaseAssets({
        tag: "1.2.7",
        variants: [commander],
        iosBasename: "c64commander",
        assets: allCommanderAssets("1.2.7").slice(4),
      }),
    ).toEqual([
      "c64commander-1.2.7-android.apk",
      "c64commander-1.2.7-android-next-prev.apk",
      "c64commander-android-version.txt",
      "c64commander-1.2.7-android-play.aab",
    ]);
  });

  it("does not require an AAB for a variant that does not publish to Google Play", () => {
    expect(requiredReleaseAssets({ tag: "1.2.7", variants: [remote], manualBasename: null })).toEqual([
      "c64u-remote-1.2.7-android.apk",
      "c64u-remote-1.2.7-android-next-prev.apk",
      "c64u-remote-android-version.txt",
    ]);
  });

  it("requires the assets of every release variant", () => {
    const missing = missingReleaseAssets({
      tag: "1.2.7",
      variants: [commander, remote],
      assets: [],
      manualBasename: null,
    });
    expect(missing).toContain("c64commander-1.2.7-android-play.aab");
    expect(missing).toContain("c64u-remote-1.2.7-android.apk");
  });

  it("does not require an iOS asset when the default variant has no iOS platform", () => {
    expect(requiredReleaseAssets({ tag: "1.2.7", variants: [commander], iosBasename: null })).not.toContain(
      "c64commander-1.2.7-ios.ipa",
    );
  });

  it("does not require the manual for a tag that manual.yaml does not run for", () => {
    expect(requiredReleaseAssets({ tag: "v1.2.7", variants: [commander] })).not.toContain(
      "c64commander-v1.2.7-manual.pdf",
    );
  });

  it("requires the version file, so a release cannot be published without it", () => {
    expect(
      missingReleaseAssets({
        tag: "1.2.7",
        variants: [commander],
        iosBasename: "c64commander",
        assets: allCommanderAssets("1.2.7").filter((name) => !name.endsWith("-android-version.txt")),
      }),
    ).toEqual(["c64commander-android-version.txt"]);
  });

  it("ignores assets that are not required", () => {
    expect(
      missingReleaseAssets({
        tag: "1.2.7",
        variants: [remote],
        manualBasename: null,
        assets: [
          "c64u-remote-1.2.7-android.apk",
          "c64u-remote-1.2.7-android-next-prev.apk",
          "c64u-remote-android-version.txt",
          "extra.txt",
        ],
      }),
    ).toEqual([]);
  });
});

describe("manual tag selection", () => {
  it("matches the tag filter in manual.yaml", () => {
    const workflow = load(readFileSync(path.resolve(process.cwd(), ".github/workflows/manual.yaml"), "utf8")) as {
      on: { push: { tags: string[] } };
    };
    expect(MANUAL_TAG_GLOBS).toEqual(workflow.on.push.tags);
  });

  it.each(["1.2.7", "10.20.30", "1.2.7-rc1", "1.2.7-rc12"])("runs for %s", (tag) => {
    expect(manualRunsForTag(tag)).toBe(true);
  });

  it.each(["v1.2.7", "1.2", "1.2.7-beta1", "1.2.7-rc", "1.2.7-rc1-extra", "1x2.7.0"])("does not run for %s", (tag) => {
    expect(manualRunsForTag(tag)).toBe(false);
  });
});

describe("resolveRequirements", () => {
  const config = {
    repo: { defaultVariant: "c64commander", publishDefaults: { release: ["c64commander"] } },
    variants: {
      c64commander: { ...commander, platform: { ios: { bundleId: "x" } } },
      "c64u-remote": { ...remote, platform: {} },
    },
  };

  it("uses the release publish defaults and the iOS asset of the default variant", () => {
    expect(resolveRequirements({ config, variantIds: [] })).toEqual({
      variants: [config.variants.c64commander],
      iosBasename: "c64commander",
    });
  });

  it("uses the variants it is given instead of the defaults", () => {
    expect(resolveRequirements({ config, variantIds: ["c64u-remote"] }).variants).toEqual([
      config.variants["c64u-remote"],
    ]);
  });

  it("rejects a variant that does not exist", () => {
    expect(() => resolveRequirements({ config, variantIds: ["nope"] })).toThrow('unknown release variant "nope"');
  });
});

type FakeRelease = {
  id: number;
  tag_name: string;
  draft: boolean;
  assets: { name: string; state: string }[];
};

const release = (id: number, assets: string[], draft = true): FakeRelease => ({
  id,
  tag_name: "1.2.7-rc1",
  draft,
  assets: assets.map((name) => ({ name, state: "uploaded" })),
});

const noWait = () => undefined;

const fakeGh = (releases: FakeRelease[]) => {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    if (args[0] === "api" && args.includes("--paginate")) {
      return JSON.stringify([releases]);
    }
    const byId = releases.find((candidate) => args.length === 2 && args[1] === `repos/o/r/releases/${candidate.id}`);
    return byId ? JSON.stringify(byId) : "";
  };
  return { gh, calls };
};

/* A releases list that answers from before the release existed, or before its last upload. */
const laggingList = (gh: (args: string[]) => string, staleAnswers: string[]) => (args: string[]) =>
  args.includes("--paginate") && staleAnswers.length > 0 ? staleAnswers.shift()! : gh(args);

describe("a releases list that lags", () => {
  const tag = "1.2.7-rc1";
  const requirements = { variants: [remote], iosBasename: null, manualBasename: null };
  const complete = [
    "c64u-remote-1.2.7-rc1-android.apk",
    "c64u-remote-1.2.7-rc1-android-next-prev.apk",
    "c64u-remote-android-version.txt",
  ];
  const nothing = JSON.stringify([[]]);

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("finds the draft it has just created once the list catches up", () => {
    const { gh } = fakeGh([release(7, [])]);
    const lagging = laggingList(gh, [nothing, nothing, nothing]);

    expect(ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh: lagging, sleep: noWait }).id).toBe(7);
  });

  it("publishes by the assets of the release itself, not by a stale list entry", () => {
    const { gh } = fakeGh([release(7, complete)]);
    const lagging = laggingList(gh, [JSON.stringify([[release(7, [])]])]);

    expect(publishWhenComplete({ tag, repo: "o/r", requirements, gh: lagging, sleep: noWait })).toBe("published");
  });
});

describe("publishWhenComplete", () => {
  const requirements = { variants: [remote], iosBasename: null, manualBasename: null };
  const tag = "1.2.7-rc1";
  const complete = [
    "c64u-remote-1.2.7-rc1-android.apk",
    "c64u-remote-1.2.7-rc1-android-next-prev.apk",
    "c64u-remote-android-version.txt",
  ];

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("publishes a complete draft as a prerelease for an rc tag", () => {
    const { gh, calls } = fakeGh([release(7, complete)]);
    expect(publishWhenComplete({ tag, repo: "o/r", requirements: { ...requirements, manualBasename: null }, gh })).toBe(
      "published",
    );
    expect(calls.at(-1)).toEqual([
      "api",
      "--method",
      "PATCH",
      "repos/o/r/releases/7",
      "-F",
      "draft=false",
      "-F",
      "prerelease=true",
    ]);
  });

  it("leaves a draft with missing assets unpublished", () => {
    const { gh, calls } = fakeGh([release(7, complete.slice(0, 1))]);
    expect(publishWhenComplete({ tag, repo: "o/r", requirements, gh })).toBe("incomplete");
    expect(calls.some((args) => args.includes("PATCH"))).toBe(false);
  });

  it("does not count an asset whose upload has not finished", () => {
    const partial = release(7, complete);
    partial.assets[1].state = "starter";
    const { gh } = fakeGh([partial]);
    expect(publishWhenComplete({ tag, repo: "o/r", requirements, gh })).toBe("incomplete");
  });

  it("does nothing for a release that is already published", () => {
    const { gh, calls } = fakeGh([release(7, complete, false)]);
    expect(publishWhenComplete({ tag, repo: "o/r", requirements, gh })).toBe("already-published");
    expect(calls.some((args) => args.includes("PATCH"))).toBe(false);
  });

  it("works on the draft with the lowest id when a tag has duplicate drafts", () => {
    const { gh, calls } = fakeGh([release(9, []), release(7, complete)]);
    expect(publishWhenComplete({ tag, repo: "o/r", requirements, gh })).toBe("published");
    expect(calls.at(-1)).toContain("repos/o/r/releases/7");
  });

  it("fails when the tag has no release", () => {
    const { gh } = fakeGh([]);
    expect(() => publishWhenComplete({ tag, repo: "o/r", requirements, gh, sleep: noWait })).toThrow(
      "no release found for 1.2.7-rc1",
    );
  });
});

describe("ensureDraftRelease", () => {
  const tag = "1.2.7-rc1";

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const statefulGh = (initial: FakeRelease[], onCreate: (releases: FakeRelease[]) => void) => {
    const releases = [...initial];
    const calls: string[][] = [];
    const gh = (args: string[]) => {
      calls.push(args);
      if (args[0] === "api" && args.includes("--paginate")) {
        return JSON.stringify([releases]);
      }
      if (args[0] === "release" && args[1] === "create") {
        onCreate(releases);
      }
      if (args[0] === "api" && args.includes("DELETE")) {
        const id = Number(args.at(-1)?.split("/").at(-1));
        releases.splice(
          releases.findIndex((entry) => entry.id === id),
          1,
        );
      }
      return "";
    };
    return { gh, calls, releases };
  };

  it("creates a draft prerelease for an rc tag when none exists", () => {
    const { gh, calls } = statefulGh([], (releases) => releases.push(release(5, [])));
    ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh });
    expect(calls.find((args) => args[0] === "release")).toEqual([
      "release",
      "create",
      tag,
      "--target",
      "abc",
      "--verify-tag",
      "--draft",
      "--generate-notes",
      "--prerelease",
    ]);
  });

  it("creates a draft that is not a prerelease for a stable tag", () => {
    const { gh, calls } = statefulGh([], (releases) => releases.push({ ...release(5, []), tag_name: "1.2.7" }));
    ensureDraftRelease({ tag: "1.2.7", repo: "o/r", sha: "abc", gh });
    const create = calls.find((args) => args[0] === "release") ?? [];
    expect(create).toContain("--draft");
    expect(create).not.toContain("--prerelease");
  });

  it("does not create a second release when a draft exists already", () => {
    const { gh, calls } = statefulGh([release(5, [])], () => undefined);
    expect(ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh }).id).toBe(5);
    expect(calls.some((args) => args[0] === "release")).toBe(false);
  });

  it("uses the release another workflow created when its own creation failed", () => {
    const { gh } = statefulGh([], (releases) => {
      releases.push(release(5, []));
      throw new Error("tag_name already exists");
    });
    expect(ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh }).id).toBe(5);
  });

  it("fails with the creation error when no release exists afterwards", () => {
    const { gh } = statefulGh([], () => undefined);
    const failingGh = (args: string[]) => {
      if (args[0] === "release") {
        throw new Error("gh release create failed: HTTP 403");
      }
      return gh(args);
    };
    expect(() => ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh: failingGh, sleep: noWait })).toThrow(
      "could not create a draft release for 1.2.7-rc1: gh release create failed: HTTP 403",
    );
  });

  it("removes the empty duplicate draft that a concurrent creation left behind", () => {
    const { gh, releases } = statefulGh([], (all) => all.push(release(9, []), release(5, [])));
    expect(ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh }).id).toBe(5);
    expect(releases.map((entry) => entry.id)).toEqual([5]);
  });

  it("keeps a duplicate draft that already holds assets", () => {
    const { gh, releases } = statefulGh([], (all) => all.push(release(9, ["a.apk"]), release(5, [])));
    ensureDraftRelease({ tag, repo: "o/r", sha: "abc", gh });
    expect(releases.map((entry) => entry.id)).toEqual([9, 5]);
  });
});

describe("runGh", () => {
  it("returns output larger than the default child process buffer of one megabyte", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "fake-gh-"));
    const fakeGhPath = path.join(directory, "gh");
    writeFileSync(fakeGhPath, "#!/bin/sh\nhead -c 3000000 /dev/zero | tr '\\0' 'x'\n");
    chmodSync(fakeGhPath, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${directory}${path.delimiter}${originalPath}`;
    try {
      expect(runGh(["api", "releases"]).length).toBe(3_000_000);
    } finally {
      process.env.PATH = originalPath;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("names the failed command and its error output", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "fake-gh-"));
    const fakeGhPath = path.join(directory, "gh");
    writeFileSync(fakeGhPath, "#!/bin/sh\necho 'HTTP 403' >&2\nexit 1\n");
    chmodSync(fakeGhPath, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${directory}${path.delimiter}${originalPath}`;
    try {
      expect(() => runGh(["release", "create", "1.2.7"])).toThrow("gh release create 1.2.7 failed: HTTP 403");
    } finally {
      process.env.PATH = originalPath;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

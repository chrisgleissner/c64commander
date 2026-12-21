/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";

import {
  hasInjectedBuildVersion,
  normalizeReleaseVersion,
  resolveBuildAppVersion,
  resolveBuildTagName,
  resolveReproducibleBuildTime,
} from "@/lib/buildVersion";

describe("buildVersion", () => {
  describe("normalizeReleaseVersion", () => {
    it("preserves the exact version string", () => {
      expect(normalizeReleaseVersion("v0.6.4-rc5")).toBe("v0.6.4-rc5");
    });
  });

  describe("resolveBuildAppVersion", () => {
    it("prefers an explicit VITE_APP_VERSION over package.json", () => {
      expect(
        resolveBuildAppVersion({
          env: { VITE_APP_VERSION: "v0.6.4-rc5" },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("v0.6.4-rc5");
    });

    it("uses the GitHub tag version during tag-triggered builds", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            GITHUB_REF_TYPE: "tag",
            GITHUB_REF_NAME: "0.6.4-rc5",
          },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("0.6.4-rc5");
    });

    it("falls back to refs/tags when ref type is unavailable", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            GITHUB_REF: "refs/tags/v0.6.4-rc5",
          },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("v0.6.4-rc5");
    });

    it("falls back to the package version for non-tag builds", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            GITHUB_REF_TYPE: "branch",
            GITHUB_REF_NAME: "main",
          },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("0.6.4-rc4");
    });

    it("prefers the generated source label over package.json for non-tag builds", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            GITHUB_REF_TYPE: "branch",
            GITHUB_REF_NAME: "main",
          },
          generatedVersion: "0.8.9-rc2-7011a",
          packageVersion: "0.8.8",
        }),
      ).toBe("0.8.9-rc2-7011a");
    });

    it("falls back to VERSION_NAME when VITE_APP_VERSION is absent", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            VERSION_NAME: " v0.6.4-android ",
          },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("v0.6.4-android");
    });

    it("falls back to APP_VERSION when no higher-priority injected version exists", () => {
      expect(
        resolveBuildAppVersion({
          env: {
            APP_VERSION: " 0.6.4-web ",
          },
          packageVersion: "0.6.4-rc4",
        }),
      ).toBe("0.6.4-web");
    });

    it("detects injected build versions from tag context", () => {
      expect(
        hasInjectedBuildVersion({
          GITHUB_REF_TYPE: "tag",
          GITHUB_REF_NAME: "0.6.4-rc5",
        }),
      ).toBe(true);
    });

    it("does not treat branch builds as injected release versions", () => {
      expect(
        hasInjectedBuildVersion({
          GITHUB_REF_TYPE: "branch",
          GITHUB_REF_NAME: "main",
        }),
      ).toBe(false);
    });

    it("treats APP_VERSION as an injected build version", () => {
      expect(
        hasInjectedBuildVersion({
          APP_VERSION: "0.6.4-web",
        }),
      ).toBe(true);
    });

    it("detects no injected build version when called without arguments", () => {
      expect(hasInjectedBuildVersion()).toBe(false);
    });
  });

  describe("resolveBuildTagName", () => {
    it("returns empty string when called without arguments", () => {
      expect(resolveBuildTagName()).toBe("");
    });

    it("returns empty string when GITHUB_REF_TYPE is tag but GITHUB_REF_NAME is absent", () => {
      expect(resolveBuildTagName({ GITHUB_REF_TYPE: "tag" })).toBe("");
    });

    it("returns empty string when GITHUB_REF_TYPE is tag but GITHUB_REF_NAME is empty", () => {
      expect(resolveBuildTagName({ GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "" })).toBe("");
    });
  });

  describe("resolveBuildAppVersion", () => {
    it("returns empty string when called with an empty object using all defaults", () => {
      expect(resolveBuildAppVersion({})).toBe("");
    });
  });
});

describe("resolveReproducibleBuildTime", () => {
  const wallClock = () => new Date("2030-01-01T00:00:00.000Z");

  it("uses the commit time when nothing explicit is set, so two builds of one commit agree", () => {
    const first = resolveReproducibleBuildTime({ commitTime: "2026-12-20T10:11:12+01:00", now: wallClock });
    const second = resolveReproducibleBuildTime({
      commitTime: "2026-12-20T10:11:12+01:00",
      now: () => new Date("2031-06-01T00:00:00.000Z"),
    });
    expect(first).toBe("2026-12-20T09:11:12.000Z");
    expect(second).toBe(first);
  });

  it("prefers SOURCE_DATE_EPOCH over the commit time", () => {
    expect(
      resolveReproducibleBuildTime({
        env: { SOURCE_DATE_EPOCH: "1766224272" },
        commitTime: "2026-12-20T10:11:12+01:00",
        now: wallClock,
      }),
    ).toBe("2025-12-20T09:51:12.000Z");
  });

  it("prefers an explicit VITE_BUILD_TIME over everything else", () => {
    expect(
      resolveReproducibleBuildTime({
        env: { VITE_BUILD_TIME: "2026-10-02T09:36:23Z", SOURCE_DATE_EPOCH: "1766224272" },
        commitTime: "2026-12-20T10:11:12+01:00",
        now: wallClock,
      }),
    ).toBe("2026-10-02T09:36:23Z");
  });

  it("falls back to the clock when called without an environment or a commit time", () => {
    const before = Date.now();
    const resolved = resolveReproducibleBuildTime({});
    expect(Date.parse(resolved)).toBeGreaterThanOrEqual(before);
    expect(resolved).toBe(new Date(resolved).toISOString());
  });

  it("ignores a malformed SOURCE_DATE_EPOCH and an unparseable commit time, falling back to the clock", () => {
    expect(
      resolveReproducibleBuildTime({ env: { SOURCE_DATE_EPOCH: "soon" }, commitTime: "not a date", now: wallClock }),
    ).toBe("2030-01-01T00:00:00.000Z");
  });
});

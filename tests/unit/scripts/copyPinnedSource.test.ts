/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const helper = path.resolve(process.cwd(), "android/scripts/copy-pinned-source.sh");

describe("copying a pinned source submodule", () => {
  let root: string;
  let source: string;
  let destination: string;
  let revision: string;

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", source, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      encoding: "utf8",
    }).trim();
  const copy = (pinned: string) =>
    spawnSync(
      "bash",
      ["-c", 'set -e; source "$0"; copy_pinned_source "$1" "$2" "$3"', helper, source, pinned, destination],
      {
        encoding: "utf8",
      },
    );

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "pinned-source-"));
    source = path.join(root, "source");
    destination = path.join(root, "destination");
    mkdirSync(source);
    writeFileSync(path.join(source, "file.c"), "int x;\n");
    git("init", "-q");
    git("add", "file.c");
    git("commit", "-qm", "source", "--no-gpg-sign", "--no-verify");
    revision = git("rev-parse", "HEAD");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("copies the pinned commit without its git metadata", () => {
    expect(copy(revision).status).toBe(0);
    expect(existsSync(path.join(destination, "file.c"))).toBe(true);
    expect(existsSync(path.join(destination, ".git"))).toBe(false);
  });

  it("rejects a checkout at another commit", () => {
    const result = copy("0".repeat(40));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("expected " + "0".repeat(40));
  });

  it("rejects a modified checkout", () => {
    writeFileSync(path.join(source, "file.c"), "int y;\n");
    const result = copy(revision);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("has local changes");
  });

  it("names the command to run when the submodule is not checked out", () => {
    rmSync(source, { recursive: true });
    mkdirSync(source);
    const result = copy(revision);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("git submodule update --init");
  });

  it("copies a source tree that has no git metadata", () => {
    rmSync(path.join(source, ".git"), { recursive: true });
    expect(copy(revision).status).toBe(0);
    expect(existsSync(path.join(destination, "file.c"))).toBe(true);
  });
});

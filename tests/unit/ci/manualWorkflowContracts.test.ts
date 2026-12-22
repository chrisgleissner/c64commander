import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

/**
 * The manual is typeset in its own workflow and attached to the draft release for the tag. The
 * android and ios workflows attach their assets to the same draft, and whichever workflow
 * finishes last publishes it. The manual therefore creates the draft when it is the first to
 * finish, instead of waiting for the android workflow to create it.
 */

const repoRoot = process.cwd();
const source = readFileSync(path.join(repoRoot, ".github/workflows/manual.yaml"), "utf8");
const workflow = yaml.load(source) as {
  on: { push?: { tags?: string[] }; workflow_dispatch?: unknown };
  jobs: Record<string, { "timeout-minutes"?: number }>;
};

describe("the manual workflow", () => {
  it("attaches the manual to a draft release it creates when none exists, without waiting", () => {
    const ensureIndex = source.indexOf('node scripts/release/ensure-draft-release.mjs "$TAG"');
    const uploadIndex = source.indexOf('gh release upload "$TAG"');
    const publishIndex = source.indexOf('node scripts/release/publish-when-complete.mjs "$TAG"');

    expect(ensureIndex).toBeGreaterThan(-1);
    expect(uploadIndex).toBeGreaterThan(ensureIndex);
    expect(publishIndex).toBeGreaterThan(uploadIndex);
    expect(source).not.toMatch(/^\s*sleep \d+$/m);
  });

  it("runs on the tags that produce a release", () => {
    const tags = workflow.on.push?.tags ?? [];
    expect(tags).toContain("[0-9]+.[0-9]+.[0-9]+");
    expect(tags, "release candidates are published too").toContain("[0-9]+.[0-9]+.[0-9]+-rc[0-9]+");
  });

  it("can be run on demand", () => {
    expect(workflow.on).toHaveProperty("workflow_dispatch");
  });

  it("attaches the manual only after checking it is a whole PDF", () => {
    const checkIndex = source.indexOf("Check the typeset output");
    const attachIndex = source.indexOf("Attach the manual to the release");
    expect(checkIndex).toBeGreaterThan(-1);
    expect(attachIndex).toBeGreaterThan(checkIndex);

    expect(source).toContain("head -c 5 \"$PDF\" | grep -q '%PDF-'");
    expect(source).toContain('pdffonts "$PDF" | grep -q IBMPlex');
  });
});

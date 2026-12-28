/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

import dynamicViewportFallback from "../../../scripts/postcss-dynamic-viewport-fallback.mjs";
import postcssConfig from "../../../postcss.config.js";

const run = (css: string) => postcss([dynamicViewportFallback()]).process(css, { from: undefined }).css;

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe("dynamic viewport fallback", () => {
  it("leaves the rule readable by old browsers and puts the dynamic value behind @supports", () => {
    const root = postcss.parse(run(".a{height:calc(100dvh - var(--bar));color:red}.b{left:50dvw}"));
    const output = root.nodes.map((node) => node.toString().replace(/\s+/g, ""));

    expect(output).toEqual([
      ".a{height:calc(100vh-var(--bar));color:red}",
      "@supports(height:100dvh){.a{height:calc(100dvh-var(--bar))}}",
      ".b{left:50vw}",
      "@supports(height:100dvh){.b{left:50dvw}}",
    ]);
  });

  it("handles custom properties, nested at-rules and importance", () => {
    const css = run("@media (min-width:1px){:root{--h:100svh}.c{height:1lvh!important}}").replace(/\s+/g, "");

    expect(css).toContain(":root{--h:100vh}@supports(height:100dvh){:root{--h:100svh}}");
    expect(css).toContain(".c{height:1vh!important}@supports(height:100dvh){.c{height:1lvh!important}}");
  });

  it("does not touch other declarations, keyframes, or its own output", () => {
    const untouched = ".a{height:100vh}@keyframes x{to{height:1dvh}}";

    expect(run(untouched)).toBe(untouched);
    const once = run(".a{height:1dvh}");
    expect(run(once)).toBe(once);
  });

  it("is part of the build's PostCSS plugins", () => {
    const names = postcssConfig.plugins.map((plugin) => (plugin as { postcssPlugin?: string }).postcssPlugin);

    expect(names).toContain("dynamic-viewport-fallback");
  });

  it("is not bypassed by a dynamic unit outside a Tailwind class, which PostCSS never sees", () => {
    const offenders = sources("src").filter((path) => {
      const code = readFileSync(path, "utf8")
        .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
        .replace(/-\[[^\]\s]*\]/g, "");
      return /\d[dsl](vh|vw|vmin|vmax)\b/.test(code);
    });

    expect(offenders).toEqual([]);
  });
});

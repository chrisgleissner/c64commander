/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

const DYNAMIC_UNIT = /(\d*\.?\d+)[dsl](vh|vw|vmin|vmax)\b/g;
const SUPPORTS = "(height: 100dvh)";

const isHandledOrExempt = (rule) => {
  for (let node = rule.parent; node; node = node.parent) {
    if (node.type !== "atrule") continue;
    if (node.name.endsWith("keyframes")) return true;
    if (node.name === "supports" && node.params === SUPPORTS) return true;
  }
  return false;
};

/**
 * Dynamic viewport units need Chrome 108. An older WebView drops the declaration, which left the whole
 * page 0 px tall. Declaring `vh` first and `dvh` second is not enough: a value containing `var()` is
 * accepted at parse time and only fails when computed, so the earlier line is never used. The modern
 * value therefore goes into `@supports`, and the rule itself keeps the value every browser reads.
 */
export default function dynamicViewportFallback() {
  return {
    postcssPlugin: "dynamic-viewport-fallback",
    OnceExit(root, { AtRule }) {
      root.walkRules((rule) => {
        if (isHandledOrExempt(rule)) return;
        const dynamic = rule.nodes.filter((node) => node.type === "decl" && node.value.match(DYNAMIC_UNIT));
        if (!dynamic.length) return;
        // Keep later overrides (including shorthands) in their original cascade order.
        const modern = rule.clone();
        for (const decl of dynamic) decl.value = decl.value.replace(DYNAMIC_UNIT, "$1$2");
        rule.after(new AtRule({ name: "supports", params: SUPPORTS, nodes: [modern] }));
      });
    },
  };
}
dynamicViewportFallback.postcss = true;

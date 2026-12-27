/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const readMain = (...parts: string[]) =>
  readFileSync(path.resolve(process.cwd(), "android", "app", "src", "main", ...parts), "utf8");

const MANIFESTS = ["AndroidManifest.xml", "AndroidManifest.no-background.xml"];
const PLUGINS = ["FolderPickerPlugin.kt", "GalleryPlugin.kt"];

const queriedActions = (file: string) => {
  const manifest = new DOMParser().parseFromString(readMain(file), "text/xml");
  return Array.from(manifest.querySelectorAll("queries > intent > action"), (action) =>
    action.getAttribute("android:name"),
  );
};

/*
 * Android 11+ answers resolveActivity() with null for any intent the manifest does not query, so a
 * picker that the plugins probe for and the manifest omits is reported as missing on every phone.
 */
describe("android document picker visibility", () => {
  it.each(MANIFESTS.flatMap((manifest) => PLUGINS.map((plugin) => [manifest, plugin])))(
    "%s queries every picker that %s probes for",
    (manifest, file) => {
      const source = readMain("java", "uk", "gleissner", "c64commander", file);
      const probed = Array.from(source.matchAll(/Intent\.ACTION_(\w*DOCUMENT\w*)/g), ([, name]) => name);

      expect(probed.length).toBeGreaterThan(0);
      for (const name of probed) {
        expect(queriedActions(manifest)).toContain(`android.intent.action.${name}`);
      }
    },
  );
});

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = join(__dirname, "../../../../src");

const CALLS: Record<string, RegExp> = {
  "fetch(": /(?<![.\w])(?:await |return |= |\()fetch\(/g,
  "CapacitorHttp.": /CapacitorHttp\.\w+\(/g,
  "Filesystem.downloadFile(": /Filesystem\.downloadFile\(/g,
  "new WebSocket(": /new WebSocket\(/g,
  "new XMLHttpRequest": /new XMLHttpRequest/g,
  "new EventSource(": /new EventSource\(/g,
  "sendBeacon(": /sendBeacon\(/g,
};

type Allowed = Record<string, Record<string, number>>;

/**
 * Calls that are not internet requests of the app itself, with the reason each stays on the plain call. Everything
 * else that leaves the phone goes through `internetRequest` or `internetFetch`, which follow the default network
 * while the app is bound to the Wi-Fi of a C64.
 */
const NOT_INTERNET: Allowed = {
  // The C64: it is on the network the app is bound to.
  "lib/c64api.ts": { "fetch(": 2, "CapacitorHttp.": 1 },
  // The helper's own unbound path.
  "lib/network/internetRequest.ts": { "fetch(": 1, "CapacitorHttp.": 1 },
  // Files and addresses served by the app itself or by its web server.
  "pages/OpenSourceLicensesPage.tsx": { "fetch(": 1 },
  "lib/hvsc/hvscFilesystem.ts": { "fetch(": 1 },
  "lib/mock/mockConfig.ts": { "fetch(": 1 },
  "lib/diagnostics/webServerLogs.ts": { "fetch(": 1 },
  "lib/sidRadio/sidRadio.worker.ts": { "fetch(": 1 },
  "lib/native/secureStorage.web.ts": { "fetch(": 1 },
  "lib/native/ftpClient.web.ts": { "fetch(": 1 },
  "lib/streams/streamReceiver.ts": { "new WebSocket(": 1 },
  // Android downloads the archive with the native resumable download, which opens its connection through
  // InternetConnections; this call is the fallback for the other platforms.
  "lib/hvsc/hvscDownload.ts": { "Filesystem.downloadFile(": 1 },
};

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) ? [path] : [];
  });

const countCalls = (): Allowed => {
  const found: Allowed = {};
  for (const path of sourceFiles(SOURCE_ROOT)) {
    const text = readFileSync(path, "utf8");
    for (const [name, pattern] of Object.entries(CALLS)) {
      const count = text.match(pattern)?.length ?? 0;
      if (count > 0) (found[relative(SOURCE_ROOT, path)] ??= {})[name] = count;
    }
  }
  return found;
};

const routedThroughTheHelper = (found: Allowed): Allowed =>
  Object.fromEntries(Object.entries(found).filter(([file]) => !(file in NOT_INTERNET)));

describe("internet call sites", () => {
  it("sends every request that is not allowlisted through the internet helper", () => {
    expect(
      routedThroughTheHelper(countCalls()),
      "A new fetch, CapacitorHttp, download, WebSocket or similar call was added. If it reaches the internet, use " +
        "internetRequest or internetFetch from @/lib/network/internetRequest; otherwise add it to NOT_INTERNET " +
        "with the reason.",
    ).toEqual({});
  });

  it("keeps the allowlist exact, so that a removed or added call in an allowlisted file is noticed", () => {
    const found = countCalls();
    const actual = Object.fromEntries(Object.keys(NOT_INTERNET).map((file) => [file, found[file] ?? {}]));

    expect(actual).toEqual(NOT_INTERNET);
  });

  it("recognizes each kind of call it guards against", () => {
    const samples: Record<string, string> = {
      "fetch(": "const r = await fetch(url);",
      "CapacitorHttp.": "CapacitorHttp.get({ url });",
      "Filesystem.downloadFile(": "Filesystem.downloadFile({ url });",
      "new WebSocket(": "new WebSocket(url);",
      "new XMLHttpRequest": "const x = new XMLHttpRequest();",
      "new EventSource(": "new EventSource(url);",
      "sendBeacon(": "navigator.sendBeacon(url);",
    };
    for (const [name, sample] of Object.entries(samples)) {
      expect(sample.match(CALLS[name]), name).not.toBeNull();
    }
    expect("failed to fetch(?! \\()".match(CALLS["fetch("])).toBeNull();
  });

  it("has the call sites of the 7 internet requests go through the helper", () => {
    const helperUsers = [
      "lib/hvsc/hvscReleaseService.ts",
      "lib/hvsc/hvscDownload.ts",
      "lib/hvsc/stilService.ts",
      "lib/archive/client.ts",
    ];
    for (const file of helperUsers) {
      const text = readFileSync(join(SOURCE_ROOT, file), "utf8");
      expect(text, file).toMatch(/internet(Request|Fetch)\(/);
      expect(text, file).toContain('from "@/lib/network/internetRequest"');
    }
  });
});

/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = join(__dirname, "../../../../src");

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self", "global"]);
const GUARDED_GLOBALS = new Set(["fetch", "XMLHttpRequest", "CapacitorHttp", "importScripts"]);
const GUARDED_CONSTRUCTORS = new Set(["WebSocket", "EventSource", "Image", "Audio"]);
const MEDIA_TAGS = new Set(["img", "audio", "video", "iframe", "script", "source", "embed", "link"]);
const ABSOLUTE_URL = /^(https?:)?\/\//i;

type Finding = { symbol: string; line: number };

const isGlobalObject = (node: ts.Node) => ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text);

const isNamePosition = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isImportSpecifier(parent) && parent.propertyName === node) return false;
  if (ts.isJsxAttribute(parent) && parent.name === node) return true;
  if (ts.isTypeQueryNode(parent)) return true;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  );
};

const literalText = (node: ts.Node | undefined): string | null =>
  node && (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

const constructorName = (expression: ts.Expression): string | null => {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression) && isGlobalObject(expression.expression)) return expression.name.text;
  return null;
};

/**
 * Every place a file reaches for a way to leave the phone other than the helpers in
 * `@/lib/network/internetRequest`: a reference to `fetch`, `XMLHttpRequest` or `CapacitorHttp` in any form
 * (call, alias, argument, array element, `window.fetch`, `globalThis["fetch"]`), and the constructors and
 * elements that load a URL by themselves.
 */
export const findInternetCallSites = (fileName: string, text: string): Finding[] => {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const syntaxErrors = (source as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (syntaxErrors.length > 0) {
    throw new Error(`Cannot scan ${fileName}: ${ts.flattenDiagnosticMessageText(syntaxErrors[0].messageText, " ")}`);
  }
  const findings: Finding[] = [];
  const add = (symbol: string, node: ts.Node) =>
    findings.push({ symbol, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && GUARDED_GLOBALS.has(node.text) && !isNamePosition(node)) {
      add(node.text, node);
    } else if (ts.isPropertyAccessExpression(node) && isGlobalObject(node.expression)) {
      if (GUARDED_GLOBALS.has(node.name.text)) add(node.name.text, node);
    } else if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "sendBeacon") add("sendBeacon", node);
      if (
        node.name.text === "downloadFile" &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "Filesystem"
      )
        add("Filesystem.downloadFile", node);
    } else if (ts.isElementAccessExpression(node) && isGlobalObject(node.expression)) {
      const key = literalText(node.argumentExpression);
      if (key !== null && GUARDED_GLOBALS.has(key)) add(key, node);
    } else if (ts.isNewExpression(node)) {
      const name = constructorName(node.expression);
      if (name !== null && GUARDED_CONSTRUCTORS.has(name)) add(`new ${name}`, node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      const tag = literalText(node.arguments[0]);
      if (method === "createElement" && tag !== null && MEDIA_TAGS.has(tag.toLowerCase()))
        add(`createElement(${tag})`, node);
    } else if (ts.isJsxOpeningLikeElement(node) && MEDIA_TAGS.has(node.tagName.getText(source))) {
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || attribute.name.getText(source) !== "src") continue;
        const value = attribute.initializer;
        const literal = value && ts.isJsxExpression(value) ? literalText(value.expression) : literalText(value);
        if (literal !== null && ABSOLUTE_URL.test(literal)) add(`<${node.tagName.getText(source)} src>`, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
};

type Counts = Record<string, Record<string, number>>;

type Allowance = { file: string; symbols: Record<string, number>; reason: string };

/**
 * References that are not internet requests of the app, each with its reason. Everything else that leaves the
 * phone goes through `internetRequest` or `internetFetch`, which follow the default network while the app is
 * bound to the Wi-Fi of a C64.
 */
const NOT_INTERNET: Allowance[] = [
  {
    file: "lib/c64api.ts",
    symbols: { fetch: 2, CapacitorHttp: 2 },
    reason: "The C64 REST client: the C64 is on the network the app is bound to.",
  },
  {
    file: "lib/network/internetRequest.ts",
    symbols: { fetch: 1, CapacitorHttp: 2 },
    reason: "The helper's own path for platforms other than Android.",
  },
  {
    file: "lib/archive/client.ts",
    symbols: { fetch: 2 },
    reason:
      "The default of an injectable fetch and the check that it is still the default. On a native platform the " +
      "default goes through internetRequest.",
  },
  {
    file: "lib/hvsc/hvscDownload.ts",
    symbols: { fetch: 1, "Filesystem.downloadFile": 1 },
    reason:
      "A guard for the existence of fetch, and the native resumable download, which opens its connection through " +
      "InternetConnections.",
  },
  {
    file: "lib/tracing/fetchTrace.ts",
    symbols: { fetch: 2 },
    reason: "Wraps window.fetch to record the requests that are made; it makes none itself.",
  },
  {
    file: "pages/OpenSourceLicensesPage.tsx",
    symbols: { fetch: 1 },
    reason: "A file served by the app itself.",
  },
  { file: "lib/hvsc/hvscFilesystem.ts", symbols: { fetch: 1 }, reason: "A file served by the app itself." },
  { file: "lib/mock/mockConfig.ts", symbols: { fetch: 1 }, reason: "A file served by the app itself." },
  {
    file: "lib/diagnostics/webServerLogs.ts",
    symbols: { fetch: 1 },
    reason: "The app's own web server, in the web build.",
  },
  { file: "lib/sidRadio/sidRadio.worker.ts", symbols: { fetch: 1 }, reason: "A bundled asset served by the app." },
  { file: "lib/native/secureStorage.web.ts", symbols: { fetch: 1 }, reason: "The app's own web server." },
  { file: "lib/native/ftpClient.web.ts", symbols: { fetch: 1 }, reason: "The app's own web server bridge." },
  {
    file: "lib/streams/streamReceiver.ts",
    symbols: { "new WebSocket": 1 },
    reason: "The browser build's stream bridge on the app's own web server.",
  },
];

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|d|generated)\.tsx?$/.test(name) ? [path] : [];
  });

let cachedCounts: Counts | null = null;

const countCallSites = (): Counts => {
  if (cachedCounts) return cachedCounts;
  const counts: Counts = {};
  for (const path of sourceFiles(SOURCE_ROOT)) {
    const file = relative(SOURCE_ROOT, path);
    for (const { symbol } of findInternetCallSites(file, readFileSync(path, "utf8"))) {
      const bySymbol = (counts[file] ??= {});
      bySymbol[symbol] = (bySymbol[symbol] ?? 0) + 1;
    }
  }
  cachedCounts = counts;
  return counts;
};

const allowedFiles = new Set(NOT_INTERNET.map((entry) => entry.file));

describe("internet call sites", () => {
  it("finds no request that leaves outside the internet helper and the allowlist", () => {
    const unlisted = Object.fromEntries(Object.entries(countCallSites()).filter(([file]) => !allowedFiles.has(file)));

    expect(
      unlisted,
      "A new fetch, XMLHttpRequest, CapacitorHttp, WebSocket or similar reference was added. If it reaches the " +
        "internet, use internetRequest or internetFetch from @/lib/network/internetRequest; otherwise add it to " +
        "NOT_INTERNET with the reason.",
    ).toEqual({});
  });

  it("keeps the allowlist exact, so that a removed or added reference in an allowlisted file is noticed", () => {
    const counts = countCallSites();

    for (const { file, symbols, reason } of NOT_INTERNET) {
      expect(reason.length, file).toBeGreaterThan(0);
      expect(counts[file] ?? {}, file).toEqual(symbols);
    }
  });

  it("has an allowlist entry only for a file that exists", () => {
    const existing = new Set(sourceFiles(SOURCE_ROOT).map((path) => relative(SOURCE_ROOT, path)));

    expect(NOT_INTERNET.filter((entry) => !existing.has(entry.file))).toEqual([]);
  });
});

describe("findInternetCallSites", () => {
  const symbols = (code: string) => findInternetCallSites("fixture.tsx", code).map((finding) => finding.symbol);

  it.each([
    ["a call", "const r = await fetch(url);", ["fetch"]],
    ["an arrow function that returns the call", "const load = () => fetch(u);", ["fetch"]],
    ["an array element", "const all = Promise.all([fetch(a), fetch(b)]);", ["fetch", "fetch"]],
    ["a ternary", "const r = ok ? fetch(a) : fetch(b);", ["fetch", "fetch"]],
    ["window.fetch", "window.fetch(url);", ["fetch"]],
    ["globalThis.fetch", "globalThis.fetch(url);", ["fetch"]],
    ["self.fetch", "self.fetch(url);", ["fetch"]],
    ["a bracket access", 'globalThis["fetch"](url);', ["fetch"]],
    ["an alias", "const f = fetch; f(url);", ["fetch"]],
    ["a destructured alias", "const { fetch: f } = window; const { fetch } = globalThis;", ["fetch"]],
    ["a shorthand property", "run({ fetch });", ["fetch"]],
    ["fetch passed as an argument", "retry(fetch, url);", ["fetch"]],
    ["XMLHttpRequest", "const x = new XMLHttpRequest();", ["XMLHttpRequest"]],
    ["window.XMLHttpRequest", "const x = new window.XMLHttpRequest();", ["XMLHttpRequest"]],
    ["CapacitorHttp.request", "await CapacitorHttp.request({ url });", ["CapacitorHttp"]],
    ["CapacitorHttp.get", "await CapacitorHttp.get({ url });", ["CapacitorHttp"]],
    ["an alias of CapacitorHttp", "const http = CapacitorHttp;", ["CapacitorHttp"]],
    ["an import of CapacitorHttp", 'import { CapacitorHttp as H } from "@capacitor/core";', ["CapacitorHttp"]],
    ["an Image whose source is set", 'new Image().src = "https://example.com/a.png";', ["new Image"]],
    ["an Audio with a URL", 'new Audio("https://example.com/a.mp3");', ["new Audio"]],
    ["a WebSocket", "new WebSocket(url);", ["new WebSocket"]],
    ["an EventSource", "new EventSource(url);", ["new EventSource"]],
    ["a beacon", "navigator.sendBeacon(url, data);", ["sendBeacon"]],
    ["a native download", "Filesystem.downloadFile({ url });", ["Filesystem.downloadFile"]],
    ["a script created by hand", 'document.createElement("script");', ["createElement(script)"]],
    ["an image element with an absolute source", '<img src="https://example.com/a.png" />', ["<img src>"]],
    ["an iframe with an absolute source", '<iframe src={"//example.com/"} />', ["<iframe src>"]],
    ["importScripts", 'importScripts("https://example.com/a.js");', ["importScripts"]],
  ])("flags %s", (_name, code, expected) => {
    expect(symbols(code)).toEqual(expected);
  });

  it.each([
    ["a method named fetch on another object", "client.fetch(url);"],
    ["a property named fetch", "const x = { fetch: handler };"],
    ["the word in a string", 'throw new Error("failed to fetch");'],
    ["the word in a comment", "// fetch(url) is not allowed here"],
    ["a type query", "type Fetch = typeof fetch;"],
    ["a field called fetchImpl", "this.fetchImpl(url);"],
    ["the helpers themselves", "await internetFetch(url); await internetRequest({ url });"],
    ["a relative image source", '<img src="/icons/a.png" />'],
    ["an image whose source is a variable", "<img src={url} />"],
    ["an ordinary element", 'document.createElement("div");'],
  ])("does not flag %s", (_name, code) => {
    expect(symbols(code)).toEqual([]);
  });

  it("reports the line of a reference", () => {
    expect(findInternetCallSites("fixture.ts", "const a = 1;\n\nconst r = fetch(u);\n")).toEqual([
      { symbol: "fetch", line: 3 },
    ]);
  });
});

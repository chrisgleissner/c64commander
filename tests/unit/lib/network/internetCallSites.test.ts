/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import typescript from "typescript";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

// Vitest wraps an imported CommonJS module in a Proxy and goes through it on every use of the import. The scan calls
// several TypeScript functions for each syntax node of src/, so it took 8.5 s through the Proxy and takes 4 s without.
const ts = typescript;

const SOURCE_ROOT = join(__dirname, "../../../../src");

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self", "global"]);
const GUARDED_GLOBALS = new Set(["fetch", "XMLHttpRequest", "CapacitorHttp", "importScripts"]);
const GUARDED_CONSTRUCTORS = new Set(["WebSocket", "EventSource", "Image", "Audio", "Request"]);
const WORKER_CONSTRUCTORS = new Set(["Worker", "SharedWorker"]);
const MEDIA_TAGS = new Set([
  "img",
  "audio",
  "video",
  "iframe",
  "script",
  "source",
  "embed",
  "link",
  "track",
  "object",
  "form",
]);
const URL_ATTRIBUTES: Record<string, string[]> = {
  link: ["href"],
  video: ["src", "poster"],
  object: ["data"],
  form: ["action"],
  img: ["src", "srcSet"],
  source: ["src", "srcSet"],
};
const HTTP_LIBRARIES = new Set(["axios"]);
const URL_ATTRIBUTE_NAMES = new Set(["src", "href"]);
const ABSOLUTE_URL = /^(https?:)?\/\//i;

type Finding = { symbol: string; line: number };

const unwrap = (node: TS.Expression): TS.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node)
    ? unwrap(node.expression)
    : node;

const isNamePosition = (node: TS.Identifier): boolean => {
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

const isDeclarationName = (node: TS.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isParameter(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent)) &&
    parent.name === node
  );
};

const bindingNames = (name: TS.BindingName, into: Set<string>) => {
  if (ts.isIdentifier(name)) into.add(name.text);
  else name.elements.forEach((element) => !ts.isOmittedExpression(element) && bindingNames(element.name, into));
};

const declaredIn = (statements: readonly TS.Statement[], into: Set<string>) => {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      statement.declarationList.declarations.forEach((declaration) => bindingNames(declaration.name, into));
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      if (statement.name) into.add(statement.name.text);
    }
  }
};

const hoistedVars = (node: TS.Node, into: Set<string>) => {
  if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
    node.declarations.forEach((declaration) => bindingNames(declaration.name, into));
  }
  if (!ts.isFunctionLike(node)) ts.forEachChild(node, (child) => hoistedVars(child, into));
};

const namesDeclaredBy = (scope: TS.Node): Set<string> => {
  const names = new Set<string>();
  if (ts.isFunctionLike(scope)) {
    scope.parameters.forEach((parameter) => bindingNames(parameter.name, names));
    if (ts.isFunctionExpression(scope) && scope.name) names.add(scope.name.text);
    if ("body" in scope && scope.body && ts.isBlock(scope.body)) hoistedVars(scope.body, names);
  } else if (ts.isClassExpression(scope) && scope.name) {
    names.add(scope.name.text);
  } else if (ts.isSourceFile(scope)) {
    declaredIn(scope.statements, names);
    hoistedVars(scope, names);
  } else if (ts.isBlock(scope) || ts.isModuleBlock(scope)) {
    declaredIn(scope.statements, names);
  } else if (ts.isCaseBlock(scope)) {
    scope.clauses.forEach((clause) => declaredIn(clause.statements, names));
  } else if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
    const initializer = scope.initializer;
    if (initializer && ts.isVariableDeclarationList(initializer)) {
      initializer.declarations.forEach((declaration) => bindingNames(declaration.name, names));
    }
  } else if (ts.isCatchClause(scope) && scope.variableDeclaration) {
    bindingNames(scope.variableDeclaration.name, names);
  }
  return names;
};

const isShadowed = (node: TS.Node, name: string): boolean => {
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (namesDeclaredBy(scope).has(name)) return true;
  }
  return false;
};

const literalText = (node: TS.Node | undefined): string | null =>
  node && (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

const urlPrefix = (node: TS.Node | undefined): string | null => {
  if (node && ts.isJsxExpression(node)) return urlPrefix(node.expression);
  if (node && ts.isTemplateExpression(node)) return node.head.text;
  return literalText(node);
};

const isAbsoluteUrl = (node: TS.Node | undefined) => ABSOLUTE_URL.test(urlPrefix(node) ?? "");

const MAX_CONSTANT_HOPS = 4;

const isBundledWorkerUrl = (node: TS.Expression | undefined): boolean => {
  if (!node || !ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "URL")
    return false;
  const [path, base] = node.arguments ?? [];
  return (
    path !== undefined &&
    literalText(path) !== null &&
    !isAbsoluteUrl(path) &&
    base !== undefined &&
    base.getText() === "import.meta.url"
  );
};

/**
 * Every unshadowed reference to `fetch`, `XMLHttpRequest` or `CapacitorHttp`, also through a global object, and
 * every constructor, element, assignment or dynamic import that loads a URL by itself.
 */
export const findInternetCallSites = (fileName: string, text: string): Finding[] => {
  const kind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : /\.m?js$/.test(fileName)
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const syntaxErrors = (source as unknown as { parseDiagnostics: TS.Diagnostic[] }).parseDiagnostics;
  if (syntaxErrors.length > 0) {
    throw new Error(`Cannot scan ${fileName}: ${ts.flattenDiagnosticMessageText(syntaxErrors[0].messageText, " ")}`);
  }
  const findings: Finding[] = [];
  const add = (symbol: string, node: TS.Node) =>
    findings.push({ symbol, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });

  const constants = new Map<string, TS.Expression | null>();
  const collectConstants = (node: TS.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      node.parent.flags & ts.NodeFlags.Const
    ) {
      constants.set(node.name.text, constants.has(node.name.text) ? null : node.initializer);
    }
    ts.forEachChild(node, collectConstants);
  };
  collectConstants(source);

  /** The text start of a URL that is a literal, or a constant of this file that holds one, as far as is plain to see. */
  const resolvedUrlPrefix = (node: TS.Node | undefined, hops = 0): string | null => {
    if (!node || hops > MAX_CONSTANT_HOPS) return null;
    if (ts.isJsxExpression(node)) return resolvedUrlPrefix(node.expression, hops);
    if (ts.isExpression(node)) {
      const inner = unwrap(node);
      if (ts.isIdentifier(inner)) return resolvedUrlPrefix(constants.get(inner.text) ?? undefined, hops + 1);
      if (ts.isTemplateExpression(inner) && inner.head.text === "") {
        return resolvedUrlPrefix(inner.templateSpans[0]?.expression, hops + 1);
      }
      if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        return resolvedUrlPrefix(inner.left, hops);
      }
      return urlPrefix(inner);
    }
    return urlPrefix(node);
  };
  const absolute = (node: TS.Node | undefined) => ABSOLUTE_URL.test(resolvedUrlPrefix(node) ?? "");

  const globalHolders = new Set(GLOBAL_OBJECTS);
  const holdsGlobal = (expression: TS.Expression): boolean => {
    const inner = unwrap(expression);
    if (ts.isIdentifier(inner)) return globalHolders.has(inner.text);
    if (ts.isConditionalExpression(inner)) return holdsGlobal(inner.whenTrue) || holdsGlobal(inner.whenFalse);
    if (ts.isBinaryExpression(inner)) return holdsGlobal(inner.left) || holdsGlobal(inner.right);
    return false;
  };
  const collectHolders = (node: TS.Node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      holdsGlobal(node.initializer)
    ) {
      globalHolders.add(node.name.text);
    }
    ts.forEachChild(node, collectHolders);
  };
  collectHolders(source);

  const constructorName = (expression: TS.Expression): string | null => {
    if (ts.isIdentifier(expression)) return expression.text;
    if (ts.isPropertyAccessExpression(expression) && holdsGlobal(expression.expression)) return expression.name.text;
    if (ts.isElementAccessExpression(expression) && holdsGlobal(expression.expression)) {
      return literalText(expression.argumentExpression);
    }
    return null;
  };

  const visitJsx = (node: TS.JsxOpeningLikeElement) => {
    const tag = node.tagName.getText(source);
    if (!MEDIA_TAGS.has(tag)) return;
    for (const attribute of node.attributes.properties) {
      if (!ts.isJsxAttribute(attribute)) continue;
      const name = attribute.name.getText(source);
      if ((URL_ATTRIBUTES[tag] ?? ["src"]).includes(name) && absolute(attribute.initializer)) {
        add(`<${tag} ${name}>`, node);
      }
    }
  };

  const visit = (node: TS.Node) => {
    if (ts.isIdentifier(node) && GUARDED_GLOBALS.has(node.text)) {
      if (!isNamePosition(node) && !isDeclarationName(node) && !isShadowed(node, node.text)) add(node.text, node);
    } else if (
      ts.isObjectBindingPattern(node) &&
      (ts.isVariableDeclaration(node.parent) || ts.isParameter(node.parent))
    ) {
      const initializer = node.parent.initializer;
      for (const element of node.elements) {
        const key = (element.propertyName ?? element.name).getText(source);
        if (initializer && holdsGlobal(initializer) && GUARDED_GLOBALS.has(key)) add(key, element);
      }
    } else if (ts.isPropertyAccessExpression(node) && holdsGlobal(node.expression)) {
      if (GUARDED_GLOBALS.has(node.name.text)) add(node.name.text, node);
    } else if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "sendBeacon") add("sendBeacon", node);
      if (node.name.text === "CapacitorHttp") add("CapacitorHttp", node);
      if (node.name.text === "nativePromise") add("nativePromise", node);
      if (
        node.name.text === "downloadFile" &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "Filesystem"
      )
        add("Filesystem.downloadFile", node);
    } else if (ts.isElementAccessExpression(node) && holdsGlobal(node.expression)) {
      const key = literalText(node.argumentExpression);
      if (key !== null && GUARDED_GLOBALS.has(key)) add(key, node);
    } else if (ts.isNewExpression(node)) {
      const name = constructorName(node.expression);
      if (name !== null && GUARDED_CONSTRUCTORS.has(name)) add(`new ${name}`, node);
      if (name !== null && WORKER_CONSTRUCTORS.has(name) && !isBundledWorkerUrl(node.arguments?.[0])) {
        add(`new ${name}`, node);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      const tag = literalText(node.arguments[0]);
      if (method === "createElement" && tag !== null && MEDIA_TAGS.has(tag.toLowerCase()))
        add(`createElement(${tag})`, node);
      if (callee.kind === ts.SyntaxKind.ImportKeyword && absolute(node.arguments[0])) add("import(url)", node);
      if (callee.kind === ts.SyntaxKind.ImportKeyword && HTTP_LIBRARIES.has(tag ?? "")) add(`import(${tag})`, node);
      if (ts.isIdentifier(callee) && callee.text === "require" && HTTP_LIBRARIES.has(tag ?? ""))
        add(`require(${tag})`, node);
      if (ts.isIdentifier(callee) && callee.text === "registerPlugin" && tag === "CapacitorHttp") {
        add("registerPlugin(CapacitorHttp)", node);
      }
      if (
        method === "setAttribute" &&
        URL_ATTRIBUTE_NAMES.has(tag?.toLowerCase() ?? "") &&
        absolute(node.arguments[1])
      ) {
        add(`setAttribute(${tag})`, node);
      }
      if (ts.isPropertyAccessExpression(callee) && callee.expression.getText(source) === "Reflect") {
        const [target, key] = node.arguments;
        const name = literalText(key);
        if (target && holdsGlobal(target) && name !== null && GUARDED_GLOBALS.has(name))
          add(`Reflect.${method}(${name})`, node);
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = node.left;
      if (ts.isPropertyAccessExpression(target) && target.name.text === "src" && absolute(node.right)) {
        add(".src =", node);
      }
      if (ts.isObjectLiteralExpression(target) && holdsGlobal(node.right)) {
        for (const property of target.properties) {
          if (ts.isPropertyAssignment(property) && GUARDED_GLOBALS.has(property.name.getText(source))) {
            add(property.name.getText(source), property);
          }
        }
      }
    } else if (ts.isImportDeclaration(node) && HTTP_LIBRARIES.has(literalText(node.moduleSpecifier) ?? "")) {
      add(`import ${literalText(node.moduleSpecifier)}`, node);
    } else if (ts.isJsxOpeningLikeElement(node)) {
      visitJsx(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
};

const REMOTE_URL_IN_STYLESHEET = /(?:url\(\s*|@import\s+)['"]?((?:https?:)?\/\/[^'")\s]*)/gi;
const REMOTE_URL_IN_MARKUP = /\b(?:src|href|poster|action|data)\s*=\s*["']((?:https?:)?\/\/[^"']*)/gi;

/** The absolute URLs that a stylesheet or a page loads by itself: `url(...)`, `@import`, and element attributes. */
export const findRemoteUrls = (text: string): string[] =>
  [...text.matchAll(REMOTE_URL_IN_STYLESHEET), ...text.matchAll(REMOTE_URL_IN_MARKUP)].map((match) => match[1]);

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
      "A guard for the existence of fetch, and the generic Filesystem download. That download opens its own " +
      "connection, so hvscDownload refuses it on Android, where the resumable native download that uses " +
      "InternetConnections is required.",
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
  { file: "lib/streams/wifiStreamDestination.ts", symbols: { fetch: 1 }, reason: "The app's own web server." },
  { file: "lib/native/ftpClient.web.ts", symbols: { fetch: 1 }, reason: "The app's own web server bridge." },
  {
    file: "lib/streams/streamReceiver.ts",
    symbols: { "new WebSocket": 1 },
    reason: "The browser build's stream bridge on the app's own web server.",
  },
];

const isScannedSourceName = (name: string) =>
  /\.(tsx?|m?js)$/.test(name) && !/\.(test|d|generated)\.(tsx?|m?js)$/.test(name);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return isScannedSourceName(name) ? [path] : [];
  });

const countCallSites = (): Counts => {
  const counts: Counts = {};
  for (const path of sourceFiles(SOURCE_ROOT)) {
    const file = relative(SOURCE_ROOT, path);
    for (const { symbol } of findInternetCallSites(file, readFileSync(path, "utf8"))) {
      const bySymbol = (counts[file] ??= {});
      bySymbol[symbol] = (bySymbol[symbol] ?? 0) + 1;
    }
  }
  return counts;
};

// Scanned while the file loads, which has no time limit. The scan is pure computation over all of src/, so inside a
// test it was measured against the test timeout, and a slow host exceeded it.
const callSites = countCallSites();

const allowedFiles = new Set(NOT_INTERNET.map((entry) => entry.file));

describe("source files that are scanned", () => {
  it.each(["a.ts", "a.tsx", "a.js", "a.mjs"])("includes %s", (name) => {
    expect(isScannedSourceName(name)).toBe(true);
  });

  it.each(["a.test.ts", "a.test.js", "a.d.ts", "a.generated.ts", "a.css", "a.json"])("leaves out %s", (name) => {
    expect(isScannedSourceName(name)).toBe(false);
  });

  it("flags a request in a JavaScript module of the source tree", () => {
    expect(findInternetCallSites("module.js", "export const load = () => fetch(url);")).toEqual([
      { symbol: "fetch", line: 1 },
    ]);
  });
});

describe("internet call sites", () => {
  it("finds no request that leaves outside the internet helper and the allowlist", () => {
    const unlisted = Object.fromEntries(Object.entries(callSites).filter(([file]) => !allowedFiles.has(file)));

    expect(
      unlisted,
      "A new fetch, XMLHttpRequest, CapacitorHttp, WebSocket or similar reference was added. If it reaches the " +
        "internet, use internetRequest or internetFetch from @/lib/network/internetRequest; otherwise add it to " +
        "NOT_INTERNET with the reason.",
    ).toEqual({});
  });

  it("keeps the allowlist exact, so that a removed or added reference in an allowlisted file is noticed", () => {
    for (const { file, symbols, reason } of NOT_INTERNET) {
      expect(reason.length, file).toBeGreaterThan(0);
      expect(callSites[file] ?? {}, file).toEqual(symbols);
    }
  });

  it("has an allowlist entry only for a file that exists", () => {
    const existing = new Set(sourceFiles(SOURCE_ROOT).map((path) => relative(SOURCE_ROOT, path)));

    expect(NOT_INTERNET.filter((entry) => !existing.has(entry.file))).toEqual([]);
  });
});

const PROJECT_ROOT = join(__dirname, "../../../..");

const filesBelow = (directory: string, pattern: RegExp): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : filesBelow(path, pattern);
    return pattern.test(name) ? [path] : [];
  });

/** Scripts that the app serves as they are: nothing here is checked by the compiler or goes through the helper. */
const SERVED_SCRIPT_ALLOWANCES: (Allowance & { generatedByBuild?: true })[] = [
  {
    file: "public/sw.js",
    symbols: { fetch: 3 },
    reason: "The service worker answers only requests to the app's own origin, and returns early for any other.",
  },
  {
    file: "public/wasm/libsidplayfp/dist/libsidplayfp.js",
    generatedByBuild: true,
    symbols: { XMLHttpRequest: 5, fetch: 3, importScripts: 1 },
    reason:
      "The generated loader of the SID engine reads its own WebAssembly module and data from the app's files. " +
      "Its importScripts reference is a typeof test that detects a worker environment.",
  },
  {
    file: "public/wasm/libsidplayfp/dist/sidlite/libsidplayfp.js",
    generatedByBuild: true,
    symbols: { XMLHttpRequest: 5, fetch: 3, importScripts: 1 },
    reason:
      "The generated loader of the SID engine reads its own WebAssembly module and data from the app's files. " +
      "Its importScripts reference is a typeof test that detects a worker environment.",
  },
];

describe("executable assets", () => {
  const servedScripts = () =>
    filesBelow(join(PROJECT_ROOT, "public"), /\.m?js$/).map((path) => relative(PROJECT_ROOT, path));

  it("finds no internet request in the scripts that the app serves, other than the allowlisted ones", () => {
    const found: Counts = {};
    for (const file of servedScripts()) {
      for (const { symbol } of findInternetCallSites(file, readFileSync(join(PROJECT_ROOT, file), "utf8"))) {
        const bySymbol = (found[file] ??= {});
        bySymbol[symbol] = (bySymbol[symbol] ?? 0) + 1;
      }
    }

    const present = new Set(servedScripts());
    const required = SERVED_SCRIPT_ALLOWANCES.filter(
      ({ file, generatedByBuild }) => !generatedByBuild || present.has(file),
    );
    const expected = Object.fromEntries(required.map(({ file, symbols }) => [file, symbols]));
    expect(found).toEqual(expected);
    SERVED_SCRIPT_ALLOWANCES.forEach(({ reason, file }) => expect(reason.length, file).toBeGreaterThan(0));
  });

  it("loads no remote URL from a stylesheet or from the page", () => {
    const files = [
      ...filesBelow(join(PROJECT_ROOT, "src"), /\.css$/),
      ...filesBelow(join(PROJECT_ROOT, "public"), /\.(css|html)$/),
      join(PROJECT_ROOT, "index.html"),
    ];

    const remote = Object.fromEntries(
      files
        .map((path) => [relative(PROJECT_ROOT, path), findRemoteUrls(readFileSync(path, "utf8"))] as const)
        .filter(([, urls]) => urls.length > 0),
    );

    expect(remote).toEqual({});
  });

  it.each([
    ["a url() of a stylesheet", "a { background: url(https://example.com/a.png); }", ["https://example.com/a.png"]],
    ["a quoted url()", 'a { background: url( "//example.com/a.png" ); }', ["//example.com/a.png"]],
    ["an @import", '@import "https://example.com/a.css";', ["https://example.com/a.css"]],
    ["an @import url()", "@import url(http://example.com/a.css);", ["http://example.com/a.css"]],
    ["a script tag", '<script src="https://example.com/a.js"></script>', ["https://example.com/a.js"]],
    ["a link tag", "<link rel='stylesheet' href='//example.com/a.css'>", ["//example.com/a.css"]],
  ])("finds %s", (_name, text, expected) => {
    expect(findRemoteUrls(text)).toEqual(expected);
  });

  it.each([
    ["a relative url()", "a { background: url(/icons/a.png); }"],
    ["a data url", 'a { background: url("data:image/png;base64,AAAA"); }'],
    ["a relative @import", '@import "./a.css";'],
    ["a relative script", '<script type="module" src="/src/main.tsx"></script>'],
  ])("does not find %s", (_name, text) => {
    expect(findRemoteUrls(text)).toEqual([]);
  });

  it("scans a script served as it is, also when it is JavaScript", () => {
    expect(findInternetCallSites("public/sw.js", "self.addEventListener('fetch', () => {}); fetch(u);")).toEqual([
      { symbol: "fetch", line: 1 },
    ]);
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
    ["a destructured alias", "const { fetch: f } = window; const { fetch } = globalThis;", ["fetch", "fetch"]],
    ["a variable that holds globalThis", "const g = globalThis; g.fetch(url);", ["fetch"]],
    ["a variable that holds window, read by bracket", 'const g = window as any; g["fetch"](url);', ["fetch"]],
    ["a cast global object", "(globalThis as any).fetch(url);", ["fetch"]],
    [
      "a variable that holds one of two global objects",
      'const g = typeof window !== "undefined" ? window : globalThis; g.fetch(url);',
      ["fetch"],
    ],
    [
      "a chain of variables that hold a global object",
      "const a = self; const b = a; b.XMLHttpRequest;",
      ["XMLHttpRequest"],
    ],
    [
      "a destructuring of a variable that holds a global object",
      "const g = window; const { fetch: f } = g;",
      ["fetch"],
    ],
    ["a Request", "new Request(url);", ["new Request"]],
    ["a Request on a global object", "new globalThis.Request(url);", ["new Request"]],
    ["a Worker with a variable url", "new Worker(url);", ["new Worker"]],
    ["a Worker with an absolute url", 'new Worker("https://example.com/w.js");', ["new Worker"]],
    [
      "a Worker whose bundled url is absolute",
      'new Worker(new URL("https://example.com/w.js", import.meta.url));',
      ["new Worker"],
    ],
    ["a Worker from a url without the module base", 'new Worker(new URL("./w.js", base));', ["new Worker"]],
    ["a SharedWorker", "new SharedWorker(url);", ["new SharedWorker"]],
    ["Capacitor.Plugins.CapacitorHttp", "await Capacitor.Plugins.CapacitorHttp.request({ url });", ["CapacitorHttp"]],
    ["a plugin looked up by name", 'const http = registerPlugin("CapacitorHttp");', ["registerPlugin(CapacitorHttp)"]],
    ["Capacitor.nativePromise", 'Capacitor.nativePromise("CapacitorHttp", "request", { url });', ["nativePromise"]],
    ["a track with an absolute source", '<track src="https://example.com/a.vtt" />', ["<track src>"]],
    ["an object with an absolute data", '<object data="https://example.com/a.svg" />', ["<object data>"]],
    ["a form with an absolute action", '<form action="https://example.com/post" />', ["<form action>"]],
    ["an image with an absolute srcSet", '<img srcSet="https://example.com/a.png 2x" />', ["<img srcSet>"]],
    [
      "a source with an absolute template srcSet",
      "<source srcSet={`https://example.com/${id}.png 1x`} />",
      ["<source srcSet>"],
    ],
    [
      "an absolute src set by setAttribute",
      'el.setAttribute("src", "https://example.com/a.js");',
      ["setAttribute(src)"],
    ],
    [
      "an absolute href set by setAttribute",
      'el.setAttribute("href", `https://${host}/a.css`);',
      ["setAttribute(href)"],
    ],
    [
      "a destructured global object in a default parameter",
      "const run = ({ fetch } = globalThis) => fetch(url);",
      ["fetch"],
    ],
    ["a renamed global fetch in a default parameter", "const run = ({ fetch: f } = window) => f(url);", ["fetch"]],
    ["the global fetch as a default parameter value", "const run = (load = window.fetch) => load(url);", ["fetch"]],
    ["a parameter that defaults to a global object", "function f(g = globalThis) { return g.fetch(url); }", ["fetch"]],
    [
      "an arrow parameter that defaults to a cast global object",
      "const f = (g = window as Window) => g.fetch(url);",
      ["fetch"],
    ],
    ["a destructuring assignment from a global object", "let f; ({ fetch: f } = globalThis);", ["fetch"]],
    ["Reflect.get on a global object", 'Reflect.get(globalThis, "fetch")(url);', ["Reflect.get(fetch)"]],
    [
      "Reflect.get on a variable that holds a global object",
      'const g = window; Reflect.get(g, "XMLHttpRequest");',
      ["Reflect.get(XMLHttpRequest)"],
    ],
    ["an import of axios", 'import axios from "axios";', ["import axios"]],
    ["a dynamic import of axios", 'const a = await import("axios");', ["import(axios)"]],
    ["a require of axios", 'const a = require("axios");', ["require(axios)"]],
    ["a dynamic import of an absolute url", 'await import("https://example.com/m.js");', ["import(url)"]],
    ["a dynamic import of an absolute template", "await import(`https://example.com/${name}.js`);", ["import(url)"]],
    ["a protocol-relative dynamic import", 'await import("//example.com/m.js");', ["import(url)"]],
    ["a link with an absolute href", '<link rel="stylesheet" href="https://example.com/a.css" />', ["<link href>"]],
    ["a link with a template href", "<link href={`https://${host}/a.css`} />", ["<link href>"]],
    ["a video with an absolute poster", '<video poster="https://example.com/p.png" />', ["<video poster>"]],
    ["an image with an absolute template source", "<img src={`https://example.com/${id}.png`} />", ["<img src>"]],
    ["an audio with an absolute template source", "<audio src={`//example.com/${id}.mp3`} />", ["<audio src>"]],
    ["an assignment of an absolute source", 'el.src = "https://example.com/a.js";', [".src ="]],
    ["an assignment of an absolute template source", "el.src = `https://${host}/a.js`;", [".src ="]],
    ["a reference outside the function that has a parameter named fetch", "function a(fetch) {} fetch(u);", ["fetch"]],
    ["a reference outside the block that declares fetch", "{ const fetch = 1; } fetch(u);", ["fetch"]],
    [
      "a reference after a variable named fetch in another function",
      "function a() { const fetch = 1; } fetch(u);",
      ["fetch"],
    ],
    ["a shorthand property", "run({ fetch });", ["fetch"]],
    ["fetch passed as an argument", "retry(fetch, url);", ["fetch"]],
    ["XMLHttpRequest", "const x = new XMLHttpRequest();", ["XMLHttpRequest"]],
    ["window.XMLHttpRequest", "const x = new window.XMLHttpRequest();", ["XMLHttpRequest"]],
    ["CapacitorHttp.request", "await CapacitorHttp.request({ url });", ["CapacitorHttp"]],
    ["CapacitorHttp.get", "await CapacitorHttp.get({ url });", ["CapacitorHttp"]],
    ["an alias of CapacitorHttp", "const http = CapacitorHttp;", ["CapacitorHttp"]],
    ["an import of CapacitorHttp", 'import { CapacitorHttp as H } from "@capacitor/core";', ["CapacitorHttp"]],
    ["an Image whose source is set", 'new Image().src = "https://example.com/a.png";', [".src =", "new Image"]],
    ["an Audio with a URL", 'new Audio("https://example.com/a.mp3");', ["new Audio"]],
    ["a WebSocket", "new WebSocket(url);", ["new WebSocket"]],
    ["an EventSource", "new EventSource(url);", ["new EventSource"]],
    ["a beacon", "navigator.sendBeacon(url, data);", ["sendBeacon"]],
    ["a native download", "Filesystem.downloadFile({ url });", ["Filesystem.downloadFile"]],
    ["a script created by hand", 'document.createElement("script");', ["createElement(script)"]],
    ["an image element with an absolute source", '<img src="https://example.com/a.png" />', ["<img src>"]],
    ["an iframe with an absolute source", '<iframe src={"//example.com/"} />', ["<iframe src>"]],
    ["importScripts", 'importScripts("https://example.com/a.js");', ["importScripts"]],
    [
      "an image whose source is a constant that holds an absolute URL",
      'const url = "https://example.com/a.png"; const View = () => <img src={url} />;',
      ["<img src>"],
    ],
    [
      "an image whose source is a constant that holds an absolute template",
      "const url = `https://${host}/a.png`; const View = () => <img src={url} />;",
      ["<img src>"],
    ],
    [
      "an image whose source starts with a constant that holds an absolute URL",
      'const base = "https://example.com"; const View = () => <img src={`${base}/a.png`} />;',
      ["<img src>"],
    ],
    [
      "a source assigned from a constant that holds an absolute URL",
      'const url = "//example.com/a.js"; el.src = url;',
      [".src ="],
    ],
    [
      "a constant of a constant that holds an absolute URL",
      'const a = "https://example.com/a.png"; const b = a; el.setAttribute("src", b);',
      ["setAttribute(src)"],
    ],
    [
      "a source concatenated from a constant",
      'const base = "https://example.com"; el.src = base + "/a.js";',
      [".src ="],
    ],
    ["a WebSocket read by bracket from a global object", 'new globalThis["WebSocket"](url);', ["new WebSocket"]],
    [
      "an EventSource read by bracket from a variable that holds a global object",
      'const g = window; new g["EventSource"](url);',
      ["new EventSource"],
    ],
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
    ["a parameter named fetch", "function run(fetch) { return fetch(url); }"],
    ["an arrow parameter named fetch", "const run = (fetch) => fetch(url);"],
    ["a parameter named fetch with a default", "const run = (fetch = defaultFetch) => fetch(url);"],
    ["a destructured parameter named fetch", "const run = ({ fetch }) => fetch(url);"],
    ["a destructured parameter that renames to fetch", "const run = ({ impl: fetch }) => fetch(url);"],
    ["a constructor parameter named fetch", "class A { constructor(fetch) { this.f = fetch; } }"],
    ["a method parameter named fetch", "class A { load(fetch) { return fetch(url); } }"],
    ["a variable named fetch", "const fetch = makeFetch(); fetch(url);"],
    ["a variable named fetch in a block", "{ let fetch = makeFetch(); fetch(url); }"],
    ["a var named fetch declared in a nested block", "function a() { if (x) { var fetch = f; } fetch(url); }"],
    ["a function named fetch", "function fetch() {} fetch(url);"],
    ["a class named XMLHttpRequest", "class XMLHttpRequest {} new XMLHttpRequest();"],
    ["a catch variable named fetch", "try { x(); } catch (fetch) { fetch(url); }"],
    ["a loop variable named fetch", "for (const fetch of fetchers) { fetch(url); }"],
    ["a switch case that declares fetch", "switch (x) { case 1: { const fetch = f; fetch(url); } }"],
    ["a named function expression", "const a = function fetch() { return fetch(); };"],
    ["a variable that does not hold a global object", "const g = other; g.fetch(url);"],
    ["a parameter that defaults to another object", "function f(g = other) { return g.fetch(url); }"],
    ["a parameter without a default", "function f(g) { return g.fetch(url); }"],
    ["a plugin that is not CapacitorHttp", 'const n = registerPlugin("NetworkRouting");'],
    ["Reflect.get on another object", 'Reflect.get(config, "fetch");'],
    ["Reflect.get of another key", 'Reflect.get(globalThis, "location");'],
    ["a track with a relative source", '<track src="/a.vtt" />'],
    ["a form with a relative action", '<form action="/post" />'],
    ["an image with a relative srcSet", '<img srcSet="/a.png 2x" />'],
    ["a relative src set by setAttribute", 'el.setAttribute("src", "/a.js");'],
    [
      "an absolute value set by setAttribute on another attribute",
      'el.setAttribute("data-url", "https://example.com/");',
    ],
    ["an import of another package", 'import clsx from "clsx";'],
    ["a worker bundled with the app", 'new Worker(new URL("./a.worker.ts", import.meta.url), { type: "module" });'],
    ["a dynamic import of a relative path", 'await import("./page");'],
    ["a dynamic import of a template under a relative path", "await import(`./pages/${name}`);"],
    ["a dynamic import of a variable", "await import(name);"],
    ["a link with a relative href", '<link rel="icon" href="/a.ico" />'],
    ["a link with a variable href", "<link href={href} />"],
    ["a video with a relative poster", '<video poster="/p.png" />'],
    ["a template source that starts with a variable", "<img src={`${base}/a.png`} />"],
    ["an assignment of a blob source", 'el.src = "blob:abc";'],
    ["an assignment of a variable source", "el.src = url;"],
    ["an image whose source is a let variable", 'let url = "https://example.com/a.png"; <img src={url} />;'],
    ["an image whose source is a constant with a relative path", 'const url = "/a.png"; <img src={url} />;'],
    [
      "an image whose source is a constant declared twice",
      'function a() { const url = "https://example.com/a.png"; } function b() { const url = "/a.png"; <img src={url} />; }',
    ],
    ["a constructor read by bracket from another object", 'new config["WebSocket"](url);'],
  ])("does not flag %s", (_name, code) => {
    expect(symbols(code)).toEqual([]);
  });

  it("reports the line of a reference", () => {
    expect(findInternetCallSites("fixture.ts", "const a = 1;\n\nconst r = fetch(u);\n")).toEqual([
      { symbol: "fetch", line: 3 },
    ]);
  });
});

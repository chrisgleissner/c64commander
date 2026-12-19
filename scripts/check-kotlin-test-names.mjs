#!/usr/bin/env node
/*
 * Checks the names of Kotlin test functions against the "Kotlin test names" rules in AGENTS.md.
 * A name of six or more words is a sentence in backticks. A name of five or fewer words is camelCase.
 * An acronym, a number or a code identifier counts as one word.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MIN_SENTENCE_WORDS = 6;
export const MAX_NAME_LENGTH = 100;
export const SENTENCE_CHARACTERS = /^[A-Za-z0-9 ,'-]+$/;
export const CAMEL_CASE_CHARACTERS = /^[A-Za-z0-9]+$/;

export const RULES = Object.freeze({
  backticksRequired: "backticks-required",
  camelCaseRequired: "camel-case-required",
  characters: "characters",
  length: "length",
  androidTestBackticks: "android-test-backticks",
  backticksOnNonTest: "backticks-on-non-test",
});

const WORD =
  /Ipv[46]|Utf8|Md5|Base64|A(?=[A-Z]+[0-9])|[A-Z]+[0-9]+s(?![a-z])|[A-Z]+[0-9]+[A-Z]*(?![a-z])|[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;

export const splitCamelCase = (name) =>
  [...name.matchAll(WORD)].map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));

const isIdentifierRun = (run, identifiers) =>
  [run, run[0].toLowerCase() + run.slice(1), run[0].toUpperCase() + run.slice(1)].some((spelling) =>
    identifiers.has(spelling),
  );

export const countCamelCaseWords = (name, identifiers = new Set()) => {
  const words = splitCamelCase(name);
  let count = 0;
  let index = 0;
  while (index < words.length) {
    let end = words.length;
    while (end > index + 1 && !isIdentifierRun(name.slice(words[index].start, words[end - 1].end), identifiers)) end--;
    index = end > index + 1 ? end : index + 1;
    count++;
  }
  return count;
};

export const countSentenceWords = (sentence) => sentence.split(/\s+/).filter(Boolean).length;

const TEST_FUNCTION_LOOKAHEAD_LINES = 6;
const FUNCTION_DECLARATION = /\bfun\s+(?:<[^>]*>\s*)?(?:[\w.<>?]+\.)?(`[^`]+`|[A-Za-z_]\w*)\s*\(/;
const BACKTICKED_DECLARATION = /\b(?:class|object|interface|val|var)\s+`/;

export const findTestFunctions = (source) => {
  const lines = source.split("\n");
  const tests = new Map();
  lines.forEach((line, index) => {
    if (!/^\s*@Test\b/.test(line)) return;
    for (let at = index; at <= index + TEST_FUNCTION_LOOKAHEAD_LINES && at < lines.length; at++) {
      const match = FUNCTION_DECLARATION.exec(lines[at]);
      if (match) {
        tests.set(at, match[1]);
        return;
      }
    }
  });
  return tests;
};

export const collectIdentifiers = (source, excludedLines = new Set()) => {
  const identifiers = new Set();
  source.split("\n").forEach((line, index) => {
    if (excludedLines.has(index)) return;
    for (const [identifier] of line.matchAll(/\b[A-Za-z_]\w*\b/g)) {
      if (splitCamelCase(identifier).length >= 2) identifiers.add(identifier);
    }
  });
  return identifiers;
};

export const checkTestName = ({ name, androidTest = false, identifiers = new Set() }) => {
  const backticked = name.startsWith("`") && name.endsWith("`") && name.length > 1;
  const text = backticked ? name.slice(1, -1) : name;
  const violations = [];
  if (backticked && androidTest) {
    return [{ rule: RULES.androidTestBackticks, message: "androidTest names use camelCase at any length" }];
  }
  const allowed = backticked ? SENTENCE_CHARACTERS : CAMEL_CASE_CHARACTERS;
  if (!allowed.test(text)) {
    const offending = [...new Set([...text].filter((character) => !allowed.test(character)))].join("");
    violations.push({ rule: RULES.characters, message: `contains the character(s) ${JSON.stringify(offending)}` });
  }
  if (androidTest) return violations;
  if (text.length > MAX_NAME_LENGTH) {
    violations.push({ rule: RULES.length, message: `${text.length} characters, at most ${MAX_NAME_LENGTH}` });
  }
  const words = backticked ? countSentenceWords(text) : countCamelCaseWords(text, identifiers);
  if (backticked && words < MIN_SENTENCE_WORDS) {
    violations.push({ rule: RULES.camelCaseRequired, message: `${words} words need camelCase, not backticks` });
  }
  if (!backticked && words >= MIN_SENTENCE_WORDS) {
    violations.push({ rule: RULES.backticksRequired, message: `${words} words need a sentence in backticks` });
  }
  return violations;
};

export const isAndroidTestFile = (file) => /(^|\/)src\/androidTest\//.test(file);

export const isKotlinTestFile = (file) => file.endsWith(".kt") && /(^|\/)src\/(test|androidTest)\//.test(file);

export const checkSource = ({ file, source }) => {
  const tests = findTestFunctions(source);
  const identifiers = collectIdentifiers(source, new Set(tests.keys()));
  const androidTest = isAndroidTestFile(file);
  const found = [];
  source.split("\n").forEach((line, index) => {
    if (tests.has(index)) {
      const name = tests.get(index);
      for (const violation of checkTestName({ name, androidTest, identifiers })) {
        found.push({ file, line: index + 1, name, ...violation });
      }
      return;
    }
    const declaration = FUNCTION_DECLARATION.exec(line);
    const name = declaration && declaration[1].startsWith("`") ? declaration[1] : null;
    if (name || BACKTICKED_DECLARATION.test(line)) {
      found.push({
        file,
        line: index + 1,
        name: name ?? line.trim(),
        rule: RULES.backticksOnNonTest,
        message: "backticks are for test functions only",
      });
    }
  });
  return found;
};

export const listTrackedKotlinTestFiles = () =>
  execFileSync("git", ["ls-files", "*.kt"], { encoding: "utf8" }).split("\n").filter(isKotlinTestFile);

export const findViolations = (files = listTrackedKotlinTestFiles()) =>
  files.flatMap((file) => checkSource({ file, source: readFileSync(file, "utf8") }));

const main = () => {
  const files = listTrackedKotlinTestFiles();
  const violations = findViolations(files);
  if (violations.length > 0) {
    console.error(`${violations.length} Kotlin test name(s) break the rules in AGENTS.md, "Kotlin test names".\n`);
    for (const { file, line, name, rule, message } of violations) {
      console.error(`  ${file}:${line}  ${name}  [${rule}] ${message}`);
    }
    process.exit(1);
  }
  console.log(`Kotlin test names: ${files.length} test files checked, no violations.`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

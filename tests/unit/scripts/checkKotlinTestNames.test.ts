import { describe, expect, it } from "vitest";
import {
  MAX_NAME_LENGTH,
  RULES,
  checkSource,
  checkTestName,
  collectIdentifiers,
  countCamelCaseWords,
  countSentenceWords,
  findTestFunctions,
  findViolations,
  isKotlinTestFile,
  listTrackedKotlinTestFiles,
} from "../../../scripts/check-kotlin-test-names.mjs";

const rulesOf = (name: string, options: { androidTest?: boolean; identifiers?: Set<string> } = {}) =>
  checkTestName({ name, ...options }).map((violation) => violation.rule);

describe("check-kotlin-test-names: counting words", () => {
  it("counts the words of a camelCase name", () => {
    expect(countCamelCaseWords("startResolvesOnSuccess")).toBe(4);
  });

  it("counts an acronym as one word", () => {
    expect(countCamelCaseWords("readsHvscFromTheLan")).toBe(5);
    expect(countCamelCaseWords("parseJSONBody")).toBe(3);
    expect(countCamelCaseWords("anIpv4AnswerIsUsed")).toBe(5);
  });

  it("counts a number, and an acronym with a number, as one word", () => {
    expect(countCamelCaseWords("answers403ForAC64")).toBe(5);
    expect(countCamelCaseWords("theC64sOnTheLan")).toBe(5);
  });

  it("counts a code identifier from the test file as one word", () => {
    const identifiers = new Set(["setDueAtMs"]);
    expect(countCamelCaseWords("setDueAtMsResolvesWithNullValue")).toBe(8);
    expect(countCamelCaseWords("setDueAtMsResolvesWithNullValue", identifiers)).toBe(5);
    expect(countCamelCaseWords("aCallToSetDueAtMsResolves", identifiers)).toBe(5);
  });

  it("counts a class name at the start of a name as one word", () => {
    const identifiers = new Set(["MockC64UServer"]);
    expect(countCamelCaseWords("mockC64UServerCanBeInstantiated")).toBe(6);
    expect(countCamelCaseWords("mockC64UServerCanBeInstantiated", identifiers)).toBe(4);
  });

  it("counts the words of a sentence by its spaces", () => {
    expect(countSentenceWords("a failed cut still restarts the track")).toBe(7);
    expect(countSentenceWords("the Wi-Fi's U64 sends 64 KB")).toBe(6);
  });
});

describe("check-kotlin-test-names: the rules for one name", () => {
  it("accepts a camelCase name of five words and a sentence of six", () => {
    expect(rulesOf("startResolvesOnSuccessNow")).toEqual([]);
    expect(rulesOf("`a failed cut still restarts the track`")).toEqual([]);
  });

  it("requires backticks from six words on", () => {
    expect(rulesOf("aFailedCutStillRestartsTheTrack")).toEqual([RULES.backticksRequired]);
  });

  it("requires camelCase up to five words", () => {
    expect(rulesOf("`reports the pinned revision`")).toEqual([RULES.camelCaseRequired]);
  });

  it("accepts a long camelCase name whose identifier makes it five words", () => {
    const identifiers = new Set(["setDueAtMs"]);
    expect(rulesOf("setDueAtMsResolvesWithNullValue", { identifiers })).toEqual([]);
    expect(rulesOf("setDueAtMsResolvesWithNullValue")).toEqual([RULES.backticksRequired]);
  });

  it("rejects characters outside letters, digits, spaces, commas, hyphens and apostrophes in a sentence", () => {
    for (const character of [".", ";", "/", "[", "]", "<", ">", ":", "*", "?", '"', "|", "\\", "(", ")"]) {
      expect(rulesOf(`\`a sentence of six words${character} here\``), character).toEqual([RULES.characters]);
    }
    expect(rulesOf("`a sentence, with the phone's Wi-Fi and 64 KB`")).toEqual([]);
  });

  it("rejects characters other than letters and digits in a camelCase name", () => {
    expect(rulesOf("start_resolvesOnSuccess")).toEqual([RULES.characters]);
  });

  it("allows at most 100 characters in a sentence", () => {
    const fits = `\`${"word ".repeat(19)}words\``;
    expect(fits.length - 2).toBe(MAX_NAME_LENGTH);
    expect(rulesOf(fits)).toEqual([]);
    expect(rulesOf(`\`${"word ".repeat(19)}wordss\``)).toEqual([RULES.length]);
  });

  it("allows at most 100 characters in a camelCase name that an identifier keeps short", () => {
    const identifier = `someIdentifier${"Part".repeat(24)}`;
    const name = `${identifier}ThenFiveMoreWords`;
    expect(name.length).toBeGreaterThan(MAX_NAME_LENGTH);
    expect(rulesOf(name, { identifiers: new Set([identifier]) })).toEqual([RULES.length]);
  });

  it("does not accept backticks in androidTest at any length", () => {
    expect(rulesOf("`a failed cut still restarts the track`", { androidTest: true })).toEqual([
      RULES.androidTestBackticks,
    ]);
    expect(rulesOf("`two words`", { androidTest: true })).toEqual([RULES.androidTestBackticks]);
  });

  it("accepts a long camelCase name in androidTest", () => {
    expect(rulesOf(`aFailedCutStillRestartsTheTrack${"AndThen".repeat(20)}`, { androidTest: true })).toEqual([]);
    expect(rulesOf("a_failedCut", { androidTest: true })).toEqual([RULES.characters]);
  });
});

describe("check-kotlin-test-names: reading a source file", () => {
  const source = [
    "class FooTest {",
    "  @Test",
    "  fun `a failed cut still restarts the track`() {",
    "    subject.setDueAtMs(1)",
    "  }",
    "",
    "  @Test fun `leaves a draining track alone`() = Unit",
    "",
    "  @Test",
    "  @Config(sdk = [34])",
    "  fun setDueAtMsResolvesWithNullValue() {}",
    "",
    "  private fun `a helper with backticks`() {}",
    "}",
  ].join("\n");

  it("finds the test functions, also with an annotation between @Test and fun and on one line", () => {
    expect([...findTestFunctions(source)]).toEqual([
      [2, "`a failed cut still restarts the track`"],
      [6, "`leaves a draining track alone`"],
      [10, "setDueAtMsResolvesWithNullValue"],
    ]);
  });

  it("collects identifiers of two or more words and leaves the test names out", () => {
    const identifiers = collectIdentifiers(source, new Set(findTestFunctions(source).keys()));
    expect(identifiers.has("setDueAtMs")).toBe(true);
    expect(identifiers.has("setDueAtMsResolvesWithNullValue")).toBe(false);
  });

  it("reports file, line, name and rule", () => {
    const violations = checkSource({ file: "android/app/src/test/java/FooTest.kt", source });
    expect(violations.map(({ line, name, rule }) => [line, name, rule])).toEqual([
      [7, "`leaves a draining track alone`", RULES.camelCaseRequired],
      [13, "`a helper with backticks`", RULES.backticksOnNonTest],
    ]);
    expect(violations[0].file).toBe("android/app/src/test/java/FooTest.kt");
  });

  it("reports backticks on a class, which is not a test function", () => {
    const violations = checkSource({ file: "app/src/test/Foo.kt", source: "class `Odd class` {}\n" });
    expect(violations.map((violation) => violation.rule)).toEqual([RULES.backticksOnNonTest]);
  });

  it("reports backticks in an androidTest file", () => {
    const violations = checkSource({
      file: "android/app/src/androidTest/java/FooTest.kt",
      source: "@Test\nfun `a failed cut still restarts the track`() {}\n",
    });
    expect(violations.map((violation) => violation.rule)).toEqual([RULES.androidTestBackticks]);
  });

  it("recognizes unit and instrumented Kotlin test files only", () => {
    expect(isKotlinTestFile("android/app/src/test/java/uk/Foo.kt")).toBe(true);
    expect(isKotlinTestFile("android/app/src/androidTest/java/uk/Foo.kt")).toBe(true);
    expect(isKotlinTestFile("android/app/src/main/java/uk/Foo.kt")).toBe(false);
    expect(isKotlinTestFile("android/app/src/test/java/uk/Foo.java")).toBe(false);
  });
});

describe("check-kotlin-test-names: the repository", () => {
  it("has no Kotlin test name that breaks the rules in AGENTS.md", () => {
    const files = listTrackedKotlinTestFiles();
    expect(files.length).toBeGreaterThan(90);
    const violations = findViolations(files).map(({ file, line, name, rule }) => `${file}:${line} ${name} [${rule}]`);
    expect(violations).toEqual([]);
  });
});

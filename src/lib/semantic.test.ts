import { test } from "node:test";
import assert from "node:assert/strict";
import { blendSemantic, dot, isDescriptive, plainProse, proseSections, SEMANTIC, statementLead } from "./semantic.js";

const row = (title: string) => ({ title });

test("only a query of three content words is read for its meaning", () => {
  assert.equal(isDescriptive("two sum"), false);
  assert.equal(isDescriptive("dp"), false);
  // Filler words do not count: this asks for nothing.
  assert.equal(isDescriptive("find the problem"), false);
  assert.equal(isDescriptive("minimum coins to make amount"), true);
  assert.equal(isDescriptive("check if brackets are balanced"), true);
});

test("dot of unit vectors is their cosine", () => {
  const a = new Float32Array([0.6, 0.8]);
  assert.ok(Math.abs(dot(a, a) - 1) < 1e-6);
  assert.ok(Math.abs(dot(a, new Float32Array([0.8, -0.6]))) < 1e-6);
});

test("firm words stand: nothing is added or moved", () => {
  const a = row("Two Sum");
  const b = row("Two Sum II");
  const c = row("Sum of Two Integers");
  assert.deepEqual(blendSemantic([a, b], [{ row: c, score: 0.9 }, { row: a, score: 0.8 }], true), [a, b]);
});

test("a query the model finds nothing close to keeps the words' answer", () => {
  const a = row("A");
  const b = row("B");
  assert.deepEqual(blendSemantic([a], [{ row: b, score: SEMANTIC.minScore - 0.01 }], false), [a]);
  assert.deepEqual(blendSemantic([a], [], false), [a]);
});

test("the problem a description names leads, the words follow, the cluster comes last, nothing twice", () => {
  const words1 = row("Form Largest Integer With Digits That Add up to Target");
  const twoSumII = row("Two Sum II - Input Array Is Sorted");
  const twoSum = row("Two Sum");
  const near = row("Count Pairs With Sum");
  const far = row("Palindrome Number");
  const out = blendSemantic(
    [words1, twoSum],
    [
      { row: twoSumII, score: 0.8 },
      { row: twoSum, score: 0.78 },
      // In the cluster (within margin) but not strong (below strongMargin of the best).
      { row: near, score: 0.73 },
      { row: far, score: 0.5 },
      { row: words1, score: 0.55 },
    ],
    false,
  );
  assert.deepEqual(out, [twoSumII, twoSum, words1, near]);
});

test("of near-twins, the one the words ranked high goes first", () => {
  // scratch/semantic-calibrate.mts, "stock buy sell one time max profit": the model
  // puts II a hair above I; the words had I first.
  const one = row("Best Time to Buy and Sell Stock");
  const two = row("Best Time to Buy and Sell Stock II");
  const three = row("Best Time to Buy and Sell Stock III");
  const v = row("Best Time to Buy and Sell Stock V");
  const cooldown = row("Best Time to Buy and Sell Stock with Cooldown");
  const out = blendSemantic(
    [one, v, cooldown, three, two],
    [
      { row: two, score: 0.815 },
      { row: one, score: 0.808 },
      { row: three, score: 0.796 },
    ],
    false,
  );
  assert.deepEqual(out.slice(0, 3), [one, two, three]);
  // III and II are past the words' top three: no bonus, the model's order stands.
  assert.equal(out.length, 5);
});

test("prose for the model: no code, figures, tables or link targets", () => {
  const md = "## Idea\nUse a [hash map](/notes/x) to `count`.\n\n```java\nint x = 1;\n```\n@figure two-pointers\n| a | b |\n|---|---|\n**Done.**";
  assert.equal(plainProse(md), "Idea Use a hash map to count. Done.");
});

test("a statement is embedded up to its examples", () => {
  const d = "Given an array `nums`, return the **sum**.\n\n### Example 1\nInput: nums = [1,2]\nOutput: 3\n\n### Constraints\n1 <= n";
  assert.equal(statementLead(d), "Given an array nums, return the sum .");
  assert.ok(statementLead("word ".repeat(400)).length <= 701);
});

test("sections are cut at ## headings, long ones at sentence ends, empty ones dropped", () => {
  const long = "This is a sentence about deadlocks. ".repeat(60);
  const md = `Intro text that is long enough to count as a section on its own. It goes on for a while so that it clears the minimum length a section needs.\n\n## Short\nToo little.\n\n## Long one\n${long}`;
  const sections = proseSections(md, 600);
  assert.equal(sections[0]!.heading, null);
  assert.ok(!sections.some((s) => s.heading === "Short"));
  const longParts = sections.filter((s) => s.heading === "Long one");
  assert.ok(longParts.length >= 3);
  for (const s of longParts) assert.ok(s.text.length <= 600 && s.text.endsWith("."));
});

test("related problems: meaning first, tags and difficulty break near-ties", async () => {
  const { relatedOrder } = await import("./semantic.js");
  const same = row("Two Sum II");
  const tagged = row("3Sum");
  const far = row("Valid Parentheses");
  const out = relatedOrder(
    [
      { row: far, score: 0.6, sharedTopics: 3, sameDifficulty: true },
      { row: tagged, score: 0.79, sharedTopics: 2, sameDifficulty: false },
      { row: same, score: 0.8, sharedTopics: 0, sameDifficulty: false },
    ],
    2,
  );
  // 3Sum: 0.79 + 0.04 beats Two Sum II's 0.80; tags never lift an unrelated problem past a close one.
  assert.deepEqual(out, [tagged, same]);
});

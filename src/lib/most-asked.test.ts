import { test } from "node:test";
import assert from "node:assert/strict";
import { mostAskedOf, percents, type MostAskedInput } from "./most-asked.js";

const q = (number: number, title: string, difficulty: "Easy" | "Medium" | "Hard", topics: string[]) => ({
  number,
  title,
  path: `/problems/${title.toLowerCase().replace(/\s+/g, "-")}`,
  difficulty,
  topics,
});

const twoSum = q(1, "Two Sum", "Easy", ["Arrays", "Hash Table"]);
const parens = q(4, "Valid Parentheses", "Easy", ["Strings", "Stack"]);
const islands = q(118, "Number of Islands", "Medium", ["Arrays", "Matrix"]);
const ladder = q(470, "Word Ladder", "Hard", ["Strings", "Breadth-First Search"]);

const INPUT: MostAskedInput = {
  generatedAt: "2026-12-14T11:05:34.580Z",
  topics: { Arrays: "/challenges/arrays", Strings: "/challenges/strings" },
  companies: [
    { name: "TCS", family: "service", path: "/challenges/company/tcs", problems: [twoSum, parens, twoSum] },
    { name: "Infosys", family: "service", path: "/challenges/company/infosys", problems: [twoSum, parens] },
    { name: "Amazon", family: "product", path: "/challenges/company/amazon", problems: [twoSum, islands, ladder] },
    { name: "Google", family: "product", path: "/challenges/company/google", problems: [ladder, islands] },
    { name: "Yelp", family: null, path: "/challenges/company/yelp", problems: [parens] },
  ],
};

test("percents always sum to 100 and never invent a share for an empty total", () => {
  assert.deepEqual(percents([1, 1, 1]), [34, 33, 33]);
  assert.equal(percents([2, 5, 7]).reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(percents([0, 0, 0]), [0, 0, 0]);
});

test("ranks by how many companies ask a question, counting a company once per question", () => {
  const m = mostAskedOf(INPUT);
  assert.equal(m.companies, 5);
  assert.equal(m.questions, 4);
  // TCS lists Two Sum twice; it still counts once.
  assert.equal(m.pairs, 10);
  assert.deepEqual(
    m.top.map((t) => [t.rank, t.title, t.companies.length]),
    [
      [1, "Two Sum", 3],
      [2, "Valid Parentheses", 3],
      [3, "Number of Islands", 2],
      [4, "Word Ladder", 2],
    ],
  );
  // Ties keep the catalogue's order (its number), and companies read alphabetically.
  assert.deepEqual(m.top[0].companies.map((c) => c.name), ["Amazon", "Infosys", "TCS"]);
  assert.deepEqual(m.top[0].topics, [{ name: "Arrays", path: "/challenges/arrays" }, { name: "Hash Table", path: null }]);
});

test("topic shares are percents of company–question pairs, with how many companies ask the topic", () => {
  const m = mostAskedOf(INPUT);
  const arrays = m.topics.find((t) => t.name === "Arrays")!;
  // Two Sum ×3 + Number of Islands ×2 = 5 of 10 pairs.
  assert.equal(arrays.share, 50);
  assert.equal(arrays.companies, 4);
});

test("difficulty mix per company type, and each type's own most-asked questions", () => {
  const m = mostAskedOf(INPUT);
  const service = m.families.find((f) => f.family === "service")!;
  const product = m.families.find((f) => f.family === "product")!;
  assert.deepEqual([service.easy, service.medium, service.hard], [100, 0, 0]);
  assert.deepEqual([product.easy, product.medium, product.hard], [20, 40, 40]);
  assert.deepEqual(service.examples, ["TCS", "Infosys"]);
  assert.deepEqual(product.top.map((t) => [t.title, t.companies]), [
    ["Number of Islands", 2],
    ["Word Ladder", 2],
    ["Two Sum", 1],
  ]);
  // A company with no type counts in the ranking, never in a type's mix.
  assert.equal(m.families.length, 2);
});

test("every sentence states the computed numbers, and nothing when there is no data", () => {
  const m = mostAskedOf(INPUT);
  assert.equal(m.asOf, "2026-12-14");
  assert.match(m.answer, /^Two Sum is the most widely asked coding question .*: 3 of the 5 companies/);
  assert.match(m.answer, /followed by Valid Parentheses \(3\) and Number of Islands \(2\)/);
  assert.deepEqual(
    m.faq.map((f) => f.q),
    [
      "What is the most asked coding question in interviews?",
      "Which DSA topics do companies ask most?",
      "Do service companies ask easier coding questions than product companies?",
      "How is this list made?",
      "How often is it updated?",
    ],
  );
  assert.match(m.faq[2].a, /100% of the questions tagged for service companies such as TCS and Infosys are easy, against 20%/);
  assert.match(m.method, /this copy is from 2026-12-14\.$/);

  const empty = mostAskedOf({ generatedAt: "2026-12-14T00:00:00Z", topics: {}, companies: [] });
  assert.equal(empty.top.length, 0);
  assert.equal(empty.families.length, 0);
  assert.match(empty.answer, /No company/);
  assert.deepEqual(empty.faq.map((f) => f.q), ["How is this list made?", "How often is it updated?"]);
});

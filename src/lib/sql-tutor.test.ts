import { test } from "node:test";
import assert from "node:assert/strict";
import { RUNGS } from "./tutor.js";
import { SQL_HELD_BACK, SQL_HELD_INLINE, SQL_RUNGS, SQL_TOP_RUNG, buildSqlTutorMessages, looksLikeQuery, sqlGate, type SqlTutorContext } from "./sql-tutor.js";

test("the SQL ladder lines up with the problem ladder: same help, same code policy, same reading", () => {
  assert.equal(SQL_RUNGS.length, RUNGS.length);
  assert.equal(SQL_TOP_RUNG, 6);
  SQL_RUNGS.forEach((r, i) => {
    assert.equal(r.help, RUNGS[i]!.help, `${r.key} help`);
    assert.equal(r.code, RUNGS[i]!.code, `${r.key} code`);
    assert.deepEqual(r.material, RUNGS[i]!.material, `${r.key} material`);
  });
  assert.equal(new Set(SQL_RUNGS.map((r) => r.key)).size, SQL_RUNGS.length);
});

const CTX: SqlTutorContext = {
  title: "Main-Stage Fest Events",
  statement: "Return event_id, title and rating for odd event_id that are not workshops.",
  tables: [{ name: "FestEvent", columns: [{ name: "event_id", type: "int" }, { name: "category", type: "enum", values: ["Music", "Workshop"] }], primaryKey: ["event_id"] }],
  ordered: true,
  examples: [{ input: { FestEvent: { columns: ["event_id", "category"], rows: [[1, "Music"], [2, null]] } }, output: { columns: ["event_id"], rows: [[1]] } }],
  rung: 0,
  hints: ["Odd means MOD 2 = 1."],
  editorial: "Filter, then sort.",
  solution: { query: "SELECT event_id FROM FestEvent WHERE event_id % 2 = 1", alternatives: ["SELECT event_id FROM FestEvent WHERE MOD(event_id, 2) = 1"] },
  query: "SELECT *\nFROM FestEvent",
  lastSubmission: { verdict: "WRONG_ANSWER", passed: 3, total: 30, current: true },
  history: [],
  message: "Where do I start?",
};

const textOf = (rung: number) => buildSqlTutorMessages({ ...CTX, rung }, "SYSTEM").map((m) => m.content).join("\n");

test("the model reads the hints from Hint, the editorial from Clause plan, the reference from Skeleton", () => {
  const at = [0, 3, 4, 5].map(textOf);
  assert.doesNotMatch(at[0]!, /MOD 2 = 1|Filter, then sort|% 2 = 1/);
  assert.match(at[1]!, /MOD 2 = 1/);
  assert.doesNotMatch(at[1]!, /Filter, then sort/);
  assert.match(at[2]!, /Filter, then sort/);
  assert.doesNotMatch(at[2]!, /REFERENCE QUERY/);
  assert.match(at[3]!, /REFERENCE QUERY[\s\S]*MOD\(event_id, 2\)/);
});

test("the tables, the examples (NULL spelled out), the order rule and the student's numbered query are all there", () => {
  const t = textOf(0);
  assert.match(t, /Table FestEvent\n {2}event_id int\n {2}category enum \(Music, Workshop\)\n {2}primary key: event_id/);
  assert.match(t, /2 \| NULL/);
  assert.match(t, /Expected result:\nevent_id\n1/);
  assert.match(t, /compared in order/);
  assert.match(t, /1\| SELECT \*\n2\| FROM FestEvent/);
  assert.match(t, /3 of 30 datasets passed/);
});

/** Feeds the text through the gate in the given chunk sizes and returns what came out. */
const through = (rung: number, text: string, size: number) => {
  const gate = sqlGate(rung);
  let out = "";
  for (let i = 0; i < text.length; i += size) out += gate.push(text.slice(i, i + size));
  return out + gate.end();
};
const SIZES = [1, 2, 5, 1000];

test("what reads as a query, and what is only words about one", () => {
  assert.ok(looksLikeQuery("SELECT title FROM FestEvent"));
  assert.ok(looksLikeQuery("select title"));
  assert.ok(looksLikeQuery("GROUP BY city HAVING COUNT(*) > 2"));
  assert.ok(looksLikeQuery("WHERE event_id % 2 = 1", { strict: true }));
  assert.ok(!looksLikeQuery("WHERE event_id % 2 = 1"));
  assert.ok(!looksLikeQuery("LEFT JOIN"));
  assert.ok(!looksLikeQuery("GROUP BY", { strict: true }));
  assert.ok(!looksLikeQuery("row 3 → dropped, a workshop", { anyCase: false }));
  assert.ok(!looksLikeQuery("select the rows from the table where the id is odd", { anyCase: false }));
});

test("below Skeleton an inline query is held, a named clause is not", () => {
  const text = "Try `SELECT title FROM FestEvent` first. A `LEFT JOIN` keeps rows.\nDone.";
  for (const size of SIZES) {
    assert.equal(through(3, text, size), `Try ${SQL_HELD_INLINE} first. A \`LEFT JOIN\` keeps rows.\nDone.`, `chunks of ${size}`);
  }
  // Questions may not even give the condition.
  assert.equal(through(0, "Is it `WHERE event_id % 2 = 1`?", 3), `Is it ${SQL_HELD_INLINE}?`);
  assert.equal(through(4, "Is it `WHERE event_id % 2 = 1`?", 3), "Is it `WHERE event_id % 2 = 1`?");
});

test("a query written on its own lines is held, and a sql block below Skeleton", () => {
  const loose = "Here:\nSELECT event_id, title\nFROM FestEvent\nThat's it.";
  for (const size of SIZES) {
    assert.equal(through(2, loose, size), `Here:\n${SQL_HELD_BACK}\nFROM FestEvent\nThat's it.`, `chunks of ${size}`);
  }
  const fenced = "Like this:\n```sql\nSELECT 1;\n```\nOk.";
  assert.equal(through(1, fenced, 4), `Like this:\n${SQL_HELD_BACK}\nOk.`);
});

test("a Clause plan's text block passes plain steps and holds a step written as SQL", () => {
  const plan = "```text\n1. FROM FestEvent, every event\n2. SELECT event_id, title FROM FestEvent\n3. Keep odd ids only\n```\nGo.";
  for (const size of SIZES) {
    assert.equal(through(4, plan, size), `\`\`\`text\n1. FROM FestEvent, every event\n${SQL_HELD_BACK}\n3. Keep odd ids only\n\`\`\`\nGo.`, `chunks of ${size}`);
  }
});

test("prose, lists, bold and example cards stream through untouched", () => {
  const prose = "**Key idea:** look at the ids.\n- One row per event\n1. Odd ids only\nI think so.\n```example\nInput: rows 1, 2\nrow 1 → kept\nOutput: 1\n```\nYour turn: which rows stay?";
  for (const size of SIZES) assert.equal(through(0, prose, size), prose, `chunks of ${size}`);
});

test("an example card that slips into SQL is closed and held", () => {
  const card = "See:\n```example\nInput: rows 1, 2\nSELECT event_id FROM FestEvent\n```\nDone.";
  assert.equal(through(0, card, 3), `See:\n\`\`\`example\nInput: rows 1, 2\n\`\`\`\n${SQL_HELD_BACK}\nDone.`);
});

test("from Skeleton up everything passes", () => {
  const all = "Like this:\n```sql\nSELECT event_id\nFROM FestEvent /* TODO */\n```\nand `SELECT 1 FROM t`.";
  assert.equal(through(5, all, 3), all);
  assert.equal(through(6, all, 1), all);
});

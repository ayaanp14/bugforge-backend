import { RUNGS, TUTOR_LIMITS, codeGate, fence, rungOf, type ChatMessage, type Rung, type TutorTurnText } from "./tutor.js";

/**
 * The tutor on a SQL problem (2026-12-16, the owner's ask: "show tutor in sql
 * also") — the problem tutor's ladder (lib/tutor.ts) worded for queries.
 * Pure; sql-tutor.test.ts. services/sql-tutor.ts does the I/O.
 *
 * The rungs line up index for index with RUNGS — the same help each counts
 * as and the same code policy, and the same reading as the rung grows (the
 * problem's hints from Hint, its editorial from Clause plan, the reference
 * query from Skeleton) — so `rungFor`, `rungOf` and the skill profile's
 * reading of tutor help serve this ladder unchanged, as they do the bug
 * hunts'. What changes is the method: a query is read as what one output row
 * is, which rows feed it, and what the data hides (NULLs, ties, duplicates,
 * rows with no match) before it is about clauses.
 *
 * The other change is the gate. Below Skeleton the problem tutor's gate holds
 * fenced code back; a SQL answer fits on one line, so `sqlGate` also holds an
 * inline span or a line that reads as a query (`queryGate`). Prose that only
 * *names* a clause — "a `LEFT JOIN` keeps the unmatched rows" — is the Hint
 * rung's whole job and passes.
 */

export const SQL_RUNGS: readonly Rung[] = [
  {
    ...RUNGS[0]!,
    key: "questions",
    label: "Questions",
    may: "Talk it through with the student. Answer questions about what the statement asks and why a visible example's output holds exactly those rows — walk the example's rows by hand (an example block helps). Say what their own query does, clause by clause, and which rows it keeps or loses on an example. React to their ideas: say plainly whether a guess is right, partly right or wrong, and why. Then ask one short guiding question that lets them find the next step themselves.",
    mayNot: "name a clause, join type, function or window the problem needs; describe how to write the query; drop a hint in passing, in brackets or under the word \"Hint\"; write SQL",
    ask: "I'm stuck. Can you help me think it through?",
  },
  {
    ...RUNGS[1]!,
    key: "plan",
    label: "Result plan",
    may: "Help the student pin the result down in plain words: what one output row stands for (one per what?), which tables and rows it comes from, which rows are kept or dropped, and how the output is ordered. A question first where a question will do.",
    mayNot: "name the clause, join type, function or window that does it, even in passing or in brackets; write SQL",
    ask: "What should one row of the result be, and where does it come from?",
  },
  {
    ...RUNGS[2]!,
    key: "edge",
    label: "Edge cases",
    may: "Work through what the data can hide with the student: NULLs, ties, duplicates, rows with no match in the other table, empty groups, and the order the output must follow — which of them these tables can hold, and what the result must do with each.",
    mayNot: "name the clause, join type or function that handles them, even in passing or in brackets; write SQL",
    ask: "Which edge cases in the data could break my query?",
  },
  {
    ...RUNGS[3]!,
    key: "hint",
    label: "Hint",
    may: "Give one hint: the key clause, join type, function or window that fits, and why it fits this problem. The problem's own hints are in the reference below — build on them rather than past them.",
    mayNot: "lay the query out clause by clause; write a query or a condition in SQL",
    ask: "Can I have a hint?",
  },
  {
    ...RUNGS[4]!,
    key: "clauses",
    label: "Clause plan",
    may: "Lay the query out as numbered steps in plain words, one per clause in the order they are written (FROM and joins, WHERE, GROUP BY, HAVING, SELECT, ORDER BY), inside a ```text block, saying what each step keeps or computes.",
    mayNot: "write the query, or any step as a whole SQL condition or expression",
    ask: "Can you walk me through the query clause by clause, in plain words?",
  },
  {
    ...RUNGS[5]!,
    key: "skeleton",
    label: "Skeleton",
    may: "Give the query's skeleton in MySQL inside a ```sql block: every clause in place, with the key expressions and conditions left as /* TODO: … */ comments that say what each must do.",
    mayNot: "fill in the TODOs or write the complete query",
    ask: "Can you show me the skeleton of the query?",
  },
  {
    ...RUNGS[6]!,
    key: "solution",
    label: "Solution",
    may: "Explain the full query and show it in MySQL, then what to take away: the idea to remember and how to recognise the pattern next time. Mention another correct way when the reference has one.",
    mayNot: "pretend the reference is the only correct query — the student's own working variant is fine",
    ask: "Please show me the full query and explain it.",
  },
];

export const SQL_TOP_RUNG = SQL_RUNGS.length - 1;

/** A table as the statement shows it. */
export interface SqlTutorTable {
  name: string;
  columns: Array<{ name: string; type: string; values?: string[] }>;
  primaryKey?: string[];
  note?: string;
}

/** A grid of cells: an example's input table or its expected result. */
export interface SqlGrid {
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface SqlTutorContext {
  title: string;
  statement: string;
  tables: SqlTutorTable[];
  /** True when the statement fixes the row order. */
  ordered: boolean;
  /** Visible examples only — the hidden datasets are never generated for the tutor. */
  examples: Array<{ input: Record<string, SqlGrid>; output: SqlGrid }>;
  rung: number;
  hints: string[];
  editorial: string | null;
  /** The reference query and the other correct ones, read from Skeleton up. */
  solution: { query: string; alternatives: string[] } | null;
  query: string | null;
  /** The last submission; `current`: its query is the one shared now. */
  lastSubmission: { verdict: string; passed: number; total: number; current?: boolean } | null;
  /** lib/tutor.ts TutorContext.codeChanged. */
  codeChanged?: boolean | null;
  history: TutorTurnText[];
  message: string;
  climbed?: boolean;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (cut at ${n} characters)` : s);
const rungAt = (n: number) => SQL_RUNGS[rungOf(n)]!;

/** Rows a grid shows the model: enough to trace by hand, never a whole table. */
const GRID_ROWS = 12;

const cellText = (c: string | number | null) => (c === null ? "NULL" : String(c));
function gridText(g: SqlGrid): string {
  const lines = [g.columns.join(" | "), ...g.rows.slice(0, GRID_ROWS).map((r) => r.map(cellText).join(" | "))];
  if (!g.rows.length) lines.push("(no rows)");
  if (g.rows.length > GRID_ROWS) lines.push(`… ${g.rows.length - GRID_ROWS} more rows`);
  return lines.join("\n");
}

function schemaText(tables: SqlTutorTable[]): string {
  return tables
    .map((t) => {
      const cols = t.columns.map((c) => `  ${c.name} ${c.type}${c.values?.length ? ` (${c.values.join(", ")})` : ""}`).join("\n");
      const key = t.primaryKey?.length ? `\n  primary key: ${t.primaryKey.join(", ")}` : "";
      return `Table ${t.name}\n${cols}${key}${t.note ? `\n  ${t.note}` : ""}`;
    })
    .join("\n\n");
}

const numberedLines = (code: string): string => {
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  const width = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(width)}| ${l}`).join("\n");
};

/** lib/tutor.ts buildTutorMessages' order — stable first, fresh last — over a SQL problem. */
export function buildSqlTutorMessages(ctx: SqlTutorContext, system: string): ChatMessage[] {
  const rung = rungAt(ctx.rung);
  const index = rungOf(ctx.rung);
  const examples = ctx.examples
    .slice(0, TUTOR_LIMITS.examples)
    .map((e, i) => {
      const inputs = Object.entries(e.input).map(([name, g]) => `${name}:\n${gridText(g)}`);
      return `Example ${i + 1}\n${inputs.join("\n\n")}\n\nExpected result:\n${gridText(e.output)}`;
    })
    .join("\n\n");
  const problem = [
    `SQL problem: ${ctx.title} (MySQL)`,
    fence("STATEMENT", clip(ctx.statement, TUTOR_LIMITS.statement)),
    fence("TABLES", schemaText(ctx.tables)),
    ctx.ordered ? "The result is compared in order: the statement fixes the row order." : "The result's rows are compared in any order; only its columns (by name) and rows count.",
    examples ? fence("VISIBLE EXAMPLES", clip(examples, TUTOR_LIMITS.statement)) : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const material: string[] = [];
  if (rung.material.hints && ctx.hints.length) {
    material.push(fence("THE PROBLEM'S HINTS", ctx.hints.map((h, i) => `${i + 1}. ${clip(h, TUTOR_LIMITS.hint)}`).join("\n")));
  }
  if (rung.material.editorial && ctx.editorial) material.push(fence("EDITORIAL", clip(ctx.editorial, TUTOR_LIMITS.editorial)));
  if (rung.material.solution && ctx.solution) {
    const others = ctx.solution.alternatives.map((q, i) => `-- Another correct query (${i + 1})\n${q}`).join("\n\n");
    material.push(fence("REFERENCE QUERY (MySQL)", clip([ctx.solution.query, others].filter(Boolean).join("\n\n"), TUTOR_LIMITS.solution)));
  }
  const rungBlock = [
    `Current rung: ${index} of ${SQL_TOP_RUNG} — ${rung.label}.`,
    `At this rung you may: ${rung.may}`,
    `At this rung you must not: ${rung.mayNot}.`,
    material.length
      ? `Reference material for this rung (for you; quote it only as far as the rung allows):\n\n${material.join("\n\n")}`
      : "You have no reference material at this rung: the statement, the tables, the examples and the student's own query are all you need.",
  ].join("\n");

  const history: ChatMessage[] = ctx.history.slice(-TUTOR_LIMITS.history).map((t) =>
    t.role === "student"
      ? { role: "user", content: clip(t.content, TUTOR_LIMITS.message) }
      : { role: "assistant", content: t.content.length > TUTOR_LIMITS.answerInHistory ? `${t.content.slice(0, TUTOR_LIMITS.answerInHistory)} …` : t.content },
  );

  const work: string[] = [];
  if (ctx.query && ctx.query.trim()) {
    if (ctx.codeChanged === true) {
      work.push("The student has CHANGED their query since your last reply. Read the version below fresh: anything said earlier about its lines may no longer apply — do not repeat it. Notice what is different, and say so if they fixed something.");
    } else if (ctx.codeChanged === false) {
      work.push("The student's query is unchanged since your last reply — do not repeat what you already said about it; move them forward.");
    }
    work.push(fence("STUDENT'S QUERY RIGHT NOW (MySQL), lines numbered", numberedLines(clip(ctx.query, TUTOR_LIMITS.code))));
  } else {
    work.push("The student has not shared a query with this message.");
  }
  if (ctx.lastSubmission) {
    const s = ctx.lastSubmission;
    const when = s.current === false ? " (of an EARLIER query — the query above has changed since; trust the query above)" : "";
    work.push(fence("LAST SUBMISSION", `Last submission${when}: ${s.verdict.replace(/_/g, " ").toLowerCase()}, ${s.passed} of ${s.total} datasets passed.`));
  }

  return [
    { role: "system", content: system },
    { role: "system", content: problem },
    { role: "system", content: rungBlock },
    ...history,
    { role: "system", content: work.join("\n\n") },
    {
      role: "system",
      content:
        `Reminder — rung ${index}, ${rung.label}: you must not ${rung.mayNot}. Answer the student's message below at this rung — respond to exactly what they wrote, in a different way from your earlier replies, short and scannable. Any walk through rows goes inside one \`\`\`example block (Input: / row → kept or dropped / Output:), never as loose lines.` +
        (ctx.climbed ? ` The student has just pressed "More help" to reach this rung: give this rung's help now — ${rung.may} — and only then hand the turn back.` : ""),
    },
    { role: "user", content: clip(ctx.message, TUTOR_LIMITS.message) },
  ];
}

// ── The query gate ───────────────────────────────────────────────────

/** Said in place of a fenced block or a query line a rung does not allow. */
export const SQL_HELD_BACK = "*(Query held back at this rung. Ask for more help to see the skeleton.)*";
/** Said in place of an inline `query` a rung does not allow. */
export const SQL_HELD_INLINE = "*(query held back)*";

const CLAUSES: readonly string[] = ["SELECT", "FROM", "WHERE", "GROUP\\s+BY", "HAVING", "ORDER\\s+BY", "JOIN", "OVER\\s*\\(", "PARTITION\\s+BY", "UNION", "LIMIT\\s+\\d", "CASE\\s+WHEN", "WITH\\s+\\w+\\s+AS\\s*\\("];
const clauseRes = (flags: string) => CLAUSES.map((c) => new RegExp(`\\b${c}`, flags));
const ANY_CASE = clauseRes("i");
const UPPER = clauseRes("");
const CONDITION = /(<>|!=|<=|>=|=|<|>|%|\bLIKE\b|\bIN\s*\(|\bBETWEEN\b|\bIS\s+(NOT\s+)?NULL\b)/i;

/**
 * Text that reads as a query rather than words about one: two clauses, or a
 * SELECT/WITH lead — and, `strict` (the rungs that may not name a clause at
 * all), one clause with a condition (`WHERE event_id % 2 = 1`). `anyCase`
 * off for prose-like places (an example card's lines), where lower-case
 * "select rows from the table where …" is English.
 */
export function looksLikeQuery(text: string, opts: { strict?: boolean; anyCase?: boolean } = {}): boolean {
  const res = opts.anyCase === false ? UPPER : ANY_CASE;
  const n = res.filter((re) => re.test(text)).length;
  if (n >= 2) return true;
  if (new RegExp(`^\\s*(?:[-*+]\\s+|\\d+[.)]\\s+)?(SELECT|WITH)\\b`, opts.anyCase === false ? "" : "i").test(text)) return true;
  return Boolean(opts.strict && n >= 1 && CONDITION.test(text));
}

/** A line's start while it could still be a list marker followed by an upper-case word. */
const COULD_LEAD = /^\s*(?:[-*+]|\d+[.)]?)?\s*[A-Z]*$/;
/** A line that starts with a clause keyword: held whole until its end, then judged. */
const QUERY_LEAD = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(SELECT|WITH|FROM|WHERE|GROUP|ORDER|HAVING|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|UNION|LIMIT|PARTITION|CASE)\b/;

/**
 * The query gate, after codeGate: below Skeleton (code policy not "code") it
 * holds an inline `…` span and a clause-led line that read as a query. Text
 * streams through as it comes except an inline span (held to its closing
 * backtick) and a line whose first word is an upper-case clause keyword
 * (held to its end) — prose lines are decided at their first lower-case
 * letter, so a paragraph never waits for itself. A query written mid-sentence
 * without backticks is the one thing it does not see; the prompt asks for
 * backticks, and the rung's words forbid it.
 */
export function queryGate(rung: number): { push(text: string): string; end(): string } {
  const policy = SQL_RUNGS[rungOf(rung)]!.code;
  if (policy === "code") return { push: (t) => t, end: () => "" };
  const strict = policy === "none";

  let head: string | null = ""; // the line's start while it could still be clause-led
  let line: string | null = null; // a clause-led line, held whole
  let span: string | null = null; // an inline code span, from its opening backtick

  const judgeLine = (l: string) => (looksLikeQuery(l, { strict }) ? SQL_HELD_BACK : l);
  const judgeSpan = (s: string) => (looksLikeQuery(s.slice(1, -1), { strict }) ? SQL_HELD_INLINE : s);

  const push = (text: string): string => {
    let out = "";
    for (const ch of text) {
      if (line !== null) {
        if (ch === "\n") {
          out += `${judgeLine(line)}\n`;
          line = null;
          head = "";
        } else line += ch;
        continue;
      }
      if (span !== null) {
        span += ch;
        if (ch === "`") {
          // An empty span is two backticks of a fence line on its way: let them through.
          out += span.length === 2 ? span : judgeSpan(span);
          span = null;
        } else if (ch === "\n") {
          out += span; // never closed on its line: not a span
          span = null;
          head = "";
        }
        continue;
      }
      if (head !== null) {
        head += ch;
        if (ch === "\n") {
          out += head;
          head = "";
        } else if (!COULD_LEAD.test(head)) {
          if (QUERY_LEAD.test(head)) {
            line = head;
          } else {
            const last = head.slice(-1);
            out += head.slice(0, -1);
            head = null;
            if (last === "`") span = "`";
            else out += last;
          }
        }
        continue;
      }
      if (ch === "`") {
        span = "`";
        continue;
      }
      out += ch;
      if (ch === "\n") head = "";
    }
    return out;
  };

  const end = (): string => {
    let out = "";
    if (line !== null) out += judgeLine(line);
    if (span !== null) out += span;
    if (head) out += head;
    line = span = null;
    head = "";
    return out;
  };

  return { push, end };
}

/**
 * The SQL tutor's whole gate: codeGate (fences — a ```sql block below
 * Skeleton, a query line in an example card) then queryGate (inline spans and
 * clause-led lines, inside a Clause plan's ```text block too).
 */
export function sqlGate(rung: number): { push(text: string): string; end(): string } {
  const fences = codeGate(rung, { isCode: (l) => looksLikeQuery(l, { anyCase: false }), heldBack: SQL_HELD_BACK });
  const queries = queryGate(rung);
  return {
    push: (t) => queries.push(fences.push(t)),
    end: () => queries.push(fences.end()) + queries.end(),
  };
}

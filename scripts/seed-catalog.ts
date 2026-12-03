/**
 * Seeds the hand-authored classic-problem catalog (scripts/catalog/*).
 *
 *   npx tsx scripts/seed-catalog.ts --seed [--count 5000] [--only <slug,slug,…>]
 *   npx tsx scripts/seed-catalog.ts --validate [--only <slug>] [--lang js|py|all|<language>] [--workers N]
 *   npx tsx scripts/seed-catalog.ts --editorials [--only <slug,slug,…>]
 *
 * Each problem gets: description/hints/signature, stub-only starter code for
 * all 13 languages, Python reference solution, visible example cases, and
 * `--count` deterministic hidden cases. Validation runs the authored
 * solutions against every DB case through the real execution path
 * (applyDriver → runBatch); `--lang all` covers every language authored,
 * which is what gates a language appearing in the editorial's picker.
 * `--editorials` rewrites only the editorial prose + solutions map of problems
 * already seeded, leaving their test suites alone.
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { runBatch } from "../src/lib/batch-judge.js";
import { ALL_LANGUAGES, applyDriver, renderStub, type Language } from "../src/lib/driver-codegen.js";
import { CATALOG } from "./catalog/index.js";
import { makeRng, solutionsJson, type CatalogProblem } from "./catalog/types.js";
import { flushContentCaches } from "./content-caches.js";
import { assignProblemNumbers } from "../src/lib/problem-numbers.js";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const HIDDEN = parseInt(opt("count") ?? "5000", 10);
// --only takes a comma-separated list, so one run can cover a whole authoring
// wave without touching the problems already seeded at full case count.
const ONLY = opt("only")?.split(",").map((x) => x.trim()).filter(Boolean) ?? null;
/** `--count`, lowered for the few problems that cap their own suite (CatalogProblem.hiddenCount). */
const hiddenFor = (spec: CatalogProblem) => Math.min(HIDDEN, spec.hiddenCount ?? HIDDEN);

function specs(): CatalogProblem[] {
  const seen = new Set<string>();
  const out: CatalogProblem[] = [];
  for (const p of CATALOG) {
    if (seen.has(p.slug)) throw new Error(`duplicate slug in catalog: ${p.slug}`);
    seen.add(p.slug);
    if (!ONLY || ONLY.includes(p.slug)) out.push(p);
  }
  return out;
}

async function seedOne(spec: CatalogProblem) {
  const starterCode = Object.fromEntries(ALL_LANGUAGES.map((lang) => [lang, renderStub(lang, spec.signature)]));
  // Editorial markdown is prose only; the code lives in `solutions` as
  // structured data so the Editorial tab can switch languages directly.
  const editorial = spec.editorial ?? null;
  const solutions = solutionsJson(spec.solutions);
  const problem = await prisma.problem.upsert({
    where: { slug: spec.slug },
    update: {
      title: spec.title, description: spec.description, difficulty: spec.difficulty,
      tags: spec.tags, hints: spec.hints, editorial, solutions, starterCode, signature: spec.signature as object,
      referenceSolution: spec.solutions.python, referenceLanguage: "python", isPublished: true,
    },
    create: {
      slug: spec.slug, title: spec.title, description: spec.description, difficulty: spec.difficulty,
      tags: spec.tags, hints: spec.hints, editorial, solutions, starterCode, signature: spec.signature as object,
      referenceSolution: spec.solutions.python, referenceLanguage: "python", isPublished: true,
      timeLimitMs: 2000, memoryLimitMb: 256,
    },
  });

  await prisma.testCase.deleteMany({ where: { problemId: problem.id } });
  const rows: Array<{ problemId: string; input: string; expectedOutput: string; isHidden: boolean; orderIndex: number }> = [];
  spec.examples.forEach((ex, i) =>
    rows.push({ problemId: problem.id, input: ex.input, expectedOutput: ex.expectedOutput, isHidden: false, orderIndex: i }));
  const rng = makeRng(spec.slug);
  for (let i = 0; i < hiddenFor(spec); i++) {
    const c = spec.gen(rng);
    rows.push({ problemId: problem.id, input: c.input, expectedOutput: c.expectedOutput, isHidden: true, orderIndex: spec.examples.length + i });
  }
  for (let i = 0; i < rows.length; i += 2000) {
    await prisma.testCase.createMany({ data: rows.slice(i, i + 2000) });
  }
}

async function seed() {
  const list = specs();
  const resume = flag("resume");
  console.log(`Seeding ${list.length} catalog problems × (${HIDDEN} hidden)…${resume ? " [resume]" : ""}`);
  let done = 0;
  for (const spec of list) {
    // --resume: skip problems that already carry the full expected suite
    // (lets a run continue after a dropped connection without redoing work).
    if (resume) {
      const existing = await prisma.problem.findUnique({
        where: { slug: spec.slug },
        select: { _count: { select: { testCases: true } } },
      });
      if (existing && existing._count.testCases === spec.examples.length + hiddenFor(spec)) {
        done++;
        if (done % 10 === 0 || done === list.length) console.log(`  ${done}/${list.length} (skip: ${spec.slug})`);
        continue;
      }
    }
    // Shared hosts kill long-lived connections; retry each problem a few
    // times — deleteMany+createMany makes a retry safe after partial writes.
    for (let attempt = 1; ; attempt++) {
      try {
        await seedOne(spec);
        break;
      } catch (e) {
        if (attempt >= 4) throw e;
        console.log(`  retry ${attempt} for ${spec.slug}: ${(e as Error).message.slice(0, 100)}`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
    done++;
    if (done % 10 === 0 || done === list.length) console.log(`  ${done}/${list.length} (latest: ${spec.slug})`);
  }
  console.log(`Done: ${done} problems.`);
  // New problems take the next numbers now rather than at the next API boot
  // (src/lib/problem-numbers.ts); re-seeded ones keep theirs.
  const numbered = await assignProblemNumbers();
  if (numbered > 0) console.log(`Numbered ${numbered} new problem(s).`);
}

/**
 * --editorials: write only `editorial` + `solutions` for already-seeded
 * problems. Prose changes are frequent and touch nothing the judge reads;
 * running --seed for them would delete and recreate ~5 000 identical test
 * cases per problem, which against the ~500 ms/round-trip prod host turns a
 * three-minute update into hours. Same two columns backfill-editorials.ts
 * confines itself to, for the same reason.
 */
async function editorials() {
  const list = specs();
  console.log(`Updating editorials for ${list.length} catalog problems…`);
  let done = 0, skipped = 0;
  for (const spec of list) {
    const editorial = spec.editorial ?? null;
    const solutions = solutionsJson(spec.solutions);
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await prisma.problem.updateMany({ where: { slug: spec.slug }, data: { editorial, solutions } });
        if (r.count === 0) { skipped++; console.log(`  SKIP ${spec.slug} (not seeded)`); }
        break;
      } catch (e) {
        if (attempt >= 4) throw e;
        console.log(`  retry ${attempt} for ${spec.slug}: ${(e as Error).message.slice(0, 100)}`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
    done++;
    if (done % 50 === 0 || done === list.length) console.log(`  ${done}/${list.length} (latest: ${spec.slug})`);
  }
  console.log(`Done: ${done - skipped} updated${skipped ? `, ${skipped} not seeded` : ""}.`);
}

async function validate() {
  const list = specs();
  const langArg = opt("lang");
  let pass = 0, fail = 0;
  const failures: string[] = [];

  type Seeded = { timeLimitMs: number; memoryLimitMb: number; testCases: { input: string; expectedOutput: string }[] };

  async function check(spec: CatalogProblem, problem: Seeded, lang: Language, code: string) {
    try {
      const r = await runBatch(
        applyDriver(lang, spec.signature, code), lang,
        problem.testCases.map((tc) => ({ input: tc.input, expectedOutput: tc.expectedOutput })),
        { timeLimitMs: problem.timeLimitMs, memoryLimitMb: problem.memoryLimitMb }
      );
      const ok = r.perCase.filter((x) => x.passed).length;
      if (ok === problem.testCases.length) {
        pass++;
        console.log(`PASS ${spec.slug} [${lang}] (${ok} cases, ${r.runtimeMs}ms)`);
      } else {
        fail++;
        const bad = r.perCase.map((x, i) => ({ x, i })).find(({ x }) => !x.passed)!;
        const tc = problem.testCases[bad.i];
        const msg = `FAIL ${spec.slug} [${lang}] case ${bad.i + 1}: ${bad.x.status} — in=${tc.input.slice(0, 60)} want=${tc.expectedOutput.slice(0, 40)} got=${(bad.x.actualOutput ?? bad.x.stderr ?? bad.x.compile_output ?? "").slice(0, 80)}`;
        failures.push(msg);
        console.log(msg);
      }
    } catch (e) {
      fail++;
      const msg = `FAIL ${spec.slug} [${lang}] threw: ${(e as Error).message}`;
      failures.push(msg);
      console.log(msg);
    }
  }

  // --lang py|js validate one language; --lang all (or a bare language name)
  // covers every solution authored for the problem, which is what gates a
  // language appearing in the editorial's picker.
  async function validateSpec(spec: CatalogProblem) {
    const authored = ALL_LANGUAGES.filter((l) => typeof spec.solutions[l] === "string" && spec.solutions[l]!.length > 0);
    const wanted =
      !langArg ? (["python", "javascript"] as Language[])
      : langArg === "py" ? (["python"] as Language[])
      : langArg === "js" ? (["javascript"] as Language[])
      : langArg === "all" ? authored
      : authored.filter((l) => l === langArg);
    if (wanted.length === 0) return;
    // One read per problem, shared by its languages: a suite is ~5,000 rows.
    const problem = await prisma.problem.findUnique({
      where: { slug: spec.slug },
      select: {
        timeLimitMs: true,
        memoryLimitMb: true,
        testCases: { orderBy: { orderIndex: "asc" }, select: { input: true, expectedOutput: true } },
      },
    });
    if (!problem || problem.testCases.length === 0) { console.log(`SKIP ${spec.slug} (not seeded)`); return; }
    for (const lang of wanted) {
      const code = spec.solutions[lang];
      if (!code) { console.log(`SKIP ${spec.slug} [${lang}] (not authored)`); continue; }
      await check(spec, problem, lang, code);
    }
  }

  // --workers N: N problems at once. The judge runs as many programs as it
  // has cores (ES_PARALLELISM); more workers than that only queue there.
  const workers = Math.max(1, parseInt(opt("workers") ?? "1", 10) || 1);
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < list.length) await validateSpec(list[next++]!);
  }));
  console.log(`\n== ${pass} passed, ${fail} failed`);
  if (failures.length) process.exitCode = 1;
}

(async () => {
  console.log(`Catalog size: ${CATALOG.length} problems.`);
  if (flag("seed")) await seed();
  if (flag("editorials")) await editorials();
  if (flag("seed") || flag("editorials")) await flushContentCaches("catalog");
  if (flag("validate")) await validate();
  if (!flag("seed") && !flag("editorials") && !flag("validate")) {
    console.log("usage: tsx scripts/seed-catalog.ts --seed [--count N] [--only slug] | --editorials [--only slug] | --validate [--only slug]");
  }
  await prisma.$disconnect();
})();

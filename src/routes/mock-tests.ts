import { Router, type RequestHandler } from "express";
import { prisma } from "../lib/prisma.js";
import { isDuplicateKey } from "../lib/seat-claim.js";
import { optionalAuth, requireAuth } from "../middleware/auth.js";
import { executionLimiter } from "../middleware/rate-limit.js";
import { aptitudeTopic, aptitudeCategory } from "../lib/aptitude-topics.js";
import { attemptClock, codingMarks, drawPaper, markFor, type DrawRule, type PaperSection, type SectionPlan } from "../lib/mock-tests.js";
import { isJudgeLanguage } from "../lib/judge-languages.js";
import { codeProblem, judgeArena, judgeCode as judge } from "../lib/assessment-judge.js";
import { ENGINE_DOWN_MESSAGE, isEngineDown } from "../lib/engine-error.js";
import { cached, cachedShared } from "../lib/cache.js";
import { browserCache } from "../lib/http-cache.js";
import { codingPool, questionIndex } from "../services/aptitude-bank.js";
import { TEST_GUIDES } from "../lib/test-guides.js";
import { testSamples } from "../services/test-samples.js";
import { invalidateDashboard } from "../services/dashboard.js";
import { runOfAttempt, simulationCoversSitting } from "../services/simulations.js";
import { QuotaError, meteredCreate } from "../services/entitlements.js";
import { simulationForCompany } from "../lib/simulations/index.js";

/** The company's simulation, for a pattern's pages to point at (lib/simulations): the test is its first round. */
const companySimulationOf = (company: string) => {
  const sim = simulationForCompany(company);
  return sim ? { slug: sim.slug, company: sim.company, family: sim.family } : null;
};
import { sectionTopics } from "../lib/pattern-syllabus.js";
import { simulationHub } from "../services/simulations.js";
import { BREACH_LIMIT, breachCausesOf, isMobileClient, isSignalKind, recordBreach, SIGNAL_CAP, type Signals } from "../lib/skill-tests.js";

/**
 * Full-length placement tests.
 *
 * The rule that shapes this file: while a sitting is in progress the server
 * never sends an answer key or a solution. They appear once, in the result,
 * after the attempt is closed. Everything about the clock is decided from the
 * stored deadlines, so a reload cannot buy time and a stale tab cannot keep a
 * finished section alive.
 *
 * Since 2026-10-05 a sitting is proctored exactly as a skill test is (the
 * owner's ask): laptop or desktop only, full screen, webcam on, and the
 * BREACH_LIMIT-th departure or camera finding ends it as "terminated". The
 * rules and their reasons live in lib/skill-tests.ts and the runner's lock
 * (frontend components/skill-tests/SittingLock.tsx); this file only counts.
 */
const router = Router();

/** The value that marks a sitting live; see MockAttempt.activeKey. */
const activeAttemptKey = (userId: string, testId: string) => `${userId}:${testId}`;

type AttemptRow = Awaited<ReturnType<typeof prisma.mockAttempt.findFirst>>;

/**
 * What an attempt needs of its pattern. Every attempt read — and that means
 * every autosave — used to carry the whole MockTest row, instructions and
 * blurb included; this is the handful of columns the handlers actually touch.
 */
const ATTEMPT_TEST_SELECT = {
  id: true,
  slug: true,
  name: true,
  company: true,
  negativeMark: true,
  sectionalTiming: true,
  totalQuestions: true,
} as const;

/**
 * The catalogue is the same bytes for every signed-out visitor, so their
 * browser may keep it. A signed-in copy carries the caller's own sittings and
 * the resume link, which the SPA refetches the moment one of them changes —
 * a browser cache would hand back the copy from before that.
 */
const publicCatalogueCache = browserCache(120);
const cacheWhenAnonymous: RequestHandler = (req, res, next) =>
  req.user ? next() : publicCatalogueCache(req, res, next);

/** Questions are seeded content: the answer key for one is the same for the whole sitting and every other. */
const QUESTION_TTL_MS = 15 * 60_000;

const sectionPlans = (sections: Array<{ key: string; name: string; orderIndex: number; durationSec: number; questionCount: number; instructions: string | null; kind?: string; marksPerQuestion?: number; blueprint: unknown }>): SectionPlan[] =>
  sections.map((section) => ({
    key: section.key,
    name: section.name,
    orderIndex: section.orderIndex,
    durationSec: section.durationSec,
    questionCount: section.questionCount,
    instructions: section.instructions,
    kind: section.kind === "coding" ? "coding" : "mcq",
    marksPerQuestion: section.marksPerQuestion ?? 1,
    blueprint: (section.blueprint ?? []) as unknown as DrawRule[],
  }));

/**
 * The public shape of a pattern, without the blueprints that fill it.
 *
 * No `sections` here. The catalogue reads `sectionCount` and nothing else off
 * them ("3 sections" on the card), while the detail route below builds its own
 * richer section list — instructions and the topic mix included — and so
 * overwrote this one anyway. Shipping them from the catalogue cost 9.4 KB of
 * a 23.2 KB answer for a number.
 */
const testSummary = (test: any) => ({
  slug: test.slug,
  company: test.company,
  name: test.name,
  family: test.family,
  blurb: test.blurb,
  durationSec: test.durationSec,
  totalQuestions: test.totalQuestions,
  negativeMark: test.negativeMark,
  sectionalTiming: test.sectionalTiming,
  isAdaptive: test.isAdaptive,
  highlights: test.highlights,
  difficulty: test.difficulty,
  sectionCount: (test.sections ?? []).length,
});

/**
 * A pattern is seeded content (scripts/seed-mock-tests.ts) and a sitting draws
 * from it without changing it, so both of these are the same bytes for every
 * candidate. Only the attempts laid over them are personal, and those are
 * fetched alongside rather than inside.
 */
const testCatalogue = () =>
  cachedShared("mock:catalogue:v1", 600, () =>
    prisma.mockTest.findMany({
      where: { published: true },
      orderBy: [{ orderIndex: "asc" }, { name: "asc" }],
      include: { sections: { orderBy: { orderIndex: "asc" } } },
    }),
  );

const testPattern = (slug: string) =>
  cachedShared(`mock:test:v1:${slug}`, 600, () =>
    prisma.mockTest.findFirst({
      where: { slug, published: true },
      include: { sections: { orderBy: { orderIndex: "asc" } } },
    }),
  );

/* ── the clock, enforced ──────────────────────────────────────────── */

/**
 * Grades a sitting and closes it. Idempotent: an attempt already closed is
 * returned untouched, so a submit racing an expiry cannot double-count.
 *
 * "terminated" is a sitting the proctoring ended (POST …/breach). It is
 * graded like any other, so the review still teaches, but it is marked
 * disqualified on the result and never stands as the pattern's best score:
 * what was answered after looking elsewhere is not a result. A placement
 * test has no pass mark or cooldown, so that is all it costs.
 */
async function finishAttempt(attemptId: string, reason: "submitted" | "expired" | "terminated") {
  const attempt = await prisma.mockAttempt.findUnique({
    where: { id: attemptId },
    include: { test: { select: ATTEMPT_TEST_SELECT }, answers: true, codeAnswers: true },
  });
  if (!attempt) return null;
  if (attempt.status !== "in-progress") return attempt;

  const paper = attempt.paper as unknown as PaperSection[];
  const mcqIds = paper.filter((s) => s.kind !== "coding").flatMap((s) => s.questionIds);
  const questions = await prisma.aptitudeQuestion.findMany({
    where: { id: { in: mcqIds } },
    select: { id: true, answer: true, topic: true },
  });
  const keyed = new Map(questions.map((q) => [q.id, q]));
  const answers = new Map(attempt.answers.map((row) => [row.questionId, row]));
  const code = new Map(attempt.codeAnswers.map((row) => [row.problemId, row]));

  let correctCount = 0;
  let wrongCount = 0;
  let skippedCount = 0;
  let score = 0;
  let maxScore = 0;

  const sectionScores = paper.map((section, index) => {
    const marks = section.marksPerQuestion ?? 1;
    let sectionCorrect = 0;
    let sectionWrong = 0;
    let sectionSkipped = 0;
    let sectionTime = 0;
    let sectionScore = 0;
    const sectionMax = section.questionIds.length * marks;
    maxScore += sectionMax;

    if (section.kind === "coding") {
      // Coding is graded on test cases passed, so "correct" means fully
      // solved and a partial solve still earns its share of the marks.
      for (const problemId of section.questionIds) {
        const row = code.get(problemId);
        sectionTime += row?.timeSec ?? 0;
        if (!row || row.submissions === 0) sectionSkipped += 1;
        else if (row.totalCases > 0 && row.passedCases === row.totalCases) sectionCorrect += 1;
        else sectionWrong += 1;
        if (row) sectionScore += codingMarks(row.passedCases, row.totalCases, marks);
      }
    } else {
      for (const questionId of section.questionIds) {
        const row = answers.get(questionId);
        const answered = row != null && row.selected != null;
        const correct = answered && keyed.get(questionId)?.answer === row!.selected;
        sectionTime += row?.timeSec ?? 0;
        if (!answered) sectionSkipped += 1;
        else if (correct) sectionCorrect += 1;
        else sectionWrong += 1;
        sectionScore += markFor(Boolean(correct), answered, attempt.test.negativeMark) * marks;
      }
    }

    score += sectionScore;
    correctCount += sectionCorrect;
    wrongCount += sectionWrong;
    skippedCount += sectionSkipped;
    return {
      index,
      key: section.key,
      name: section.name,
      kind: section.kind ?? "mcq",
      total: section.questionIds.length,
      correct: sectionCorrect,
      wrong: sectionWrong,
      skipped: sectionSkipped,
      timeSec: sectionTime,
      score: Math.round(sectionScore * 100) / 100,
      maxScore: sectionMax,
      accuracy: sectionCorrect + sectionWrong > 0 ? Math.round((sectionCorrect / (sectionCorrect + sectionWrong)) * 100) : null,
    };
  });

  // A negative total is not a meaningful score to show a candidate.
  const finalScore = Math.max(0, Math.round(score * 100) / 100);

  // Claimed on the row, not on the copy read above: a submit racing the lazy
  // expiry both read "in-progress" and both wrote — the same marks twice,
  // with `status` whichever landed last. The first writer closes it; the
  // second reads back what the first wrote.
  const claimed = await prisma.mockAttempt.updateMany({
    where: { id: attemptId, status: "in-progress" },
    data: {
      status: reason,
      // Frees the unique key so the candidate can sit this test again. It is
      // cleared here, in the one statement that closes an attempt, so the
      // column can never disagree with the status.
      activeKey: null,
      submittedAt: new Date(),
      score: finalScore,
      maxScore: Math.round(maxScore * 100) / 100,
      correctCount,
      wrongCount,
      skippedCount,
      sectionScores,
    },
  });
  if (claimed.count === 0) console.warn(`[mock-tests] attempt ${attemptId} was closed by a concurrent writer`);
  // The dashboard's plan ticks "Sit the … mock" from a closed sitting (services/onboarding-plan).
  else invalidateDashboard(attempt.userId);
  return prisma.mockAttempt.findUnique({
    where: { id: attemptId },
    include: { test: { select: ATTEMPT_TEST_SELECT }, answers: true },
  });
}

/**
 * Brings a sitting up to date with the wall clock before anything reads it.
 * A lapsed paper is graded; a lapsed section rolls on to the next one.
 */
async function syncAttempt(attempt: NonNullable<AttemptRow> & { test: any }) {
  if (attempt.status !== "in-progress") return attempt;
  const paper = attempt.paper as unknown as PaperSection[];
  const clock = attemptClock({
    status: attempt.status,
    expiresAt: attempt.expiresAt,
    sectionEndsAt: attempt.sectionEndsAt,
    sectionalTiming: attempt.test.sectionalTiming,
  });

  if (clock.paperExpired) return (await finishAttempt(attempt.id, "expired")) ?? attempt;

  if (clock.sectionExpired) {
    const nextIndex = attempt.currentSection + 1;
    if (nextIndex >= paper.length) return (await finishAttempt(attempt.id, "expired")) ?? attempt;
    // The next section's clock starts where the last one ran out, not now, so
    // a candidate who walked away does not gain the idle minutes.
    const startedAt = attempt.sectionEndsAt ?? new Date();
    const endsAt = new Date(Math.min(startedAt.getTime() + paper[nextIndex].durationSec * 1000, attempt.expiresAt.getTime()));
    const updated = await prisma.mockAttempt.update({
      where: { id: attempt.id },
      data: { currentSection: nextIndex, sectionEndsAt: endsAt },
      include: { test: { select: ATTEMPT_TEST_SELECT } },
    });
    // The new section may itself already have lapsed while the tab was closed.
    return syncAttempt(updated as any);
  }

  return attempt;
}

/* ── the catalogue ────────────────────────────────────────────────── */

/**
 * GET /api/tests
 * Every published pattern, with the candidate's history on each.
 */
router.get("/", optionalAuth, cacheWhenAnonymous, async (req: any, res) => {
  try {
    const userId: string | null = req.user?.userId ?? null;
    const [tests, attempts] = await Promise.all([
      testCatalogue(),
      userId
        ? prisma.mockAttempt.findMany({
            where: { userId },
            orderBy: { startedAt: "desc" },
            select: { id: true, testId: true, status: true, score: true, maxScore: true, startedAt: true, submittedAt: true },
          })
        : Promise.resolve([]),
    ]);

    const byTest = new Map<string, typeof attempts>();
    for (const attempt of attempts) {
      const list = byTest.get(attempt.testId) ?? [];
      list.push(attempt);
      byTest.set(attempt.testId, list);
    }

    res.json({
      tests: tests.map((test) => {
        const mine = byTest.get(test.id) ?? [];
        const done = mine.filter((a) => a.status !== "in-progress" && a.maxScore);
        // A sitting the proctoring ended is counted as sat but is no one's best (finishAttempt).
        const best = done.reduce<number | null>((acc, a) => (a.status !== "terminated" && a.score != null && (acc == null || a.score > acc) ? a.score : acc), null);
        return {
          ...testSummary(test),
          attempts: done.length,
          bestScore: best,
          bestPercent: best != null && done[0]?.maxScore ? Math.round((best / done[0].maxScore) * 100) : null,
          // Only one sitting can be live at a time, so this is the resume link.
          inProgressId: mine.find((a) => a.status === "in-progress")?.id ?? null,
        };
      }),
      families: [
        { id: "service", label: "IT services", blurb: "The mass-recruitment tests: TCS, Infosys, Wipro, Cognizant, Capgemini, Accenture." },
        { id: "product", label: "Product companies", blurb: "Assessment rounds at product firms, where reasoning sits alongside coding." },
        { id: "generic", label: "General practice", blurb: "Full-length papers not tied to one company." },
      ],
    });
  } catch (error: any) {
    console.error("Mock tests list error:", error?.message);
    res.status(500).json({ error: "Could not load the tests" });
  }
});

/**
 * GET /api/tests/:slug
 * One pattern in full, for the instructions screen.
 */
router.get("/:slug", optionalAuth, cacheWhenAnonymous, async (req: any, res) => {
  try {
    const test = await testPattern(req.params.slug);
    if (!test) return res.status(404).json({ error: "Test not found" });
    const [samples, companyHub] = await Promise.all([testSamples(String(req.params.slug)), simulationHub(test.company)]);

    const userId: string | null = req.user?.userId ?? null;
    const attempts = userId
      ? await prisma.mockAttempt.findMany({
          where: { userId, testId: test.id },
          orderBy: { startedAt: "desc" },
          take: 10,
          select: { id: true, status: true, score: true, maxScore: true, correctCount: true, startedAt: true, submittedAt: true },
        })
      : [];

    res.json({
      // The company's simulation — this test, then its interview rounds — for the page to offer (static: safe under cacheWhenAnonymous).
      simulation: companySimulationOf(test.company),
      // The company's tagged coding problems (its catalogue hub), linked from the syllabus; null when it tags none.
      companyHub,
      test: {
        ...testSummary(test),
        instructions: test.instructions,
        sourceNote: test.sourceNote,
        // The pattern's preparation guide (lib/test-guides), shown under the
        // instructions; null for a pattern that has none yet.
        guide: TEST_GUIDES[String(req.params.slug)] ?? null,
        // A dozen questions of the paper's kind from the public aptitude
        // bank (services/test-samples), each with its answer — the edge
        // writes the same ones into the page's HTML.
        samples,
        // The warning that ends a sitting, for the rules stated before Start.
        breachLimit: BREACH_LIMIT,
        sections: test.sections.map((section) => {
          const rules = (section.blueprint ?? []) as unknown as DrawRule[];
          const coding = section.kind === "coding";
          return {
            key: section.key,
            name: section.name,
            kind: coding ? "coding" : "mcq",
            marksPerQuestion: section.marksPerQuestion,
            durationSec: section.durationSec,
            questionCount: section.questionCount,
            instructions: section.instructions,
            // What the section will ask, without saying what it will ask.
            // A coding section describes itself by its difficulty mix, since
            // naming the tags would tell a candidate which algorithm to expect.
            topics: coding
              ? [
                  ...new Set(
                    rules.map((rule) => `${rule.count} ${rule.difficulty ?? "mixed"}`).map((s) => s.replace(/^1 /, "one "))
                  ),
                ]
              : [
                  ...new Set(
                    rules.flatMap((rule) =>
                      rule.topics?.length
                        ? rule.topics.map((id) => aptitudeTopic(id)?.label ?? id)
                        : rule.category
                          ? [aptitudeCategory(rule.category)?.label ?? rule.category]
                          : []
                    )
                  ),
                ],
            // The aptitude topics a multiple-choice section draws, with their pages
            // (lib/pattern-syllabus): the page links each, so the syllabus is a way in.
            aptitudeTopics: coding ? [] : sectionTopics(rules),
          };
        }),
      },
      attempts,
      inProgressId: attempts.find((a) => a.status === "in-progress")?.id ?? null,
    });
  } catch (error: any) {
    console.error("Mock test detail error:", error?.message);
    res.status(500).json({ error: "Could not load the test" });
  }
});

/* ── sitting a paper ──────────────────────────────────────────────── */

/**
 * POST /api/tests/:slug/start
 * Draws a paper and starts the clock. A sitting already in progress is
 * returned instead of a second one, so a double click cannot lose the first.
 */
router.post("/:slug/start", requireAuth, async (req: any, res) => {
  try {
    const test = await testPattern(req.params.slug);
    if (!test) return res.status(404).json({ error: "Test not found" });
    // Laptop or desktop only: the webcam proctor and full screen need one.
    // The page says so before the click; this refuses a click that got past it.
    if (isMobileClient(req.headers)) {
      return res.status(403).json({ error: "Placement tests can only be taken on a laptop or desktop computer.", reason: "device" });
    }

    // Only the id is read, and the row carries the whole drawn paper as
    // JSON — the fast path for a resume was pulling all of it to answer with
    // one string. The authoritative check still happens under the lock below.
    const live = await prisma.mockAttempt.findFirst({
      where: { userId: req.user.userId, testId: test.id, status: "in-progress" },
      select: { id: true },
    });
    if (live) return res.json({ attemptId: live.id, resumed: true });

    const plans = sectionPlans(test.sections);
    // Both pools are seeded content shared by every sitting, so drawing a
    // paper reads them from the cache rather than pulling the whole bank and
    // the whole catalogue out of the database each time — this is the wait a
    // candidate sits through on "Drawing your paper…".
    const [pool, problems] = await Promise.all([
      questionIndex(),
      plans.some((plan) => plan.kind === "coding") ? codingPool() : Promise.resolve([]),
    ]);
    const { paper, shortfalls } = drawPaper(plans, pool, Math.random, problems);
    if (shortfalls.length) {
      console.warn(`Mock test ${test.slug} drew short:`, shortfalls.map((s) => `${s.key} -${s.missing}`).join(", "));
    }
    if (!paper.some((section) => section.questionIds.length > 0)) {
      return res.status(503).json({ error: "This test has no questions available yet" });
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + test.durationSec * 1000);
    const sectionEndsAt = test.sectionalTiming
      ? new Date(Math.min(now.getTime() + paper[0].durationSec * 1000, expiresAt.getTime()))
      : null;

    // One sitting per test at a time, even when two tabs press Start in the
    // same instant: the user's row is locked and the "already running" check
    // repeated under it. Two attempts used to be created, each with its own
    // paper and clock, and the runner showed whichever URL was opened last.
    const userId: string = req.user.userId;
    // One sitting per person per test is a unique index on `activeKey`
    // (see the schema), so the insert is the check: if a live attempt already
    // exists the key collides and the existing one is handed back. That
    // replaces a transaction which locked the candidate's User row across a
    // read and a write — a mutex every other write to that user waited on.
    // A company simulation's assessment round is paid for by the run; any
    // other sitting is metered (1 every 10 days on Free, 1 every 2 days on
    // Pro — lib/plans), or bought with credits when the member asked.
    const viaSimulation = await simulationCoversSitting(userId, test.id, test.slug);
    const create = async (id?: string) => {
      try {
        const attempt = await prisma.mockAttempt.create({
          data: {
            ...(id ? { id } : {}),
            userId,
            testId: test.id,
            activeKey: activeAttemptKey(userId, test.id),
            startedAt: now,
            expiresAt,
            sectionEndsAt,
            currentSection: 0,
            viaSimulation,
            paper: paper as any,
          },
          select: { id: true },
        });
        return { created: true, value: { attemptId: attempt.id, resumed: false } as { attemptId: string; resumed: boolean } | null };
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        const running = await prisma.mockAttempt.findFirst({
          where: { userId, testId: test.id, status: "in-progress" },
          select: { id: true },
        });
        // The row must be there — the key that collided is its own — but if a
        // close landed in the very same moment, say so rather than inventing
        // an attempt id.
        return { created: false, value: running ? { attemptId: running.id, resumed: true } : null };
      }
    };
    let outcome: { attemptId: string; resumed: boolean } | null;
    try {
      outcome = viaSimulation
        ? (await create()).value
        : (
            await meteredCreate(userId, req.user.email, "placementMock", req.body?.useCredits === true, create, async (id) => {
              await prisma.mockAttempt.deleteMany({ where: { id, userId } });
            })
          ).value;
    } catch (err) {
      if (err instanceof QuotaError) return res.status(402).json(err.denial);
      throw err;
    }
    if (!outcome) {
      return res.status(409).json({ error: "That sitting just ended. Start it again." });
    }
    res.status(outcome.resumed ? 200 : 201).json(outcome);
  } catch (error: any) {
    console.error("Mock test start error:", error?.message);
    res.status(500).json({ error: "Could not start the test" });
  }
});

/** Loads an attempt that belongs to the caller, synced to the clock. */
async function loadOwnAttempt(id: string, userId: string) {
  const attempt = await prisma.mockAttempt.findFirst({ where: { id, userId }, include: { test: { select: ATTEMPT_TEST_SELECT } } });
  if (!attempt) return null;
  return syncAttempt(attempt as any);
}

/**
 * GET /api/tests/attempts/:id
 * The live state: the current section's questions, the saved answers, and how
 * long is left. Never the answer key.
 */
router.get("/attempts/:id", requireAuth, async (req: any, res) => {
  try {
    const attempt = await loadOwnAttempt(req.params.id, req.user.userId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    const test = (attempt as any).test;
    const paper = attempt.paper as unknown as PaperSection[];

    if (attempt.status !== "in-progress") {
      return res.json({ status: attempt.status, finished: true, attemptId: attempt.id, testSlug: test.slug });
    }

    const index = Math.min(attempt.currentSection, paper.length - 1);
    const section = paper[index];
    const coding = section.kind === "coding";

    const [questions, answers, problems, codeRows] = await Promise.all([
      coding
        ? Promise.resolve([])
        : prisma.aptitudeQuestion.findMany({
            where: { id: { in: section.questionIds } },
            select: { id: true, slug: true, prompt: true, options: true, topic: true, difficulty: true },
          }),
      prisma.mockAnswer.findMany({ where: { attemptId: attempt.id }, select: { questionId: true, selected: true, marked: true, sectionIndex: true } }),
      coding
        ? prisma.problem.findMany({
            where: { id: { in: section.questionIds } },
            select: {
              id: true,
              slug: true,
              title: true,
              description: true,
              difficulty: true,
              tags: true,
              starterCode: true,
              timeLimitMs: true,
              memoryLimitMb: true,
              // Only the visible cases; the hidden ones are the grade.
              testCases: { where: { isHidden: false }, orderBy: { orderIndex: "asc" }, select: { input: true, expectedOutput: true } },
            },
          })
        : Promise.resolve([]),
      coding
        ? prisma.mockCodeAnswer.findMany({
            where: { attemptId: attempt.id },
            select: { problemId: true, language: true, code: true, verdict: true, passedCases: true, totalCases: true, submissions: true, runtimeMs: true, memoryKb: true },
          })
        : Promise.resolve([]),
    ]);
    const byId = new Map(questions.map((q) => [q.id, q]));
    const problemById = new Map(problems.map((p) => [p.id, p]));
    const codeById = new Map(codeRows.map((row) => [row.problemId, row]));
    const clock = attemptClock({
      status: attempt.status,
      expiresAt: attempt.expiresAt,
      sectionEndsAt: attempt.sectionEndsAt,
      sectionalTiming: test.sectionalTiming,
    });

    res.json({
      attemptId: attempt.id,
      status: attempt.status,
      finished: false,
      test: {
        slug: test.slug,
        name: test.name,
        company: test.company,
        negativeMark: test.negativeMark,
        sectionalTiming: test.sectionalTiming,
      },
      sections: paper.map((s, i) => ({
        key: s.key,
        name: s.name,
        kind: s.kind ?? "mcq",
        questionCount: s.questionIds.length,
        index: i,
        done: i < index,
      })),
      current: {
        index,
        key: section.key,
        name: section.name,
        kind: coding ? "coding" : "mcq",
        marksPerQuestion: section.marksPerQuestion ?? 1,
        isLast: index === paper.length - 1,
        questions: coding
          ? []
          : section.questionIds
              .map((id, position) => {
                const question = byId.get(id);
                if (!question) return null;
                return {
                  number: position + 1,
                  questionId: question.id,
                  prompt: question.prompt,
                  options: question.options,
                  topic: question.topic,
                  difficulty: question.difficulty,
                };
              })
              .filter(Boolean),
        // A coding section carries the problem statements and the candidate's
        // working copy. The hidden test cases never leave the server.
        problems: coding
          ? section.questionIds
              .map((id, position) => {
                const problem = problemById.get(id);
                if (!problem) return null;
                const saved = codeById.get(id);
                return {
                  number: position + 1,
                  problemId: problem.id,
                  slug: problem.slug,
                  title: problem.title,
                  description: problem.description,
                  difficulty: problem.difficulty,
                  tags: problem.tags,
                  starterCode: problem.starterCode,
                  timeLimitMs: problem.timeLimitMs,
                  memoryLimitMb: problem.memoryLimitMb,
                  samples: problem.testCases,
                  language: saved?.language ?? null,
                  code: saved?.code ?? null,
                  best: saved
                    ? {
                        verdict: saved.verdict,
                        passedCases: saved.passedCases,
                        totalCases: saved.totalCases,
                        submissions: saved.submissions,
                        runtimeMs: saved.runtimeMs,
                        memoryKb: saved.memoryKb,
                      }
                    : null,
                };
              })
              .filter(Boolean)
          : [],
      },
      answers: answers.map((row) => ({ questionId: row.questionId, selected: row.selected, marked: row.marked })),
      clock: { paperRemainingSec: clock.paperRemainingSec, sectionRemainingSec: clock.sectionRemainingSec, serverTime: Date.now() },
      // Warnings spent so far, and the one that ends the sitting.
      integrity: { breaches: ((attempt.signals ?? {}) as Signals).breaches ?? 0, limit: BREACH_LIMIT },
    });
  } catch (error: any) {
    console.error("Mock attempt state error:", error?.message);
    res.status(500).json({ error: "Could not load the attempt" });
  }
});

/**
 * PUT /api/tests/attempts/:id/answer
 * Body: { questionId, selected: number | null, marked?: boolean, timeSec?: number }.
 * Upserted, so the answer survives a refresh; the verdict is stored but never
 * returned while the sitting is live.
 */
router.put("/attempts/:id/answer", requireAuth, async (req: any, res) => {
  try {
    const attempt = await loadOwnAttempt(req.params.id, req.user.userId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status !== "in-progress") return res.status(409).json({ error: "This attempt is already closed" });

    const paper = attempt.paper as unknown as PaperSection[];
    const body = (req.body ?? {}) as Record<string, unknown>;
    const questionId = String(body["questionId"] ?? "");
    const sectionIndex = paper.findIndex((section) => section.questionIds.includes(questionId));
    if (sectionIndex < 0) return res.status(400).json({ error: "That question is not on this paper" });

    // Sectional timing means a section that has been left is closed for good.
    const test = (attempt as any).test;
    if (test.sectionalTiming && sectionIndex !== attempt.currentSection) {
      return res.status(409).json({ error: "That section is closed" });
    }

    // The key and the option count, remembered: one round trip per click
    // where there were two, since the attempt read above is the one that
    // cannot be skipped.
    const question = await cached(`mock:question:${questionId}`, QUESTION_TTL_MS, () =>
      prisma.aptitudeQuestion.findUnique({ where: { id: questionId }, select: { answer: true, options: true } }),
    );
    if (!question) return res.status(404).json({ error: "Question not found" });

    const raw = body["selected"];
    const selected = raw === null || raw === undefined ? null : Number(raw);
    if (selected !== null && (!Number.isInteger(selected) || selected < 0 || selected >= (question.options as string[]).length)) {
      return res.status(400).json({ error: "selected must index one of the options, or be null" });
    }
    const marked = typeof body["marked"] === "boolean" ? (body["marked"] as boolean) : undefined;
    const timeSecRaw = Number(body["timeSec"]);
    const timeSec = Number.isInteger(timeSecRaw) && timeSecRaw >= 0 ? Math.min(timeSecRaw, 7200) : undefined;

    const correct = selected !== null && selected === question.answer;
    // The response is { saved: true }; the row itself is never read.
    await prisma.mockAnswer.upsert({
      select: { id: true },
      where: { attemptId_questionId: { attemptId: attempt.id, questionId } },
      create: { attemptId: attempt.id, questionId, sectionIndex, selected, correct, marked: marked ?? false, timeSec: timeSec ?? 0 },
      update: { selected, correct, ...(marked === undefined ? {} : { marked }), ...(timeSec === undefined ? {} : { timeSec }) },
    });

    res.json({ saved: true });
  } catch (error: any) {
    console.error("Mock answer error:", error?.message);
    res.status(500).json({ error: "Could not save your answer" });
  }
});

/* ── coding sections ──────────────────────────────────────────────── */

/**
 * Resolves a coding problem inside a live sitting, or the reason it cannot be
 * touched. Every coding endpoint starts here so the rules are stated once.
 *
 * Deliberately says nothing about the problem itself: the autosave only has
 * to know the problem is on this paper and the section is open. Loading the
 * problem and its suite here — as this once did, hidden cases and all — made
 * every keystroke's save pay for a megabyte the judge was not going to run.
 */
type CodingContext =
  | { ok: false; status: number; message: string }
  | { ok: true; attempt: NonNullable<AttemptRow>; sectionIndex: number; marks: number };

async function codingContext(attemptId: string, userId: string, problemId: string): Promise<CodingContext> {
  const refuse = (status: number, message: string): CodingContext => ({ ok: false, status, message });

  const attempt = await loadOwnAttempt(attemptId, userId);
  if (!attempt) return refuse(404, "Attempt not found");
  if (attempt.status !== "in-progress") return refuse(409, "This attempt is already closed");

  const test = (attempt as any).test;
  const paper = attempt.paper as unknown as PaperSection[];
  const sectionIndex = paper.findIndex((s) => s.kind === "coding" && s.questionIds.includes(problemId));
  if (sectionIndex < 0) return refuse(400, "That problem is not on this paper");
  if (test.sectionalTiming && sectionIndex !== attempt.currentSection) return refuse(409, "That section is closed");

  return { ok: true, attempt, sectionIndex, marks: paper[sectionIndex].marksPerQuestion ?? 1 };
}

/*
 * judgeArena, codeProblem and judge live in lib/assessment-judge.ts, shared
 * with the skill tests. These routes had neither the code cap nor the
 * execution limiter until 2026-09-30; keeping one copy is how the two
 * engines stay bounded alike.
 */

/**
 * PUT /api/tests/attempts/:id/code
 * Body: { problemId, language, code, timeSec? }. Autosave for the editor.
 * Deliberately writes to the attempt, never to CodeDraft: a sitting must not
 * overwrite the draft the candidate has in ordinary practice.
 */
router.put("/attempts/:id/code", requireAuth, async (req: any, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const problemId = String(body["problemId"] ?? "");
    const context = await codingContext(req.params.id, req.user.userId, problemId);
    if (!context.ok) return res.status(context.status).json({ error: context.message });

    const language = String(body["language"] ?? "python");
    if (!isJudgeLanguage(language)) return res.status(400).json({ error: "Unsupported language" });
    const code = typeof body["code"] === "string" ? (body["code"] as string).slice(0, 200_000) : "";
    const timeSecRaw = Number(body["timeSec"]);
    const timeSec = Number.isInteger(timeSecRaw) && timeSecRaw >= 0 ? Math.min(timeSecRaw, 14400) : undefined;

    // Autosave during a sitting: up to 200 KB of code goes up, and without a
    // select the same 200 KB comes straight back for a { saved: true }.
    const save = () =>
      prisma.mockCodeAnswer.upsert({
        select: { id: true },
        where: { attemptId_problemId: { attemptId: context.attempt.id, problemId } },
        create: { attemptId: context.attempt.id, problemId, sectionIndex: context.sectionIndex, language, code, timeSec: timeSec ?? 0 },
        update: { language, code, ...(timeSec === undefined ? {} : { timeSec }) },
      });
    // Upsert is a select then a write on MySQL: two first saves racing both
    // create and the loser hits the unique key. The row exists by then, so a
    // second upsert updates it (the CodeDraft autosave had the same race).
    await save().catch((err: unknown) => {
      if (!isDuplicateKey(err)) throw err;
      return save();
    });
    res.json({ saved: true });
  } catch (error: any) {
    // One string: telemetry files the first argument, and with the cause as a
    // second one the 500s of 2026-11-05/07 reached the panel without it.
    console.error(`Mock code save error: ${error?.code ? `${error.code} ` : ""}${error?.message ?? error}`);
    res.status(500).json({ error: "Could not save your code" });
  }
});

/**
 * POST /api/tests/attempts/:id/run
 * Body: { problemId, language, code }. Runs the visible cases only, exactly
 * as an assessment platform's Run button does. Nothing is graded here.
 */
router.post("/attempts/:id/run", requireAuth, executionLimiter, async (req: any, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refused = codeProblem(body["code"] ?? "");
    if (refused) return res.status(400).json({ error: refused });
    const problemId = String(body["problemId"] ?? "");
    const [context, arena] = await Promise.all([codingContext(req.params.id, req.user.userId, problemId), judgeArena(problemId)]);
    if (!context.ok) return res.status(context.status).json({ error: context.message });
    if (!arena) return res.status(404).json({ error: "Problem not found" });

    const language = String(body["language"] ?? "python");
    if (!isJudgeLanguage(language)) return res.status(400).json({ error: "Unsupported language" });
    const code = String(body["code"] ?? "");
    const visible = arena.cases.filter((c) => !c.isHidden);
    if (!visible.length) return res.json({ results: [], verdict: "ACCEPTED", passed: 0, total: 0 });

    const result = await judge(arena.problem, code, language, visible);
    res.json({
      verdict: result.verdict,
      passed: result.passed,
      total: visible.length,
      error: result.error,
      runtimeMs: result.batch.runtimeMs,
      results: result.batch.perCase.map((row, i) => ({
        input: visible[i].input,
        expected: visible[i].expectedOutput,
        actual: row.actualOutput ?? "",
        passed: row.passed,
        verdict: row.verdict,
      })),
    });
  } catch (error: any) {
    if (isEngineDown(error)) return res.status(503).json({ error: ENGINE_DOWN_MESSAGE });
    console.error("Mock run error:", error?.message);
    res.status(500).json({ error: "Could not run your code" });
  }
});

/**
 * POST /api/tests/attempts/:id/submit-code
 * Body: { problemId, language, code }. Runs every case and records the result.
 * The candidate is told how many cases passed, which is what these platforms
 * report, but never which hidden case failed or what it contained.
 */
router.post("/attempts/:id/submit-code", requireAuth, executionLimiter, async (req: any, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refused = codeProblem(body["code"] ?? "");
    if (refused) return res.status(400).json({ error: refused });
    const problemId = String(body["problemId"] ?? "");
    const [context, arena] = await Promise.all([codingContext(req.params.id, req.user.userId, problemId), judgeArena(problemId)]);
    if (!context.ok) return res.status(context.status).json({ error: context.message });
    if (!arena) return res.status(404).json({ error: "Problem not found" });

    const language = String(body["language"] ?? "python");
    if (!isJudgeLanguage(language)) return res.status(400).json({ error: "Unsupported language" });
    const code = String(body["code"] ?? "");
    const cases = arena.cases;
    if (!cases.length) return res.status(503).json({ error: "This problem has no test cases" });

    const result = await judge(arena.problem, code, language, cases);

    // The best run stands, so a candidate who experiments after solving it
    // cannot lose marks they have already earned.
    //
    // That comparison used to be made in JavaScript against a row read a
    // round trip earlier, which is both an extra read and a lost update: two
    // submissions in flight (a double-clicked Submit, two tabs) both saw the
    // old score, both concluded they were better, and whichever landed second
    // overwrote the better one — precisely the guarantee above. It is now a
    // predicate in the WHERE, so the database evaluates it against the
    // committed row under its own lock, and the read is gone.
    //
    // Both statements go in one batched request: the upsert always records
    // the attempt, then the guarded update promotes the score only if this
    // run is at least as good. On a first submission the create already
    // carries the score, so the guard matches its own values and is a no-op.
    const key = { attemptId_problemId: { attemptId: context.attempt.id, problemId } };
    await prisma.$transaction([
      prisma.mockCodeAnswer.upsert({
        select: { id: true },
        where: key,
        create: {
          attemptId: context.attempt.id,
          problemId,
          sectionIndex: context.sectionIndex,
          language,
          code,
          verdict: result.verdict,
          passedCases: result.passed,
          totalCases: cases.length,
          runtimeMs: result.batch.runtimeMs,
          memoryKb: result.batch.memoryKb,
          submissions: 1,
        },
        update: {
          language,
          code,
          submissions: { increment: 1 },
        },
      }),
      prisma.mockCodeAnswer.updateMany({
        where: { attemptId: context.attempt.id, problemId, passedCases: { lte: result.passed } },
        data: {
          verdict: result.verdict,
          passedCases: result.passed,
          totalCases: cases.length,
          runtimeMs: result.batch.runtimeMs,
          memoryKb: result.batch.memoryKb,
        },
      }),
    ]);

    res.json({
      verdict: result.verdict,
      passed: result.passed,
      total: cases.length,
      marks: codingMarks(result.passed, cases.length, context.marks),
      maxMarks: context.marks,
      error: result.error,
      runtimeMs: result.batch.runtimeMs,
      memoryKb: result.batch.memoryKb,
    });
  } catch (error: any) {
    if (isEngineDown(error)) return res.status(503).json({ error: ENGINE_DOWN_MESSAGE });
    console.error("Mock code submit error:", error?.message);
    res.status(500).json({ error: "Could not submit your code" });
  }
});

/**
 * POST /api/tests/attempts/:id/section
 * Body: { index }. Leaves the current section for another. On a sectionally
 * timed paper only the next one is reachable and the move is final.
 */
router.post("/attempts/:id/section", requireAuth, async (req: any, res) => {
  try {
    const attempt = await loadOwnAttempt(req.params.id, req.user.userId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status !== "in-progress") return res.status(409).json({ error: "This attempt is already closed" });

    const test = (attempt as any).test;
    const paper = attempt.paper as unknown as PaperSection[];
    const target = Number((req.body ?? {})["index"]);
    if (!Number.isInteger(target) || target < 0 || target >= paper.length) {
      return res.status(400).json({ error: "No such section" });
    }

    if (test.sectionalTiming) {
      if (target !== attempt.currentSection + 1) return res.status(409).json({ error: "Sections must be taken in order" });
    }

    const now = new Date();
    const endsAt = test.sectionalTiming
      ? new Date(Math.min(now.getTime() + paper[target].durationSec * 1000, attempt.expiresAt.getTime()))
      : null;
    await prisma.mockAttempt.update({
      where: { id: attempt.id },
      data: { currentSection: target, sectionEndsAt: endsAt },
    });
    res.json({ index: target });
  } catch (error: any) {
    console.error("Mock section move error:", error?.message);
    res.status(500).json({ error: "Could not move to that section" });
  }
});

/**
 * POST /api/tests/attempts/:id/signal — Body: { kind }.
 * A blocked paste, counted for the record. Counters only, capped; a
 * read-modify-write is fine — two landing together lose one count.
 */
router.post("/attempts/:id/signal", requireAuth, async (req: any, res) => {
  try {
    const kind = (req.body ?? {})["kind"];
    if (!isSignalKind(kind)) return res.status(400).json({ error: "Unknown signal" });
    const attempt = await prisma.mockAttempt.findFirst({
      where: { id: String(req.params.id), userId: req.user.userId, status: "in-progress" },
      select: { id: true, signals: true },
    });
    if (!attempt) return res.status(204).end();
    const signals = { ...((attempt.signals ?? {}) as Signals) };
    signals[kind] = Math.min(SIGNAL_CAP, (signals[kind] ?? 0) + 1);
    await prisma.mockAttempt.update({ where: { id: attempt.id }, data: { signals }, select: { id: true } });
    res.status(204).end();
  } catch (error: any) {
    console.error("Mock signal error:", error?.message);
    res.status(500).json({ error: "Could not record that" });
  }
});

/**
 * POST /api/tests/attempts/:id/breach — Body: { causes: BreachCause[] }.
 * One departure from the screen, or one webcam finding (the runner gathers
 * a departure's signals into one report). Counted; the BREACH_LIMIT-th ends
 * the sitting as "terminated". Answers { breaches, limit, ended }; a
 * sitting already closed answers ended, so the runner leaves for the result.
 *
 * The skill tests' handler, over this table: departures are seconds apart
 * (each needs the candidate to come back first), so the read-modify-write
 * never races in practice.
 */
router.post("/attempts/:id/breach", requireAuth, async (req: any, res) => {
  try {
    const causes = breachCausesOf((req.body ?? {})["causes"]);
    if (causes.length === 0) return res.status(400).json({ error: "Unknown breach" });
    const attempt = await loadOwnAttempt(String(req.params.id), req.user.userId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status !== "in-progress") {
      return res.json({ breaches: ((attempt.signals ?? {}) as Signals).breaches ?? 0, limit: BREACH_LIMIT, ended: true });
    }
    const { signals, breaches, ended } = recordBreach((attempt.signals ?? {}) as Signals, causes);
    await prisma.mockAttempt.update({ where: { id: attempt.id }, data: { signals }, select: { id: true } });
    if (ended) await finishAttempt(attempt.id, "terminated");
    res.json({ breaches, limit: BREACH_LIMIT, ended });
  } catch (error: any) {
    console.error("Mock breach error:", error?.message);
    res.status(500).json({ error: "Could not record that" });
  }
});

/**
 * POST /api/tests/attempts/:id/submit
 * Ends the sitting and grades it.
 */
router.post("/attempts/:id/submit", requireAuth, async (req: any, res) => {
  try {
    // Only id and status are used: the row also holds the paper, the section
    // scores and the signals (Json), which finishAttempt reads for itself.
    const attempt = await prisma.mockAttempt.findFirst({ where: { id: req.params.id, userId: req.user.userId }, select: { id: true, status: true } });
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    // Already-closed sittings come back untouched, so a resubmit is harmless.
    const finished = await finishAttempt(attempt.id, "submitted");
    res.json({ attemptId: attempt.id, status: finished?.status ?? attempt.status });
  } catch (error: any) {
    console.error("Mock submit error:", error?.message);
    res.status(500).json({ error: "Could not submit the test" });
  }
});

/**
 * GET /api/tests/attempts/:id/result
 * The scorecard and the full review. This is the only place a key is served,
 * and only for a closed sitting.
 */
router.get("/attempts/:id/result", requireAuth, async (req: any, res) => {
  try {
    const attempt = await loadOwnAttempt(req.params.id, req.user.userId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status === "in-progress") return res.status(409).json({ error: "This attempt is still running" });

    const test = (attempt as any).test;
    const paper = attempt.paper as unknown as PaperSection[];
    const mcqIds = paper.filter((s) => s.kind !== "coding").flatMap((s) => s.questionIds);
    const problemIds = paper.filter((s) => s.kind === "coding").flatMap((s) => s.questionIds);
    const [questions, answers, problems, codeRows] = await Promise.all([
      prisma.aptitudeQuestion.findMany({
        where: { id: { in: mcqIds } },
        select: { id: true, slug: true, title: true, prompt: true, options: true, answer: true, solution: true, approach: true, topic: true, difficulty: true },
      }),
      prisma.mockAnswer.findMany({ where: { attemptId: attempt.id } }),
      problemIds.length
        ? prisma.problem.findMany({
            where: { id: { in: problemIds } },
            select: { id: true, slug: true, title: true, difficulty: true, tags: true, editorial: true, _count: { select: { testCases: true } } },
          })
        : Promise.resolve([]),
      problemIds.length ? prisma.mockCodeAnswer.findMany({ where: { attemptId: attempt.id } }) : Promise.resolve([]),
    ]);
    const byId = new Map(questions.map((q) => [q.id, q]));
    const answerById = new Map(answers.map((row) => [row.questionId, row]));
    const problemById = new Map(problems.map((p) => [p.id, p]));
    const codeById = new Map(codeRows.map((row) => [row.problemId, row]));

    // Where the marks actually went, so the candidate knows what to drill.
    const perTopic = new Map<string, { total: number; correct: number }>();
    for (const id of mcqIds) {
      const question = byId.get(id);
      if (!question) continue;
      const row = perTopic.get(question.topic) ?? { total: 0, correct: 0 };
      row.total += 1;
      if (answerById.get(id)?.correct) row.correct += 1;
      perTopic.set(question.topic, row);
    }

    // The company simulation this sitting is the first round of, if any — the result page's way back to it.
    const simulation = await runOfAttempt(req.user.userId, { startedAt: attempt.startedAt, testSlug: test.slug });
    res.json({
      simulation,
      // The company's simulation whatever this sitting was, for "rehearse the whole process" when it was not part of a run.
      companySimulation: companySimulationOf(test.company),
      attempt: {
        id: attempt.id,
        status: attempt.status,
        startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt,
        score: attempt.score,
        maxScore: attempt.maxScore,
        percent: attempt.maxScore ? Math.round(((attempt.score ?? 0) / attempt.maxScore) * 100) : null,
        correctCount: attempt.correctCount,
        wrongCount: attempt.wrongCount,
        skippedCount: attempt.skippedCount,
        sectionScores: attempt.sectionScores,
        // How many warnings it took — what a "terminated" result explains.
        breaches: ((attempt.signals ?? {}) as Signals).breaches ?? 0,
      },
      test: { slug: test.slug, name: test.name, company: test.company, negativeMark: test.negativeMark, totalQuestions: test.totalQuestions },
      topics: [...perTopic.entries()]
        .map(([id, row]) => ({ id, label: aptitudeTopic(id)?.label ?? id, ...row, percent: Math.round((row.correct / row.total) * 100) }))
        .sort((a, b) => a.percent - b.percent),
      sections: paper.map((section, index) => ({
        index,
        key: section.key,
        name: section.name,
        kind: section.kind ?? "mcq",
        questions:
          section.kind === "coding"
            ? []
            : section.questionIds
                .map((id, position) => {
                  const question = byId.get(id);
                  if (!question) return null;
                  const row = answerById.get(id);
                  return {
                    number: position + 1,
                    slug: question.slug,
                    title: question.title,
                    prompt: question.prompt,
                    options: question.options,
                    answer: question.answer,
                    solution: question.solution,
                    approach: question.approach,
                    topic: question.topic,
                    topicLabel: aptitudeTopic(question.topic)?.label ?? question.topic,
                    difficulty: question.difficulty,
                    selected: row?.selected ?? null,
                    correct: Boolean(row?.correct),
                    timeSec: row?.timeSec ?? 0,
                  };
                })
                .filter(Boolean),
        // A coding section reviews as what was written and how far it got.
        problems:
          section.kind === "coding"
            ? section.questionIds
                .map((id, position) => {
                  const problem = problemById.get(id);
                  if (!problem) return null;
                  const row = codeById.get(id);
                  const total = row?.totalCases || problem._count.testCases;
                  return {
                    number: position + 1,
                    slug: problem.slug,
                    title: problem.title,
                    difficulty: problem.difficulty,
                    tags: problem.tags,
                    hasEditorial: Boolean(problem.editorial),
                    language: row?.language ?? null,
                    code: row?.code ?? null,
                    verdict: row?.verdict ?? null,
                    passedCases: row?.passedCases ?? 0,
                    totalCases: total,
                    submissions: row?.submissions ?? 0,
                    runtimeMs: row?.runtimeMs ?? null,
                    marks: codingMarks(row?.passedCases ?? 0, total, section.marksPerQuestion ?? 1),
                    maxMarks: section.marksPerQuestion ?? 1,
                    timeSec: row?.timeSec ?? 0,
                  };
                })
                .filter(Boolean)
            : [],
      })),
    });
  } catch (error: any) {
    console.error("Mock result error:", error?.message);
    res.status(500).json({ error: "Could not load the result" });
  }
});

/**
 * GET /api/tests/me/history
 * Every sitting the candidate has taken.
 */
router.get("/me/history", requireAuth, async (req: any, res) => {
  try {
    const rows = await prisma.mockAttempt.findMany({
      where: { userId: req.user.userId },
      orderBy: { startedAt: "desc" },
      take: 40,
      include: { test: { select: { slug: true, name: true, company: true } } },
    });
    res.json({
      attempts: rows.map((row) => ({
        id: row.id,
        status: row.status,
        testSlug: row.test.slug,
        testName: row.test.name,
        company: row.test.company,
        score: row.score,
        maxScore: row.maxScore,
        percent: row.maxScore ? Math.round(((row.score ?? 0) / row.maxScore) * 100) : null,
        startedAt: row.startedAt,
        submittedAt: row.submittedAt,
      })),
    });
  } catch (error: any) {
    console.error("Mock history error:", error?.message);
    res.status(500).json({ error: "Could not load your test history" });
  }
});

export default router;

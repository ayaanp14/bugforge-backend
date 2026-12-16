import { prisma } from "../lib/prisma.js";
import { cached, invalidate } from "../lib/cache.js";
import { SQL_PROBLEMS } from "../lib/sql-problems/index.js";
import { skillTopic } from "../lib/skill-catalog.js";
import {
  SKILLS,
  skillsForAptitudeCategory,
  skillsForBugHunt,
  skillsForProblemTags,
  skillsForSkillTest,
  skillsForSqlTopics,
} from "../lib/skill-graph.js";
import { SOURCE_RULES, outcomeOf, toDifficulty, type AssessmentRecord, type Attempt, type ItemHistory, type SkillCatalogue } from "../lib/skill-score.js";
import { buildSkillProfile, type ProblemCandidate, type SkillProfile } from "../lib/skill-profile.js";
import { ANSWER_PASS_SCORE, INTERVIEW_SKILLS, answerPercent, interviewLevel, interviewSkillOf, type InterviewSkill } from "../lib/interview-skills.js";
import { prettyLabel } from "../lib/interview-labels.js";
import { SAT_ROUND } from "./entitlements.js";
import { assessmentLevel, problemBySlug, type DesignReview } from "../lib/design-practice.js";
// The usual inert cycle: dashboard imports invalidateSkillProfile from here.
import { getCatalogue } from "./dashboard.js";
import { bugPath } from "./bug-hunts.js";

/**
 * The skill profile's facts: one account's evidence from the tables that
 * already hold it, shaped into the records lib/skill-profile.ts scores.
 *
 *   coding problems   Submission (+ ProblemEngagement: opened / hints / editorial)
 *   bug hunts         BugSubmission
 *   SQL problems      SqlSubmission
 *   aptitude          AptitudeAttempt
 *   CS fundamentals   SkillAttempt (closed sittings, with their topic marks)
 *
 * Nothing is written here. Seven reads, all on (userId, …) indexes and
 * none selecting code or queries, then the scoring in memory — a few
 * milliseconds for an account with thousands of submissions. Held for a
 * minute per account and dropped by invalidateDashboard, which every judge
 * already calls after a verdict; the aptitude route drops the dashboard
 * only once per account per process, so an aptitude answer can take up to
 * the minute to show.
 *
 * The catalogue side (which skills each problem, hunt and question
 * evidences, and how much there is of each) is the same for everyone and is
 * built once per two minutes.
 */

/** The newest rows read per source — far beyond any real account, a ceiling on a pathological one. */
const MAX_ROWS = 20_000;

// ── The catalogue side ────────────────────────────────────────────

export interface Catalogues {
  catalogue: Map<string, SkillCatalogue>;
  problems: ProblemCandidate[];
  problemById: Map<string, ProblemCandidate>;
  bugById: Map<string, { title: string; href: string; difficulty: ReturnType<typeof toDifficulty>; skills: string[] }>;
  aptitudeById: Map<string, { title: string; href: string; difficulty: ReturnType<typeof toDifficulty>; skills: string[]; parSecs: number }>;
  sqlBySlug: Map<string, { title: string; href: string; difficulty: ReturnType<typeof toDifficulty>; skills: string[] }>;
  testById: Map<string, { skills: string[]; level: AssessmentRecord["level"]; title: string; href: string; skill: string }>;
}

export function skillCatalogues(): Promise<Catalogues> {
  return cached("skill:catalogues:v1", 120_000, async () => {
    const [problems, bugs, questions, tests] = await Promise.all([
      getCatalogue(),
      prisma.bugChallenge.findMany({ where: { isPublished: true }, select: { id: true, slug: true, title: true, difficulty: true, category: true, tags: true } }),
      prisma.aptitudeQuestion.findMany({ select: { id: true, slug: true, title: true, category: true, difficulty: true, timeTargetSec: true } }),
      prisma.skillTest.findMany({ select: { id: true, slug: true, title: true, skill: true, level: true, published: true } }),
    ]);

    const catalogue = new Map<string, SkillCatalogue>();
    const count = (keys: readonly string[], source: SkillCatalogue["source"], points: number) => {
      for (const key of keys) {
        const c = catalogue.get(key) ?? { source, count: 0, points: 0 };
        c.count++;
        c.points += points;
        catalogue.set(key, c);
      }
    };

    const candidates: ProblemCandidate[] = [];
    for (const p of problems) {
      const tags = Array.isArray(p.tags) ? (p.tags as string[]) : [];
      const difficulty = toDifficulty(p.difficulty);
      const skills = skillsForProblemTags(tags);
      count(skills, "problem", SOURCE_RULES.problem.weight[difficulty]);
      candidates.push({ id: p.id, slug: p.slug, title: p.title, difficulty, number: p.number ?? null, skills });
    }

    const bugById: Catalogues["bugById"] = new Map();
    for (const b of bugs) {
      const difficulty = toDifficulty(b.difficulty);
      const skills = skillsForBugHunt(b.category, Array.isArray(b.tags) ? (b.tags as string[]) : []);
      count(skills, "bug", SOURCE_RULES.bug.weight[difficulty]);
      bugById.set(b.id, { title: b.title, href: bugPath(b), difficulty, skills });
    }

    const sqlBySlug: Catalogues["sqlBySlug"] = new Map();
    for (const q of SQL_PROBLEMS) {
      const difficulty = toDifficulty(q.difficulty);
      const skills = skillsForSqlTopics(q.topics);
      count(skills, "sql", SOURCE_RULES.sql.weight[difficulty]);
      sqlBySlug.set(q.slug, { title: q.title, href: `/sql/${q.slug}`, difficulty, skills });
    }

    const aptitudeById: Catalogues["aptitudeById"] = new Map();
    for (const q of questions) {
      const difficulty = toDifficulty(q.difficulty);
      const skills = skillsForAptitudeCategory(q.category);
      count(skills, "aptitude", SOURCE_RULES.aptitude.weight[difficulty]);
      aptitudeById.set(q.id, { title: q.title, href: `/aptitude/q/${q.slug}`, difficulty, skills, parSecs: q.timeTargetSec });
    }

    const testById: Catalogues["testById"] = new Map();
    for (const t of tests) {
      const skills = skillsForSkillTest(t.skill);
      const level = t.level === "advanced" ? "advanced" : t.level === "intermediate" ? "intermediate" : "basic";
      // Unpublished tests still describe a sitting someone made; only a
      // published one makes the skill measurable.
      if (t.published) count(skills, "assessment", 0);
      testById.set(t.id, { skills, level, title: t.title, href: `/skill-tests/${t.slug}`, skill: t.skill });
    }

    // Every account can sit a mock interview, so the interview skills are always measurable.
    count(INTERVIEW_SKILLS, "assessment", 0);
    // Every account can take a virtual contest and the CP track's checkpoints (lib/skill-graph CP_SKILL_NODES).
    count(["cp:contests", "cp:techniques"], "assessment", 0);

    return { catalogue, problems: candidates, problemById: new Map(candidates.map((c) => [c.id, c])), bugById, aptitudeById, sqlBySlug, testById };
  });
}

// ── One account's evidence ────────────────────────────────────────

const ratio = (passed: number, total: number) => (total > 0 ? passed / total : null);

/** Rows arrive newest first (so the cap keeps the recent ones); group them per item, oldest first. */
function group<R, K>(rows: readonly R[], keyOf: (r: R) => K): Map<K, R[]> {
  const out = new Map<K, R[]>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const k = keyOf(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

async function loadEvidence(userId: string, cat: Catalogues): Promise<{ items: ItemHistory[]; assessments: AssessmentRecord[]; analyses: Array<{ problemId: string; category: string; at: number }> }> {
  const newest = { take: MAX_ROWS } as const;
  const [submissions, engagements, bugSubs, sqlSubs, aptitude, sittings, reviews, interviews, bugEngagements, designs, contests, cpCheckpoints, sqlEngagements] = await Promise.all([
    prisma.submission.findMany({
      where: { userId },
      orderBy: { submittedAt: "desc" },
      ...newest,
      select: { problemId: true, verdict: true, submittedAt: true, roomId: true, passedCases: true, totalCases: true },
    }),
    prisma.problemEngagement.findMany({
      where: { userId },
      select: { problemId: true, openedAt: true, hintsAt: true, editorialAt: true, tutorHintAt: true, tutorSolutionAt: true },
    }),
    prisma.bugSubmission.findMany({
      where: { userId },
      orderBy: { submittedAt: "desc" },
      ...newest,
      select: { challengeId: true, verdict: true, submittedAt: true, passedTests: true, totalTests: true, timeTakenSecs: true },
    }),
    prisma.sqlSubmission.findMany({
      where: { userId },
      orderBy: { submittedAt: "desc" },
      ...newest,
      select: { slug: true, verdict: true, submittedAt: true, passedCases: true, totalCases: true },
    }),
    prisma.aptitudeAttempt.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      ...newest,
      select: { questionId: true, selected: true, correct: true, timeSec: true, usedHints: true, createdAt: true },
    }),
    prisma.skillAttempt.findMany({
      where: { userId, status: { in: ["submitted", "expired", "terminated"] }, percent: { not: null } },
      orderBy: { startedAt: "desc" },
      take: 200,
      select: { testId: true, status: true, submittedAt: true, expiresAt: true, percent: true, topicScores: true },
    }),
    // What the "Why it failed" reviews found this month (services/submission-analysis.ts).
    prisma.submissionAnalysis.findMany({
      where: { userId, category: { not: null }, createdAt: { gte: new Date(Date.now() - 31 * 86_400_000) } },
      select: { problemId: true, category: true, createdAt: true },
      take: 2_000,
    }),
    // Sat mock interviews and their scored questions (lib/interview-skills).
    prisma.mockInterviewSession.findMany({
      where: { userId, AND: [SAT_ROUND], questions: { some: { evaluationScore: { not: null } } } },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        createdAt: true,
        endedAt: true,
        completedAt: true,
        savedInterview: { select: { roundId: true, difficulty: true } },
        questions: { where: { evaluationScore: { not: null } }, select: { topic: true, focusArea: true, expectedSkills: true, evaluationScore: true } },
      },
    }),
    // The hunts' server clock and tutor help (Phase 6, services/bug-coach.ts).
    prisma.bugEngagement.findMany({
      where: { userId },
      select: { challengeId: true, openedAt: true, incidentAt: true, tutorHintAt: true, tutorSolutionAt: true },
    }),
    // Reviewed designs on the system design canvas (int:design).
    prisma.designAttempt.findMany({
      where: { userId, status: "done", score: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, slug: true, score: true, review: true, createdAt: true, reviewedAt: true },
    }),
    // Finished virtual contests (cp:contests) and the CP track's checkpoint quizzes (cp:techniques).
    prisma.virtualContest.findMany({
      where: { userId, endedAt: { not: null } },
      orderBy: { startedAt: "desc" },
      take: 100,
      select: { id: true, level: true, problemIds: true, result: true, endedAt: true },
    }),
    prisma.studyLessonProgress.findMany({
      where: { userId, lessonKey: { startsWith: "competitive-programming:", endsWith: "-checkpoint" }, quizCorrect: { not: null }, quizTotal: { gt: 0 } },
      take: 100,
      select: { lessonKey: true, quizCorrect: true, quizTotal: true, quizAt: true, updatedAt: true },
    }),
    // The SQL tutor's help (services/sql-tutor.ts): only the rows where it gave some.
    prisma.sqlEngagement.findMany({
      where: { userId, OR: [{ tutorHintAt: { not: null } }, { tutorSolutionAt: { not: null } }] },
      select: { slug: true, tutorHintAt: true, tutorSolutionAt: true },
    }),
  ]);

  const items: ItemHistory[] = [];
  const engagementOf = new Map(engagements.map((e) => [e.problemId, e]));
  const earliest = (a: Date | null | undefined, b: Date | null | undefined): number | null =>
    a && b ? Math.min(a.getTime(), b.getTime()) : (a ?? b)?.getTime() ?? null;

  for (const [problemId, rows] of group(submissions, (r) => r.problemId)) {
    const p = cat.problemById.get(problemId);
    if (!p || !p.skills.length) continue;
    const e = engagementOf.get(problemId);
    items.push({
      source: "problem",
      id: problemId,
      title: p.title,
      href: `/problems/${p.slug}`,
      difficulty: p.difficulty,
      skills: p.skills,
      attempts: rows.map(
        (r): Attempt => ({ at: r.submittedAt.getTime(), outcome: outcomeOf(r.verdict), passRatio: ratio(r.passedCases, r.totalCases), paired: r.roomId != null }),
      ),
      openedAt: e?.openedAt.getTime() ?? null,
      // The tutor counts as the help it gave (lib/tutor.ts RUNGS help): its
      // hint rungs as the hints, its pseudocode-and-up rungs as the editorial,
      // whichever came first — the scorer's before-the-solve rule does the rest.
      hintsAt: earliest(e?.hintsAt, e?.tutorHintAt),
      solutionAt: earliest(e?.editorialAt, e?.tutorSolutionAt),
    });
  }

  const bugEngagementOf = new Map(bugEngagements.map((e) => [e.challengeId, e]));
  for (const [challengeId, rows] of group(bugSubs, (r) => r.challengeId)) {
    const b = cat.bugById.get(challengeId);
    if (!b || !b.skills.length) continue;
    const e = bugEngagementOf.get(challengeId);
    // With an engagement row the server's clock times the fix (an incident
    // started by hand, else the first open) and the browser's stopwatch is
    // ignored — it was the only measure before Phase 6, and it can be typed.
    const start = e ? (e.incidentAt ?? e.openedAt) : null;
    items.push({
      source: "bug",
      id: challengeId,
      title: b.title,
      href: b.href,
      difficulty: b.difficulty,
      skills: b.skills,
      attempts: rows.map((r): Attempt => ({ at: r.submittedAt.getTime(), outcome: outcomeOf(r.verdict), passRatio: ratio(r.passedTests, r.totalTests), secs: e ? null : r.timeTakenSecs })),
      openedAt: start?.getTime() ?? null,
      // The debugging tutor counts as the help it gave, like the problem tutor.
      hintsAt: e?.tutorHintAt?.getTime() ?? null,
      solutionAt: e?.tutorSolutionAt?.getTime() ?? null,
    });
  }

  const sqlEngagementOf = new Map(sqlEngagements.map((e) => [e.slug, e]));
  for (const [slug, rows] of group(sqlSubs, (r) => r.slug)) {
    const q = cat.sqlBySlug.get(slug);
    if (!q || !q.skills.length) continue;
    const e = sqlEngagementOf.get(slug);
    items.push({
      source: "sql",
      id: slug,
      title: q.title,
      href: q.href,
      difficulty: q.difficulty,
      skills: q.skills,
      attempts: rows.map((r): Attempt => ({ at: r.submittedAt.getTime(), outcome: outcomeOf(r.verdict), passRatio: ratio(r.passedCases, r.totalCases) })),
      // The SQL tutor counts as the help it gave, like the problem tutor. The
      // Editorial tab is not tracked on SQL problems, so this is the only help
      // a SQL solve is known to have had.
      hintsAt: e?.tutorHintAt?.getTime() ?? null,
      solutionAt: e?.tutorSolutionAt?.getTime() ?? null,
    });
  }

  for (const [questionId, rows] of group(aptitude, (r) => r.questionId)) {
    const q = cat.aptitudeById.get(questionId);
    if (!q || !q.skills.length) continue;
    items.push({
      source: "aptitude",
      id: questionId,
      title: q.title,
      href: q.href,
      difficulty: q.difficulty,
      skills: q.skills,
      parSecs: q.parSecs,
      // Every answer is returned with the key and the worked solution, so
      // any answer after the first has seen them: a later "correct" is
      // recall of the solution, and is credited as such.
      attempts: rows.map(
        (r, i): Attempt => ({
          at: r.createdAt.getTime(),
          outcome: r.correct ? "accepted" : r.selected === null ? "other" : "wrong",
          secs: r.timeSec,
          hinted: r.usedHints > 0,
          revealed: i > 0 || r.selected === null,
        }),
      ),
    });
  }

  const assessments: AssessmentRecord[] = [];
  for (const s of sittings) {
    const test = cat.testById.get(s.testId);
    if (!test || !test.skills.length || s.percent == null) continue;
    const topics = Array.isArray(s.topicScores) ? (s.topicScores as Array<{ topic: string; total: number; correct: number }>) : [];
    assessments.push({
      id: s.testId,
      title: test.title,
      href: test.href,
      skills: test.skills,
      at: (s.submittedAt ?? s.expiresAt).getTime(),
      percent: s.percent,
      level: test.level,
      terminated: s.status === "terminated",
      topics: topics.map((t) => ({ label: skillTopic(test.skill, t.topic)?.label ?? t.topic, total: t.total, correct: t.correct })),
    });
  }

  // A sat round is a sitting of each interview skill its questions were filed
  // under: that skill's mean question score (0–10, as a percentage), at the
  // round's difficulty.
  for (const s of interviews) {
    const bySkill = new Map<InterviewSkill, Array<{ label: string; score: number }>>();
    for (const q of s.questions) {
      const skill = interviewSkillOf({
        roundId: s.savedInterview.roundId,
        topic: q.topic,
        focusArea: q.focusArea,
        expectedSkills: Array.isArray(q.expectedSkills) ? (q.expectedSkills as unknown[]).filter((x): x is string => typeof x === "string") : [],
      });
      if (!skill) continue;
      bySkill.set(skill, [...(bySkill.get(skill) ?? []), { label: prettyLabel(q.topic ?? q.focusArea ?? s.savedInterview.roundId), score: q.evaluationScore! }]);
    }
    for (const [skill, answers] of bySkill) {
      assessments.push({
        id: `${s.id}:${skill}`,
        title: `Mock interview: ${prettyLabel(s.savedInterview.roundId)}`,
        href: `/mock-interview/report/${s.id}`,
        skills: [skill],
        at: (s.endedAt ?? s.completedAt ?? s.createdAt).getTime(),
        percent: answers.reduce((a, x) => a + answerPercent(x.score), 0) / answers.length,
        level: interviewLevel(s.savedInterview.difficulty),
        terminated: false,
        topics: answers.map((a) => ({ label: a.label, total: 1, correct: a.score >= ANSWER_PASS_SCORE ? 1 : 0 })),
      });
    }
  }

  // A reviewed design on the system design canvas (services/design-practice)
  // is a sitting of int:design: its rubric score at the problem's level, each
  // rubric area a topic (half its points or more counts as shown).
  for (const d of designs) {
    const problem = problemBySlug(d.slug);
    const review = d.review as DesignReview | null;
    if (!problem || d.score === null || !review) continue;
    assessments.push({
      id: `design:${d.id}`,
      title: `Design practice: ${problem.title}`,
      href: `/design-practice/${problem.slug}?attempt=${d.id}`,
      skills: ["int:design"],
      at: (d.reviewedAt ?? d.createdAt).getTime(),
      percent: d.score,
      level: assessmentLevel(problem),
      terminated: false,
      topics: review.criteria.map((c) => ({ label: c.label, total: 1, correct: c.score * 2 >= c.max ? 1 : 0 })),
    });
  }

  // A finished virtual contest is a sitting of cp:contests: the share of its
  // problems solved against the clock, each problem a topic (lib/virtual-contest).
  for (const c of contests) {
    const ids = Array.isArray(c.problemIds) ? (c.problemIds as string[]) : [];
    const r = (c.result ?? {}) as { solved?: number; cells?: Record<string, { solvedAt: number | null }> };
    if (!ids.length) continue;
    assessments.push({
      id: `contest:${c.id}`,
      title: `Virtual contest (${c.level})`,
      href: `/virtual-contests/${c.id}`,
      skills: ["cp:contests"],
      at: c.endedAt!.getTime(),
      percent: Math.round(((r.solved ?? 0) / ids.length) * 100),
      level: c.level === "beginner" ? "basic" : c.level === "advanced" ? "advanced" : "intermediate",
      terminated: false,
      topics: ids.map((id, i) => ({ label: `Problem ${String.fromCharCode(65 + i)}`, total: 1, correct: r.cells?.[id]?.solvedAt != null ? 1 : 0 })),
    });
  }
  // The CP track's timed checkpoints: the best quiz on each, a sitting of cp:techniques.
  for (const p of cpCheckpoints) {
    const module = p.lessonKey.slice("competitive-programming:".length).replace(/-checkpoint$/, "");
    assessments.push({
      id: `cp-checkpoint:${p.lessonKey}`,
      title: `CP checkpoint: ${module.replace(/-/g, " ")}`,
      href: `/study-plans/competitive-programming/${p.lessonKey.slice("competitive-programming:".length)}`,
      skills: ["cp:techniques"],
      at: (p.quizAt ?? p.updatedAt).getTime(),
      percent: Math.round((p.quizCorrect! / p.quizTotal!) * 100),
      level: "intermediate",
      terminated: false,
      topics: [{ label: module.replace(/-/g, " "), total: p.quizTotal!, correct: p.quizCorrect! }],
    });
  }

  const analyses = reviews.map((r) => ({ problemId: r.problemId, category: r.category!, at: r.createdAt.getTime() }));
  return { items, assessments, analyses };
}

// ── The profile ───────────────────────────────────────────────────

const profileKey = (userId: string) => `skill-profile:v1:${userId}`;

export function skillProfileFor(userId: string, asOf?: number): Promise<SkillProfile> {
  const build = async () => {
    const cat = await skillCatalogues();
    const { items, assessments, analyses } = await loadEvidence(userId, cat);
    return buildSkillProfile({ items, assessments, analyses, catalogue: cat.catalogue, problems: cat.problems, asOf: asOf ?? Date.now() });
  };
  // A historical read (tests, a script) is never cached under the live key,
  // and never written to the review index.
  if (asOf != null) return build();
  return cached(profileKey(userId), 60_000, async () => {
    const profile = await build();
    noteReviewDue(userId, profile).catch((err) => console.error("review index write failed:", (err as Error).message));
    return profile;
  });
}

// ── The review index ──────────────────────────────────────────────

/** Skills kept on an index row — the reminder names two or three. */
const INDEX_SKILLS = 8;
/** Rewritten at least this often even unchanged, so `computedAt` stays a fair "checked since". */
const INDEX_REFRESH_MS = 6 * 60 * 60_000;
/** What each account's row last said, and when — so a profile computed every minute writes only when it changes. */
const written = new Map<string, { sig: string; at: number }>();
const WRITTEN_CAP = 50_000;

/** A row's content from a profile: the started skills' next reviews, soonest first. Pure. */
export function reviewIndexOf(profile: SkillProfile): Array<{ key: string; label: string; dueAt: string }> {
  return [...profile.scored.values()]
    .filter((s) => s.score.review)
    .map((s) => ({ key: s.node.key, label: s.node.label, dueAt: new Date(s.score.review!.nextReviewAt).toISOString() }))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.key.localeCompare(b.key))
    .slice(0, INDEX_SKILLS);
}

/**
 * Keep ReviewDue in step with the profile just computed: the earliest next
 * review and the few after it, or no row when nothing has been solved yet.
 * The review reminder reads this instead of computing every profile
 * (services/review-reminders.ts).
 */
async function noteReviewDue(userId: string, profile: SkillProfile): Promise<void> {
  const skills = reviewIndexOf(profile);
  const sig = JSON.stringify(skills);
  const last = written.get(userId);
  if (last && last.sig === sig && Date.now() - last.at < INDEX_REFRESH_MS) return;
  if (!skills.length) {
    await prisma.reviewDue.deleteMany({ where: { userId } });
  } else {
    const row = { dueAt: new Date(skills[0]!.dueAt), skills, computedAt: new Date(profile.view.asOf) };
    await prisma.reviewDue.upsert({ where: { userId }, create: { userId, ...row }, update: row });
  }
  // Noted only once written: a failed write is tried again on the next profile.
  if (written.size >= WRITTEN_CAP) written.clear();
  written.set(userId, { sig, at: Date.now() });
}

/** Called by invalidateDashboard: a verdict, a hunt, a query or a sitting just changed the evidence. */
export function invalidateSkillProfile(userId: string): void {
  invalidate(profileKey(userId));
}

/** Every key in the graph, for validating a route parameter without loading anything. */
export const SKILL_KEYS: ReadonlySet<string> = new Set(SKILLS.map((s) => s.key));

// ── Recording engagement ──────────────────────────────────────────

export type EngagementEvent = "open" | "hints" | "editorial";
export const ENGAGEMENT_EVENTS: ReadonlySet<string> = new Set<EngagementEvent>(["open", "hints", "editorial"]);

/**
 * Note a first contact. Each column is written once — the scoring wants
 * the first time help was open, so a later visit must never move it — and
 * the row is created by whichever event comes first (opening the editorial
 * from a shared link opens the problem too).
 *
 * Two statements rather than a raw INSERT … ON DUPLICATE KEY UPDATE with
 * COALESCE: both are on the primary key, and the Prisma form keeps the
 * column names checked by the compiler.
 */
export async function recordEngagement(userId: string, problemId: string, event: EngagementEvent): Promise<void> {
  const now = new Date();
  const first = event === "hints" ? { hintsAt: now } : event === "editorial" ? { editorialAt: now } : {};
  const created = await prisma.problemEngagement.createMany({ data: [{ userId, problemId, openedAt: now, ...first }], skipDuplicates: true });
  let changed = created.count;
  if (!created.count && event === "hints") {
    changed = (await prisma.problemEngagement.updateMany({ where: { userId, problemId, hintsAt: null }, data: { hintsAt: now } })).count;
  } else if (!created.count && event === "editorial") {
    changed = (await prisma.problemEngagement.updateMany({ where: { userId, problemId, editorialAt: null }, data: { editorialAt: now } })).count;
  }
  if (changed) invalidateSkillProfile(userId);
}

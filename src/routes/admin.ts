import { Router } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { adminOnly, requireAuth } from "../middleware/auth.js";
import { CALENDAR_UTC_OFFSET_MINUTES } from "../lib/clock.js";
import { listJobs, recentRuns, runJobNow } from "../lib/scheduler.js";
import { activePlan } from "../services/entitlements.js";
import { solvedBy } from "../services/admin-solved.js";
import { bugSubmissionDetail, problemSubmissionDetail } from "../services/admin-submissions.js";
import { interviewDetail, interviewList, interviewSummary, interviewsOf } from "../services/admin-interviews.js";
import { userDepth } from "../services/admin-user-depth.js";
import { cameFromOf, trafficReport, userTraffic } from "../services/admin-traffic.js";
import { goalFilterWhere, isGoalFilter, onboardingDetail, onboardingReport, onboardingRow } from "../services/admin-onboarding.js";
import { invalidateProblem } from "./problems.js";
import { emailEnabled } from "../lib/email.js";
import { applicantLink } from "../lib/campus-application-mail.js";
import { COLLEGE_STATUSES, isCollegeStatus } from "../lib/college-request.js";

/**
 * The admin panel's API: what the creator needs to run the product from a
 * page rather than a terminal — who signed up, what broke, what got used,
 * who paid, who sat which mock interview, which problems are live, and the
 * reminder jobs.
 *
 * Read-mostly by design. The two writes (publish toggle, run a job) are the
 * two things that were being done with scripts against production; anything
 * riskier — editing a problem's tests, refunding — stays a script, on purpose,
 * until there is a reason to make it a button.
 *
 * Everything under here is `requireAuth, adminOnly` (see isAdminEmail).
 */
const router = Router();

router.use(requireAuth, adminOnly);

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** A whole number from the query string, clamped. */
function intArg(value: unknown, fallback: number, min: number, max: number): number {
  const n = parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** A short free-text search term, or null. */
function termArg(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim().slice(0, 80) : "";
  return s.length >= 2 ? s : null;
}

/**
 * Day buckets in the product calendar (IST — see lib/clock.ts). The offset is
 * applied in SQL so the database groups by the day the user experienced, not
 * the UTC day the row was stamped with.
 */
const DAY_EXPR = (column: string) => Prisma.sql`DATE(DATE_ADD(${Prisma.raw(column)}, INTERVAL ${Prisma.raw(String(CALENDAR_UTC_OFFSET_MINUTES))} MINUTE))`;

interface DayCount {
  day: string;
  count: number;
}

/** COUNT per product day over a window. `distinct` counts distinct values of that column instead of rows. */
async function perDay(table: string, column: string, since: Date, extra: Prisma.Sql = Prisma.empty, distinct?: string): Promise<DayCount[]> {
  const counter = distinct ? Prisma.sql`COUNT(DISTINCT ${Prisma.raw(distinct)})` : Prisma.sql`COUNT(*)`;
  const rows = await prisma.$queryRaw<Array<{ day: Date | string; count: bigint | number }>>(
    Prisma.sql`SELECT ${DAY_EXPR(column)} AS day, ${counter} AS count FROM ${Prisma.raw(table)} WHERE ${Prisma.raw(column)} >= ${since} ${extra} GROUP BY day ORDER BY day`,
  );
  return rows.map((r) => ({ day: dayString(r.day), count: Number(r.count) }));
}

/**
 * Submissions per product day across every judged arena — coding problems, SQL
 * problems and bug hunts — so the Analytics charts count all of a member's
 * attempts, not just the coding ones. One UNION ALL statement (one round trip);
 * the outer GROUP BY sums a day the arms share. All three tables write
 * verdict 'ACCEPTED' for a pass.
 */
async function submissionsPerDay(since: Date, acceptedOnly: boolean): Promise<DayCount[]> {
  const verdict = acceptedOnly ? Prisma.sql`AND verdict = 'ACCEPTED'` : Prisma.empty;
  const arm = (table: string) => Prisma.sql`SELECT submittedAt FROM ${Prisma.raw(table)} WHERE submittedAt >= ${since} ${verdict}`;
  const rows = await prisma.$queryRaw<Array<{ day: Date | string; count: bigint | number }>>(
    Prisma.sql`SELECT ${DAY_EXPR("submittedAt")} AS day, COUNT(*) AS count FROM (${arm("Submission")} UNION ALL ${arm("SqlSubmission")} UNION ALL ${arm("BugSubmission")}) AS s GROUP BY day ORDER BY day`,
  );
  return rows.map((r) => ({ day: dayString(r.day), count: Number(r.count) }));
}

const dayString = (d: Date | string): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

/* ── overview ──────────────────────────────────────────────────────── */

// GET /api/admin/overview — the numbers at the top of the panel
router.get("/overview", async (_req, res) => {
  const now = Date.now();
  const dayAgo = new Date(now - DAY_MS);
  const weekAgo = new Date(now - 7 * DAY_MS);
  const monthAgo = new Date(now - 30 * DAY_MS);

  const [
    usersTotal,
    usersNew7d,
    usersNew24h,
    dau,
    wau,
    solversToday,
    submissions24h,
    accepted24h,
    activeSubscriptions,
    revenue30d,
    feedback7d,
    platformRating,
    errors24h,
    errorGroups24h,
    interviews24h,
    voiceInterviews24h,
    duels24h,
    contestEntriesToday,
    runs,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.user.count({ where: { createdAt: { gte: dayAgo } } }),
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(DISTINCT userId) AS n FROM AppEvent WHERE createdAt >= ${dayAgo} AND userId IS NOT NULL`,
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(DISTINCT userId) AS n FROM AppEvent WHERE createdAt >= ${weekAgo} AND userId IS NOT NULL`,
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(DISTINCT userId) AS n FROM Submission WHERE submittedAt >= ${dayAgo}`,
    prisma.submission.count({ where: { submittedAt: { gte: dayAgo } } }),
    prisma.submission.count({ where: { submittedAt: { gte: dayAgo }, verdict: "ACCEPTED" } }),
    prisma.subscription.groupBy({
      by: ["planId"],
      where: { status: "active", currentPeriodEnd: { gt: new Date(now) } },
      _count: { _all: true },
    }),
    prisma.paymentOrder.aggregate({ where: { status: "paid", updatedAt: { gte: monthAgo } }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.feedback.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.feedback.aggregate({ where: { kind: "platform", createdAt: { gte: monthAgo } }, _avg: { rating: true } }),
    prisma.errorReport.count({ where: { createdAt: { gte: dayAgo } } }),
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(DISTINCT fingerprint) AS n FROM ErrorReport WHERE createdAt >= ${dayAgo}`,
    prisma.mockInterviewSession.count({ where: { createdAt: { gte: dayAgo } } }),
    prisma.mockInterviewSession.count({ where: { createdAt: { gte: dayAgo }, mode: "voice" } }),
    prisma.duel.count({ where: { createdAt: { gte: dayAgo } } }),
    prisma.dailyContestEntry.count({ where: { startedAt: { gte: dayAgo } } }),
    recentRuns(12),
  ]);

  res.json({
    generatedAt: new Date(now).toISOString(),
    users: { total: usersTotal, new7d: usersNew7d, new24h: usersNew24h, dau: Number(dau[0]?.n ?? 0), wau: Number(wau[0]?.n ?? 0) },
    activity: {
      solversToday: Number(solversToday[0]?.n ?? 0),
      submissions24h,
      accepted24h,
      interviews24h,
      voiceInterviews24h,
      duels24h,
      contestEntriesToday,
    },
    billing: {
      activeByPlan: activeSubscriptions.map((r) => ({ planId: r.planId, count: r._count._all })),
      revenue30d: revenue30d._sum.amount ?? 0,
      paidOrders30d: revenue30d._count._all,
    },
    feedback: { count7d: feedback7d, platformRating30d: platformRating._avg.rating },
    errors: { count24h: errors24h, groups24h: Number(errorGroups24h[0]?.n ?? 0) },
    jobs: { emailEnabled: emailEnabled(), recentRuns: runs },
  });
});

/* ── errors ────────────────────────────────────────────────────────── */

// GET /api/admin/errors?hours=24&source=web|api|android — grouped by fingerprint
router.get("/errors", async (req, res) => {
  const hours = intArg(req.query["hours"], 24, 1, 24 * 30);
  const source = typeof req.query["source"] === "string" && ["web", "api", "android"].includes(req.query["source"]) ? req.query["source"] : null;
  const since = new Date(Date.now() - hours * HOUR_MS);
  const where = { createdAt: { gte: since }, ...(source ? { source } : {}) };

  const groups = await prisma.errorReport.groupBy({
    by: ["fingerprint"],
    where,
    _count: { _all: true },
    _max: { createdAt: true },
    _min: { createdAt: true },
    orderBy: { _count: { fingerprint: "desc" } },
    take: 100,
  });
  if (groups.length === 0) {
    res.json({ hours, groups: [] });
    return;
  }
  // One representative row per group: the newest occurrence.
  const samples = await prisma.errorReport.findMany({
    where: { fingerprint: { in: groups.map((g) => g.fingerprint) } },
    distinct: ["fingerprint"],
    orderBy: { createdAt: "desc" },
    select: { fingerprint: true, source: true, kind: true, message: true, path: true },
  });
  const sampleOf = new Map(samples.map((s) => [s.fingerprint, s]));
  // Distinct accounts hit per group — Prisma's groupBy counts rows, not distinct values.
  const affected = await prisma.$queryRaw<Array<{ fingerprint: string; n: bigint }>>(
    Prisma.sql`SELECT fingerprint, COUNT(DISTINCT userId) AS n FROM ErrorReport WHERE createdAt >= ${since} AND fingerprint IN (${Prisma.join(groups.map((g) => g.fingerprint))}) GROUP BY fingerprint`,
  );
  const usersOf = new Map(affected.map((a) => [a.fingerprint, Number(a.n)]));

  res.json({
    hours,
    groups: groups.map((g) => ({
      fingerprint: g.fingerprint,
      count: g._count._all,
      users: usersOf.get(g.fingerprint) ?? 0,
      firstSeen: g._min.createdAt,
      lastSeen: g._max.createdAt,
      ...(sampleOf.get(g.fingerprint) ?? { source: "?", kind: "?", message: "(no sample)", path: null }),
    })),
  });
});

// GET /api/admin/errors/:fingerprint — recent occurrences with stacks
router.get("/errors/:fingerprint", async (req, res) => {
  const fingerprint = String(req.params["fingerprint"]).slice(0, 40);
  const occurrences = await prisma.errorReport.findMany({
    where: { fingerprint },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
  if (occurrences.length === 0) {
    res.status(404).json({ error: "No such error group" });
    return;
  }
  const total = await prisma.errorReport.count({ where: { fingerprint } });
  res.json({ fingerprint, total, occurrences });
});

/* ── analytics ─────────────────────────────────────────────────────── */

// GET /api/admin/analytics?days=14 — the charts
router.get("/analytics", async (req, res) => {
  const days = intArg(req.query["days"], 14, 2, 90);
  const since = new Date(Date.now() - days * DAY_MS);

  const [activeUsers, visitors, pageViews, signups, submissions, accepted, errors, topEvents, topPaths, traffic, onboarding] = await Promise.all([
    perDay("AppEvent", "createdAt", since, Prisma.sql`AND userId IS NOT NULL`, "userId"),
    perDay("AppEvent", "createdAt", since, Prisma.sql`AND name = 'page_view'`, "COALESCE(userId, sessionId)"),
    perDay("AppEvent", "createdAt", since, Prisma.sql`AND name = 'page_view'`),
    perDay("User", "createdAt", since),
    submissionsPerDay(since, false),
    submissionsPerDay(since, true),
    perDay("ErrorReport", "createdAt", since),
    prisma.appEvent.groupBy({
      by: ["name"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
      orderBy: { _count: { name: "desc" } },
      take: 30,
    }),
    prisma.appEvent.groupBy({
      by: ["path"],
      where: { createdAt: { gte: since }, name: "page_view" },
      _count: { _all: true },
      orderBy: { _count: { path: "desc" } },
      take: 30,
    }),
    // Where the visits came from (services/admin-traffic.ts).
    trafficReport(since),
    // What the window's signups said they are preparing for, and who got going (services/admin-onboarding.ts).
    onboardingReport(since),
  ]);

  res.json({
    days,
    series: { activeUsers, visitors, pageViews, signups, submissions, accepted, errors },
    topEvents: topEvents.map((e) => ({ name: e.name, count: e._count._all })),
    topPaths: topPaths.map((p) => ({ path: p.path, count: p._count._all })),
    traffic,
    onboarding,
  });
});

/* ── users ─────────────────────────────────────────────────────────── */

const USER_ROW = {
  id: true,
  name: true,
  username: true,
  email: true,
  provider: true,
  instituteName: true,
  xp: true,
  createdAt: true,
  // The onboarding answer (lib/onboarding.ts); onboardingRow() turns it into the list's column.
  goal: true,
  level: true,
  onboardedAt: true,
  stats: { select: { problemsSolved: true, bugsFixed: true, currentStreak: true, lastActive: true } },
  subscriptions: {
    where: { status: "active" },
    orderBy: { currentPeriodEnd: "desc" as const },
    take: 1,
    select: { planId: true, currentPeriodEnd: true },
  },
  _count: { select: { submissions: true, mockSessions: true } },
} as const;

/**
 * When each account was last on the site: its newest AppEvent (a page view,
 * a run, a submit — one MAX per user on the (userId, createdAt) index), or
 * its last solve when that is later (UserStats.lastActive, which only a solve
 * moves). The list showed lastActive alone as "Last active", so an account
 * that browsed for an hour and solved nothing read "never" (owner, 2026-10-09).
 */
async function lastSeenOf(users: ReadonlyArray<{ id: string; stats: { lastActive: Date } | null }>): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (!users.length) return out;
  const rows = await prisma.appEvent.groupBy({ by: ["userId"], where: { userId: { in: users.map((u) => u.id) } }, _max: { createdAt: true } });
  for (const r of rows) if (r.userId && r._max.createdAt) out.set(r.userId, r._max.createdAt);
  for (const u of users) {
    const solved = u.stats?.lastActive;
    const event = out.get(u.id);
    if (solved && (!event || solved > event)) out.set(u.id, solved);
  }
  return out;
}

/**
 * A page of the list ordered by last seen. That is a MAX over another table,
 * which no orderBy can say, so the matching ids are read, seen and sorted
 * here and the page loaded by id — fine for the admin's few thousand
 * accounts; past tens of thousands it wants a stored lastSeenAt.
 */
async function usersBySeen(where: Prisma.UserWhereInput, skip: number, take: number) {
  const all = await prisma.user.findMany({ where, select: { id: true, createdAt: true, stats: { select: { lastActive: true } } } });
  const seen = await lastSeenOf(all);
  const ids = all
    .sort((a, b) => (seen.get(b.id)?.getTime() ?? 0) - (seen.get(a.id)?.getTime() ?? 0) || b.createdAt.getTime() - a.createdAt.getTime())
    .slice(skip, skip + take)
    .map((u) => u.id);
  const rows = await prisma.user.findMany({ where: { id: { in: ids } }, select: USER_ROW });
  const at = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
}

/**
 * The orders the user list offers. "active" is last seen (lastSeenOf),
 * ordered in usersBySeen; its entry here is never used as an orderBy.
 */
const USER_SORTS = {
  newest: { createdAt: "desc" },
  active: { stats: { lastActive: "desc" } },
  xp: { xp: "desc" },
  interviews: { mockSessions: { _count: "desc" } },
  submissions: { submissions: { _count: "desc" } },
} satisfies Record<string, Prisma.UserOrderByWithRelationInput>;

type UserSort = keyof typeof USER_SORTS;
const isUserSort = (v: unknown): v is UserSort => typeof v === "string" && v in USER_SORTS;

// GET /api/admin/users?q=<email|username|name>&sort=newest|active|xp|interviews|submissions&goal=<goal>|skipped|unasked&page=1
router.get("/users", async (req, res) => {
  const q = termArg(req.query["q"]);
  const sort: UserSort = isUserSort(req.query["sort"]) ? req.query["sort"] : "newest";
  const goal = isGoalFilter(req.query["goal"]) ? req.query["goal"] : null;
  const page = intArg(req.query["page"], 1, 1, 1000);
  const take = 25;
  // The goal filter rides on User @@index([goal]); "unasked" and "skipped" also read onboardedAt.
  const where: Prisma.UserWhereInput = {
    AND: [
      q ? { OR: [{ email: { contains: q } }, { username: { contains: q } }, { name: { contains: q } }] } : {},
      goal ? goalFilterWhere(goal) : {},
    ],
  };
  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    sort === "active"
      ? usersBySeen(where, (page - 1) * take, take)
      : prisma.user.findMany({
          where,
          // createdAt breaks ties so a page boundary never repeats or drops a row.
          orderBy: [USER_SORTS[sort], { createdAt: "desc" }],
          skip: (page - 1) * take,
          take,
          select: USER_ROW,
        }),
  ]);
  const [cameFrom, seen] = await Promise.all([cameFromOf(users), lastSeenOf(users)]);
  res.json({
    q, sort, goal, page, pageSize: take, total,
    users: users.map((u) => ({ ...u, lastSeen: seen.get(u.id) ?? null, cameFrom: cameFrom.get(u.id) ?? null, onboarding: onboardingRow(u) })),
  });
});

// GET /api/admin/users/:id — one account in full
router.get("/users/:id", async (req, res) => {
  const id = String(req.params["id"]);
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      ...USER_ROW,
      questionsXp: true,
      bugsXp: true,
      rating: true,
      location: true,
      emailVerified: true,
      gender: true,
      website: true,
      github: true,
      linkedin: true,
      twitter: true,
      updatedAt: true,
      sessionsValidFrom: true,
      remindStreak: true,
      remindDailyKata: true,
      weeklyDigest: true,
      goalDetails: true,
      subscriptions: { orderBy: { createdAt: "desc" }, take: 10 },
      paymentOrders: { orderBy: { createdAt: "desc" }, take: 10, select: { id: true, planId: true, period: true, amount: true, status: true, createdAt: true, providerPaymentId: true } },
      submissions: {
        orderBy: { submittedAt: "desc" },
        take: 10,
        select: { id: true, verdict: true, language: true, submittedAt: true, problem: { select: { slug: true, title: true } } },
      },
      bugSubmissions: {
        orderBy: { submittedAt: "desc" },
        take: 10,
        select: { id: true, verdict: true, passedTests: true, totalTests: true, submittedAt: true, challenge: { select: { slug: true, title: true } } },
      },
      feedback: { orderBy: { createdAt: "desc" }, take: 10, select: { id: true, kind: true, rating: true, comment: true, createdAt: true } },
      _count: { select: { submissions: true, bugSubmissions: true, mockSessions: true, notifications: true, posts: true } },
    },
  });
  if (!user) {
    res.status(404).json({ error: "No such user" });
    return;
  }
  const [plan, recentErrors, solved, interviews, depth, traffic] = await Promise.all([
    activePlan(user.id, user.email),
    prisma.errorReport.findMany({
      where: { userId: id },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, source: true, kind: true, message: true, path: true, createdAt: true, fingerprint: true },
    }),
    solvedBy(user.id),
    interviewsOf(user.id),
    userDepth(user.id),
    userTraffic(user.id, user.createdAt),
  ]);
  res.json({
    user: { ...user, lastSeen: (await lastSeenOf([user])).get(user.id) ?? null },
    plan: { id: plan.plan.id, name: plan.plan.name, currentPeriodEnd: plan.currentPeriodEnd },
    onboarding: onboardingDetail(user),
    recentErrors,
    solved,
    interviews,
    depth,
    traffic,
  });
});

// GET /api/admin/submissions/:id — one problem submission with its code
router.get("/submissions/:id", async (req, res) => {
  const submission = await problemSubmissionDetail(String(req.params["id"]));
  if (!submission) {
    res.status(404).json({ error: "No such submission" });
    return;
  }
  res.json(submission);
});

// GET /api/admin/bug-submissions/:id — one bug hunt submission, each file beside the original
router.get("/bug-submissions/:id", async (req, res) => {
  const submission = await bugSubmissionDetail(String(req.params["id"]));
  if (!submission) {
    res.status(404).json({ error: "No such submission" });
    return;
  }
  res.json(submission);
});

/* ── interviews ────────────────────────────────────────────────────── */

const INTERVIEW_MODES = ["written", "voice"] as const;
const INTERVIEW_STATUSES = ["started", "completed", "abandoned"] as const;

// GET /api/admin/interviews/summary?days=30 — who sat rounds, on what, how it went
router.get("/interviews/summary", async (req, res) => {
  res.json(await interviewSummary(intArg(req.query["days"], 30, 1, 365)));
});

// GET /api/admin/interviews?days=30&mode=written|voice&status=&q=&page=1 — every round, newest first
router.get("/interviews", async (req, res) => {
  const mode = INTERVIEW_MODES.find((m) => m === req.query["mode"]) ?? null;
  const status = INTERVIEW_STATUSES.find((s) => s === req.query["status"]) ?? null;
  const days = intArg(req.query["days"], 30, 1, 365);
  res.json({ days, mode, status, ...(await interviewList({ days, mode, status, q: termArg(req.query["q"]), page: intArg(req.query["page"], 1, 1, 1000) })) });
});

// GET /api/admin/interviews/:id — one round: setup, answers and marks, transcript, incidents
router.get("/interviews/:id", async (req, res) => {
  const session = await interviewDetail(String(req.params["id"]));
  if (!session) {
    res.status(404).json({ error: "No such interview" });
    return;
  }
  res.json(session);
});

/* ── problems ──────────────────────────────────────────────────────── */

// GET /api/admin/problems?q=&published=all|yes|no&page=1
router.get("/problems", async (req, res) => {
  const q = termArg(req.query["q"]);
  const published = req.query["published"] === "yes" ? true : req.query["published"] === "no" ? false : null;
  const page = intArg(req.query["page"], 1, 1, 1000);
  const take = 50;
  const where = {
    ...(q ? { OR: [{ title: { contains: q } }, { slug: { contains: q } }] } : {}),
    ...(published === null ? {} : { isPublished: published }),
  };
  const [total, problems] = await Promise.all([
    prisma.problem.count({ where }),
    prisma.problem.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * take,
      take,
      select: {
        id: true,
        slug: true,
        title: true,
        difficulty: true,
        tags: true,
        isPublished: true,
        createdAt: true,
        _count: { select: { submissions: true, testCases: true } },
      },
    }),
  ]);
  res.json({ total, page, pageSize: take, problems });
});

// PATCH /api/admin/problems/:slug — { isPublished }
router.patch("/problems/:slug", async (req, res) => {
  const slug = String(req.params["slug"]);
  const isPublished = (req.body as { isPublished?: unknown })?.isPublished;
  if (typeof isPublished !== "boolean") {
    res.status(400).json({ error: "isPublished must be true or false" });
    return;
  }
  // `update` on a slug that is not there throws P2025 and the handler
  // answered 500 (QA-006); `updateMany` reports the count instead.
  const { count } = await prisma.problem.updateMany({ where: { slug }, data: { isPublished } });
  if (count === 0) {
    res.status(404).json({ error: "Problem not found" });
    return;
  }
  invalidateProblem(slug);
  res.json({ slug, isPublished });
});

/* ── brand ambassadors ─────────────────────────────────────────────── */

const AMBASSADOR_STATUSES = ["pending", "accepted", "rejected"];

// GET /api/admin/ambassadors?status=all|pending|accepted|rejected&q=&page=1
// The review queue: the page promises a reply every week, so the pending list
// runs oldest first; any other view reads newest first.
router.get("/ambassadors", async (req, res) => {
  const q = termArg(req.query["q"]);
  const status = AMBASSADOR_STATUSES.includes(String(req.query["status"])) ? String(req.query["status"]) : null;
  const page = intArg(req.query["page"], 1, 1, 1000);
  const take = 50;
  const where = {
    ...(q ? { OR: [{ name: { contains: q } }, { email: { contains: q } }, { college: { contains: q } }] } : {}),
    ...(status ? { status } : {}),
  };
  const [total, rows, counts] = await Promise.all([
    prisma.campusAmbassador.count({ where }),
    prisma.campusAmbassador.findMany({
      where,
      orderBy: { createdAt: status === "pending" ? "asc" : "desc" },
      skip: (page - 1) * take,
      take,
    }),
    prisma.campusAmbassador.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  res.json({
    total,
    page,
    pageSize: take,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    // Links worked out here so the page and the mail share one rule for what
    // is safe to click in a value a stranger typed.
    applications: rows.map((row) => ({ ...row, linkedinHref: applicantLink(row.linkedin), instagramHref: applicantLink(row.instagram) })),
  });
});

// PATCH /api/admin/ambassadors/:id — { status }. Records the decision; it mails no one.
router.patch("/ambassadors/:id", async (req, res) => {
  const status = (req.body as { status?: unknown })?.status;
  if (typeof status !== "string" || !AMBASSADOR_STATUSES.includes(status)) {
    res.status(400).json({ error: "status must be pending, accepted or rejected" });
    return;
  }
  const id = String(req.params["id"]);
  const { count } = await prisma.campusAmbassador.updateMany({ where: { id }, data: { status } });
  if (count === 0) {
    res.status(404).json({ error: "Application not found" });
    return;
  }
  res.json({ id, status });
});

/* ── colleges asking for a mock drive ──────────────────────────────── */

// GET /api/admin/colleges?status=all|new|contacted|…&q=&page=1 — waiting ones oldest first.
router.get("/colleges", async (req, res) => {
  const q = termArg(req.query["q"]);
  const status = isCollegeStatus(req.query["status"]) ? req.query["status"] : null;
  const page = intArg(req.query["page"], 1, 1, 1000);
  const take = 50;
  const where = {
    ...(q ? { OR: [{ name: { contains: q } }, { email: { contains: q } }, { college: { contains: q } }] } : {}),
    ...(status ? { status } : {}),
  };
  const [total, requests, counts, optedIn] = await Promise.all([
    prisma.collegeRequest.count({ where }),
    prisma.collegeRequest.findMany({ where, orderBy: { createdAt: status === "new" ? "asc" : "desc" }, skip: (page - 1) * take, take }),
    prisma.collegeRequest.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.collegeRequest.findMany({ where: OPTED_IN, distinct: ["email"], select: { email: true } }),
  ]);
  res.json({ total, page, pageSize: take, counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])), optedIn: optedIn.length, requests });
});

/** Ticked the updates box, and has not told us no since. */
const OPTED_IN = { updatesAt: { not: null }, status: { not: "declined" } };

// GET /api/admin/colleges/opted-in — the only college list that may be mailed in
// bulk (and through SES): one row per address, with when and to what they agreed.
router.get("/colleges/opted-in", async (_req, res) => {
  const rows = await prisma.collegeRequest.findMany({
    where: OPTED_IN,
    distinct: ["email"],
    orderBy: { createdAt: "desc" },
    select: { email: true, name: true, college: true, updatesAt: true, updatesText: true },
  });
  res.json({ rows });
});

// PATCH /api/admin/colleges/:id — { status }. Records where it stands; it mails no one.
router.patch("/colleges/:id", async (req, res) => {
  const status = (req.body as { status?: unknown })?.status;
  if (!isCollegeStatus(status)) {
    res.status(400).json({ error: `status must be one of: ${COLLEGE_STATUSES.join(", ")}` });
    return;
  }
  const id = String(req.params["id"]);
  const { count } = await prisma.collegeRequest.updateMany({ where: { id }, data: { status } });
  if (count === 0) {
    res.status(404).json({ error: "Request not found" });
    return;
  }
  res.json({ id, status });
});

/* ── billing ───────────────────────────────────────────────────────── */

// GET /api/admin/subscriptions — live subscriptions and the latest orders
router.get("/subscriptions", async (_req, res) => {
  const [subscriptions, orders] = await Promise.all([
    prisma.subscription.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { id: true, email: true, username: true, name: true } } },
    }),
    prisma.paymentOrder.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        planId: true,
        period: true,
        amount: true,
        status: true,
        providerPaymentId: true,
        createdAt: true,
        updatedAt: true,
        user: { select: { id: true, email: true, username: true } },
      },
    }),
  ]);
  res.json({ subscriptions, orders });
});

/* ── jobs ──────────────────────────────────────────────────────────── */

// GET /api/admin/jobs — registered jobs and their recent runs
router.get("/jobs", async (_req, res) => {
  const runs = await recentRuns(60);
  res.json({
    emailEnabled: emailEnabled(),
    jobs: listJobs().map((j) => ({ name: j.name, description: j.description, due: j.periodOf(new Date()) })),
    runs,
  });
});

// POST /api/admin/jobs/:name/run — run one now, outside its window
router.post("/jobs/:name/run", async (req, res) => {
  const name = String(req.params["name"]);
  if (!listJobs().some((j) => j.name === name)) {
    res.status(404).json({ error: "No such job" });
    return;
  }
  // Runs to completion before answering so the panel can show the result;
  // the jobs are minutes at most and this is an operator's click.
  const runId = await runJobNow(name);
  const run = runId ? await prisma.jobRun.findUnique({ where: { id: runId } }) : null;
  res.json({ run });
});

export default router;

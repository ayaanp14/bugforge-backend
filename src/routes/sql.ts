import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth.js";
import { executionLimiter, rateLimit } from "../middleware/rate-limit.js";
import { browserCache, SEEDED_CONTENT_MAX_AGE } from "../lib/http-cache.js";
import { prisma } from "../lib/prisma.js";
import { nextStreak, solveXp } from "../lib/activity.js";
import { claimFirstSolve } from "../lib/solve-payout.js";
import { sqlProblem } from "../lib/sql-problems/index.js";
import { judgeSql } from "../lib/sql/judge.js";
import { SqlBusyError } from "../lib/sql/engine.js";
import { forgetSqlStanding, SQL_PAGE_SIZE, sqlProblemList, sqlProblemListPage, sqlProblemPage, sqlStanding, sqlTopicPage } from "../services/sql-problems.js";
import { invalidateDashboard } from "../services/dashboard.js";
import { createNotificationOnce, streakMilestone } from "../services/notifications.js";
import { rewardReferral } from "../services/referrals.js";
import { clearSqlTutor, sqlTutorReply, sqlTutorState } from "../services/sql-tutor.js";
import { TutorError } from "../services/tutor.js";

/**
 * /api/sql — LeetCode-style database problems (lib/sql-problems), judged on
 * SQLite behind a MySQL layer (lib/sql). The list and a problem's page are
 * caller-free and shared-cached; standing, history, run and submit are the
 * account's.
 */
export const sqlRouter = Router();

const SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;
const MAX_QUERY_CHARS = 20_000;

sqlRouter.get("/", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), async (_req, res) => {
  res.json(await sqlProblemList());
});

// /sql's table, a page at a time: the first 100 on load, the next 100 as the
// reader scrolls. Filters and search are answered here over the whole list,
// so a match beyond the loaded pages is still found. Declared before /:slug
// ("problems" would otherwise be read as a slug).
sqlRouter.get("/problems", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), async (req, res) => {
  const offset = Number(req.query["offset"] ?? 0);
  const limit = Number(req.query["limit"] ?? SQL_PAGE_SIZE);
  const level = typeof req.query["difficulty"] === "string" && req.query["difficulty"] ? req.query["difficulty"].toUpperCase() : undefined;
  const topic = typeof req.query["topic"] === "string" && req.query["topic"] ? req.query["topic"] : undefined;
  const company = typeof req.query["company"] === "string" && req.query["company"] ? req.query["company"] : undefined;
  const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : "";
  if (
    !Number.isInteger(offset) || offset < 0 || offset > 100_000 ||
    !Number.isInteger(limit) || limit < 1 || limit > SQL_PAGE_SIZE ||
    (level !== undefined && level !== "EASY" && level !== "MEDIUM" && level !== "HARD") ||
    (topic !== undefined && topic.length > 80) || (company !== undefined && company.length > 80) || search.length > 100
  ) {
    res.status(400).json({ error: `offset must be a whole number from 0, limit 1–${SQL_PAGE_SIZE}, difficulty easy, medium or hard, the topic and the company at most 80 characters each and the search at most 100` });
    return;
  }
  res.json(await sqlProblemListPage({ offset, limit, difficulty: level as "EASY" | "MEDIUM" | "HARD" | undefined, topic, company, search }));
});

// A topic's hub (/sql/joins): its introduction, counts and the other topics.
// Not its problem list — the page reads the table from /problems?topic= like
// /sql does, a hundred rows at a time; the full list is for the edge HTML only.
// Declared before /:slug ("topics" would otherwise be read as a slug).
sqlRouter.get("/topics/:slug", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), (req, res) => {
  const page = sqlTopicPage(String(req.params["slug"] ?? ""));
  if (!page) {
    res.removeHeader("Cache-Control");
    res.status(404).json({ error: "There is no SQL topic at this address." });
    return;
  }
  const { problems: _edgeOnly, ...hub } = page;
  res.json(hub);
});

sqlRouter.get("/standing", requireAuth, async (req, res) => {
  res.json(await sqlStanding(req.user!.userId));
});

sqlRouter.get("/:slug", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), async (req, res) => {
  const slug = String(req.params["slug"] ?? "");
  const page = SLUG.test(slug) ? await sqlProblemPage(slug) : null;
  if (!page) {
    res.removeHeader("Cache-Control");
    res.status(404).json({ error: "There is no SQL problem at this address." });
    return;
  }
  res.json(page);
});

sqlRouter.get("/:slug/submissions", requireAuth, async (req, res) => {
  const slug = String(req.params["slug"] ?? "");
  if (!sqlProblem(slug)) {
    res.status(404).json({ error: "There is no SQL problem at this address." });
    return;
  }
  const rows = await prisma.sqlSubmission.findMany({
    where: { userId: req.user!.userId, slug },
    orderBy: { submittedAt: "desc" },
    take: 25,
    select: { id: true, query: true, verdict: true, passedCases: true, totalCases: true, runtimeMs: true, submittedAt: true },
  });
  res.json({ submissions: rows });
});

/** The query from the body, or a 400 already sent. */
function queryOf(req: Request, res: Response): string | null {
  const query = (req.body as { query?: unknown } | undefined)?.query;
  if (typeof query !== "string" || !query.trim()) {
    res.status(400).json({ error: "Write a query first." });
    return null;
  }
  if (query.length > MAX_QUERY_CHARS) {
    res.status(400).json({ error: `A query is at most ${MAX_QUERY_CHARS.toLocaleString("en-IN")} characters.` });
    return null;
  }
  return query;
}

function busy(res: Response, err: unknown): boolean {
  if (err instanceof SqlBusyError) {
    res.status(503).json({ error: err.message, engineDown: true });
    return true;
  }
  return false;
}

sqlRouter.post("/:slug/run", requireAuth, executionLimiter, async (req, res) => {
  const spec = sqlProblem(String(req.params["slug"] ?? ""));
  if (!spec) {
    res.status(404).json({ error: "There is no SQL problem at this address." });
    return;
  }
  const query = queryOf(req, res);
  if (query === null) return;
  try {
    res.json(await judgeSql(spec, query, "run"));
  } catch (err) {
    if (!busy(res, err)) throw err;
  }
});

sqlRouter.post("/:slug/submit", requireAuth, executionLimiter, async (req, res) => {
  const spec = sqlProblem(String(req.params["slug"] ?? ""));
  if (!spec) {
    res.status(404).json({ error: "There is no SQL problem at this address." });
    return;
  }
  const query = queryOf(req, res);
  if (query === null) return;
  const userId = req.user!.userId;
  // Read while the judge runs, as /api/submit does (routes/execution.ts). The
  // claim read only ever skips work: a problem already claimed stays claimed,
  // and "not claimed" is not trusted — the insert in claimFirstSolve still
  // decides. The stats row is what the streak is computed from.
  const history = Promise.all([
    prisma.sqlSolve.findUnique({ where: { userId_slug: { userId, slug: spec.slug } }, select: { id: true } }),
    prisma.userStats.findUnique({ where: { userId }, select: { lastActive: true, currentStreak: true, longestStreak: true } }),
  ]);
  // Awaited after the judge; this only stops an early failure from surfacing
  // as an unhandled rejection in the meantime.
  history.catch(() => {});
  let result;
  try {
    result = await judgeSql(spec, query, "submit");
  } catch (err) {
    if (busy(res, err)) return;
    throw err;
  }
  const submission = await prisma.sqlSubmission.create({
    data: { userId, slug: spec.slug, query, verdict: result.verdict, passedCases: result.passed, totalCases: result.total, runtimeMs: result.runtimeMs },
    select: { id: true, submittedAt: true },
  });
  const [alreadyClaimed, stats] = await history;
  // A first accept pays and moves the solving streak exactly as a coding
  // problem's does: one transaction, decided by the unique (userId, slug)
  // claim — lib/solve-payout.ts.
  const prize = solveXp(spec.difficulty);
  const streak = nextStreak(stats);
  const firstSolve =
    result.verdict === "ACCEPTED" && !alreadyClaimed
      ? await claimFirstSolve(userId, { sqlSlug: spec.slug }, submission.submittedAt, prize, streak)
      : false;
  const awardedXp = firstSolve ? prize : 0;
  res.json({ ...result, submissionId: submission.id, awardedXp, firstSolve });

  // ── After the response ──────────────────────────────────────────
  forgetSqlStanding(userId);
  // Every submit moves the dashboard, not only a paid one: the history lists
  // it, and an accepted one lights today on the heatmap even when the problem
  // was solved before. This also drops the heatmap, rank and /api/me copies.
  invalidateDashboard(userId);
  // A first solve may be the one an invite was waiting for (services/referrals).
  if (firstSolve) rewardReferral(userId).catch((err) => console.error("POST /api/sql/:slug/submit — referral reward failed:", err));
  if (firstSolve && stats) {
    const milestone = streakMilestone(streak.currentStreak);
    if (milestone) createNotificationOnce(userId, milestone).catch((err) => console.error("POST /api/sql/:slug/submit — notification failed:", err));
  }
});

// ── The tutor (services/sql-tutor.ts) ─────────────────────────────
// routes/tutor.ts's protocol on a SQL problem: GET the rung and thread,
// DELETE the thread (the rung stays), POST one turn as SSE — `rung` on a
// climb, `token` as the answer is written, then `done` or `error`. A refusal
// found before anything streams is ordinary JSON with its status.

/** Unlimited by decision, like the other tutors; twenty a minute is a script. */
const tutorBurst = rateLimit({
  windowMs: 60_000,
  max: 20,
  message: "You are asking very quickly. Give it a moment.",
  keyOf: (req) => (req as typeof req & { user?: { userId: string } }).user?.userId ?? "anon",
});

const tutorSlug = (req: Request): string | null => {
  const slug = String(req.params["slug"] ?? "");
  return SLUG.test(slug) ? slug : null;
};

sqlRouter.get("/:slug/tutor", requireAuth, async (req, res) => {
  const slug = tutorSlug(req);
  if (!slug) return void res.status(404).json({ error: "There is no SQL problem at this address." });
  try {
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await sqlTutorState(req.user!.userId, slug));
  } catch (err) {
    if (err instanceof TutorError) return void res.status(err.status).json({ error: err.message });
    throw err;
  }
});

sqlRouter.delete("/:slug/tutor", requireAuth, async (req, res) => {
  const slug = tutorSlug(req);
  if (!slug) return void res.status(404).json({ error: "There is no SQL problem at this address." });
  try {
    await clearSqlTutor(req.user!.userId, slug);
    res.status(204).end();
  } catch (err) {
    if (err instanceof TutorError) return void res.status(err.status).json({ error: err.message });
    throw err;
  }
});

sqlRouter.post("/:slug/tutor", requireAuth, tutorBurst, async (req, res) => {
  const slug = tutorSlug(req);
  if (!slug) return void res.status(404).json({ error: "There is no SQL problem at this address." });
  const body = (req.body ?? {}) as Record<string, unknown>;
  // The panel sends its editor buffer as `code`, whatever the subject.
  const shared = typeof body["code"] === "string" ? body["code"] : null;
  const ask = {
    message: typeof body["message"] === "string" ? body["message"] : "",
    query: shared !== null ? shared.slice(0, MAX_QUERY_CHARS) : null,
    rung: typeof body["rung"] === "number" ? body["rung"] : null,
  };
  let streaming = false;
  const send = (event: string, data: unknown) => {
    if (!streaming) {
      streaming = true;
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    (res as typeof res & { flush?: () => void }).flush?.();
  };
  try {
    const { turnId, rung } = await sqlTutorReply(
      req.user!.userId,
      slug,
      ask,
      (r) => send("rung", { rung: r }),
      (t) => send("token", { t }),
    );
    send("done", { turnId, rung });
    res.end();
  } catch (err) {
    const status = err instanceof TutorError ? err.status : 500;
    const text = err instanceof TutorError ? err.message : "The tutor could not answer — try again.";
    if (status >= 500) console.error(`[sql-tutor] ${req.user!.userId}:`, (err as Error)?.message);
    if (!streaming) return void res.status(status).json({ error: text });
    send("error", { error: text, status });
    res.end();
  }
});

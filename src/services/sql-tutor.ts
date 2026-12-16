import { prisma } from "../lib/prisma.js";
import { ai, AIStreamError } from "../lib/ai/provider.js";
import { promptFor } from "../lib/ai/prompts.js";
import { sqlProblem } from "../lib/sql-problems/index.js";
import { SQL_RUNGS, buildSqlTutorMessages, sqlGate } from "../lib/sql-tutor.js";
import { TUTOR_LIMITS, rungFor, rungOf, type TutorTurnText } from "../lib/tutor.js";
import { sqlProblemPage } from "./sql-problems.js";
import { TutorError, codeHash, noteCodeSeen, type TutorState } from "./tutor.js";
import { invalidateSkillProfile } from "./skill-profile.js";

/**
 * The tutor on a SQL problem (lib/sql-tutor.ts holds the rules) — the
 * problem tutor's service (services/tutor.ts) over a SQL problem: a thread
 * per (account, slug), answered at the rung reached, streamed through the
 * gate, stored once whole.
 *
 * It reads what the workbench already shows the reader — the statement, the
 * tables, the visible examples with their results (the page payload, cached
 * an hour by sqlProblemPage) — plus, as the rung allows, the hints, the
 * editorial and the reference query, which the Editorial tab also shows on
 * request. The hidden datasets are never generated for it.
 *
 * Never blocked: SQL problems are in no duel, daily contest or Battles round
 * (all of those draw from the coding catalogue), so `blocked` is always null
 * — the field stays because the panel is shared with the other subjects.
 * Unlimited like the other tutors; the route's burst limiter is the brake.
 */

const OUTPUT_TOKENS = 1_200;
/** The problem tutor's temperature and its reason (services/tutor.ts). */
const TEMPERATURE = 0.7;
const THREAD_SHOWN = 60;

async function pageOr404(slug: string) {
  // sqlProblem first: an unknown slug never reaches the page builder's cache.
  const page = sqlProblem(slug) ? await sqlProblemPage(slug) : null;
  if (!page) throw new TutorError("There is no SQL problem at this address.", 404);
  return page;
}

export async function sqlTutorState(userId: string, slug: string): Promise<TutorState> {
  await pageOr404(slug);
  const [engagement, rows] = await Promise.all([
    prisma.sqlEngagement.findUnique({ where: { userId_slug: { userId, slug } }, select: { tutorRung: true } }),
    prisma.sqlTutorTurn.findMany({
      where: { userId, slug },
      orderBy: { createdAt: "desc" },
      take: THREAD_SHOWN,
      select: { id: true, role: true, rung: true, content: true, createdAt: true },
    }),
  ]);
  return {
    rung: rungOf(engagement?.tutorRung ?? 0),
    turns: rows.reverse().map((r) => ({ ...r, role: r.role === "tutor" ? "tutor" : "student" })),
    blocked: null,
    available: ai.available(),
  };
}

export async function clearSqlTutor(userId: string, slug: string): Promise<void> {
  await pageOr404(slug);
  // The rows go; the rung and the help it counted stay on SqlEngagement.
  await prisma.sqlTutorTurn.deleteMany({ where: { userId, slug } });
}

/** A climb, once its answer has shown — services/tutor.ts recordClimb over SqlEngagement. */
async function recordClimb(userId: string, slug: string, rung: number, at: Date): Promise<void> {
  const help = SQL_RUNGS[rung]!.help;
  const firstHelp = help === "hints" ? { tutorHintAt: at } : help === "solution" ? { tutorSolutionAt: at } : {};
  const created = await prisma.sqlEngagement.createMany({ data: [{ userId, slug, openedAt: at, tutorRung: rung, ...firstHelp }], skipDuplicates: true });
  if (!created.count) {
    await prisma.sqlEngagement.updateMany({ where: { userId, slug, OR: [{ tutorRung: null }, { tutorRung: { lt: rung } }] }, data: { tutorRung: rung } });
    if (help === "hints") await prisma.sqlEngagement.updateMany({ where: { userId, slug, tutorHintAt: null }, data: { tutorHintAt: at } });
    if (help === "solution") await prisma.sqlEngagement.updateMany({ where: { userId, slug, tutorSolutionAt: null }, data: { tutorSolutionAt: at } });
  }
  if (help !== "none") invalidateSkillProfile(userId);
}

export interface SqlTutorAsk {
  message: string;
  /** The editor's query, when the student shares it. */
  query: string | null;
  rung: number | null;
}

/** One turn — services/tutor.ts tutorReply's contract. */
export async function sqlTutorReply(
  userId: string,
  slug: string,
  ask: SqlTutorAsk,
  onRung: (rung: number) => void,
  onToken: (text: string) => void,
): Promise<{ turnId: string; content: string; rung: number }> {
  const page = await pageOr404(slug);
  if (!ai.available()) throw new TutorError("The tutor is not available right now.", 503);

  const [engagement, recent, last] = await Promise.all([
    prisma.sqlEngagement.findUnique({ where: { userId_slug: { userId, slug } }, select: { tutorRung: true } }),
    prisma.sqlTutorTurn.findMany({ where: { userId, slug }, orderBy: { createdAt: "desc" }, take: TUTOR_LIMITS.history, select: { role: true, content: true } }),
    // The (userId, slug, submittedAt) index.
    prisma.sqlSubmission.findFirst({ where: { userId, slug }, orderBy: { submittedAt: "desc" }, select: { verdict: true, passedCases: true, totalCases: true, query: true } }),
  ]);
  const step = rungFor(rungOf(engagement?.tutorRung ?? 0), ask.rung);
  if (!step) throw new TutorError("The tutor climbs one rung at a time, and a rung once reached stays.", 400);
  const message = ask.message.trim().slice(0, TUTOR_LIMITS.message) || (step.climbed ? SQL_RUNGS[step.rung]!.ask : "");
  if (!message) throw new TutorError("Write a message first.", 400);

  const { text: system, version } = promptFor("sql-tutor");
  const shared = ask.query && ask.query.trim() ? codeHash(ask.query) : null;
  const codeChanged = noteCodeSeen(`sql:${userId}:${slug}`, shared);
  const messages = buildSqlTutorMessages(
    {
      title: page.title,
      statement: page.description,
      tables: page.tables,
      ordered: page.ordered,
      examples: page.examples,
      rung: step.rung,
      hints: page.hints,
      editorial: page.editorial.trim() ? page.editorial : null,
      solution: { query: page.solution, alternatives: page.alternatives },
      query: ask.query,
      lastSubmission: last
        ? { verdict: last.verdict, passed: last.passedCases, total: last.totalCases, current: shared ? codeHash(last.query) === shared : undefined }
        : null,
      codeChanged,
      history: recent.reverse().map((t): TutorTurnText => ({ role: t.role === "tutor" ? "tutor" : "student", content: t.content })),
      message,
      climbed: step.climbed,
    },
    system,
  );

  if (step.climbed) onRung(step.rung);
  const gate = sqlGate(step.rung);
  let shown = "";
  const emit = (t: string) => {
    if (!t) return;
    shown += t;
    onToken(t);
  };
  let model: string;
  try {
    ({ model } = await ai.stream(messages, { maxTokens: OUTPUT_TOKENS, temperature: TEMPERATURE, task: "tutor" }, (t) => emit(gate.push(t))));
    emit(gate.end());
  } catch (err) {
    // A climb whose answer had started to show was help seen.
    if (step.climbed && shown.trim()) await recordClimb(userId, slug, step.rung, new Date()).catch(() => {});
    if (err instanceof AIStreamError) throw new TutorError(err.status === 504 ? "The tutor took too long to answer — try again." : "The tutor could not answer just now — try again.", err.status >= 500 ? 503 : err.status);
    throw err;
  }

  const content = shown.trim();
  const now = new Date();
  // A millisecond apart so the pair always reads back in order.
  const [, row] = await prisma.$transaction([
    prisma.sqlTutorTurn.create({ data: { userId, slug, role: "student", rung: step.rung, content: message, createdAt: new Date(now.getTime() - 1) }, select: { id: true } }),
    prisma.sqlTutorTurn.create({ data: { userId, slug, role: "tutor", rung: step.rung, content, model, promptVersion: version, createdAt: now }, select: { id: true } }),
  ]);
  if (step.climbed) await recordClimb(userId, slug, step.rung, now);
  return { turnId: row.id, content, rung: step.rung };
}

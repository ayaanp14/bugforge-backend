import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { prettyLabel } from "../lib/interview-labels.js";
import {
  analyzeVoiceTranscript,
  type InterviewConfig,
} from "../services/interview-ai.js";
import {
  askingTurnCount,
  candidateWordCount,
  coalesce,
  sanitizeEvents,
  SERVER_OWNED_STATE,
  stateOf,
} from "../lib/voice-transcript.js";
import { conversationLanguage, interviewerFor } from "../lib/interviewers.js";
import { voiceDurationMinutes } from "../lib/interview-duration.js";
import { finalizeInterview, invalidateInterviewHistory } from "../services/interview-completion.js";
import { SAT_ROUND_REFUSAL, checkInterviewQuota, satRoundFits } from "../services/entitlements.js";
import { simulationCoversRound } from "../services/simulations.js";
import { voiceCredentialLimiter } from "../middleware/rate-limit.js";
import { invalidateDashboard } from "../services/dashboard.js";
import { solutionBrief } from "../lib/solution-interview.js";
import { interviewGrounding } from "../services/interview-grounding.js";
import {
  buildContext,
  realtimeProvider,
  RealtimeUnavailable,
} from "../services/realtime-interview.js";

/**
 * The spoken interview's server side.
 *
 * Note what is *not* here: the conversation. Audio goes browser-to-model over a
 * socket this process never sees, because putting Express in that path would
 * add a hop to every 20ms of speech in both directions. What is left is the
 * work that genuinely needs a server — issuing a credential that is safe to
 * hand a browser, writing down what was said as it is said, and marking the
 * round once it is over.
 *
 * Mounted alongside the written router on /api/interviews. Paths are namespaced
 * under /session/:id/voice, so the two never collide.
 */

const router = Router();

/* ── shared guard ──────────────────────────────────────────────────────── */

type Guarded = {
  session: {
    id: string;
    userId: string;
    status: string;
    mode: string;
    questionBudget: number;
    startedAt: Date | null;
    endedAt: Date | null;
    completedAt: Date | null;
    durationLimitSec: number | null;
    voiceState: unknown;
    /** The resume a Resume Deep Dive round is about, frozen at /start (lib/resume-interview). */
    resumeBrief: string | null;
    /** lib/plans credits the round was opened on (charged once sat). */
    creditCost: number | null;
    savedInterview: {
      id: string;
      /** Set when the round is a company simulation's: the run paid for it. */
      simulationRunId: string | null;
      /** Set when the round explains an accepted submission (lib/solution-interview). */
      submissionId: string | null;
      /** The resume a Resume Deep Dive setup names; the report links back to it. */
      resumeId: string | null;
      roleId: string;
      roundId: string;
      /** A company simulation's round: the brief carries the company's process (services/interview-grounding). */
      company: string | null;
      difficulty: string | null;
      experienceBand: string | null;
      interviewStyle: string | null;
      stackFocusIds: unknown;
      focusAreaIds: unknown;
    };
  };
};

const GUARD_SELECT = {
  id: true,
  userId: true,
  status: true,
  mode: true,
  questionBudget: true,
  startedAt: true,
  endedAt: true,
  completedAt: true,
  durationLimitSec: true,
  voiceState: true,
  resumeBrief: true,
  creditCost: true,
  savedInterview: {
    select: {
      id: true,
      simulationRunId: true,
      submissionId: true,
      resumeId: true,
      roleId: true,
      roundId: true,
      company: true,
      difficulty: true,
      experienceBand: true,
      interviewStyle: true,
      stackFocusIds: true,
      focusAreaIds: true,
    },
  },
} as const;

/**
 * Every voice endpoint answers the same three questions before doing anything:
 * does the session exist, does it belong to the caller, and is it actually a
 * spoken round. Getting that wrong on the token endpoint would mint a
 * credential for someone else's interview, so it is one function rather than
 * three copies.
 */
/** How long a closed round still takes the leaving tab's last event flush. */
const CLOSED_EVENT_GRACE_MS = 5 * 60_000;

async function guard(
  sessionId: string,
  userId: string,
): Promise<{ ok: true; data: Guarded["session"] } | { ok: false; status: number; error: string }> {
  const session = await prisma.mockInterviewSession.findUnique({
    where: { id: sessionId },
    // Exactly the columns `Guarded` names, no more. This runs in front of
    // every voice endpoint — including /events, which the browser posts on a
    // timer for the whole round — and an `include` pulled the session's
    // summary (Text), its five report Json columns and the whole template on
    // each one, to read a handful of scalars.
    select: GUARD_SELECT,
  });

  if (!session) return { ok: false, status: 404, error: "Session not found" };
  if (session.userId !== userId) {
    return { ok: false, status: 403, error: "You do not have permission to use this session" };
  }
  if (session.mode !== "voice") {
    return { ok: false, status: 400, error: "This session is not a voice interview" };
  }
  return { ok: true, data: session as unknown as Guarded["session"] };
}

function configFrom(template: Guarded["session"]["savedInterview"], resume: string | null = null): InterviewConfig {
  return {
    resume,
    company: template.company,
    roleId: template.roleId,
    roundId: template.roundId,
    difficulty: template.difficulty ?? "medium",
    experienceBand: template.experienceBand ?? "mid",
    interviewStyle: template.interviewStyle ?? "balanced",
    stackFocusIds: (template.stackFocusIds as string[] | null) ?? [],
    focusAreaIds: (template.focusAreaIds as string[] | null) ?? [],
  };
}

/**
 * The stack's language, mirroring the written round's mapping — but null, not
 * "JavaScript", when no stack was chosen. The written round needs a default
 * because its editor has to open in something; the spoken round has no editor,
 * and a default here told the interviewer that a Cloud Analyst's round was in
 * JavaScript.
 */
const STACK_LANGUAGE: Record<string, string> = {
  "react-next": "TypeScript",
  mern: "JavaScript",
  "node-express": "JavaScript",
  "java-spring": "Java",
  "python-django": "Python",
  "sql-analytics": "SQL",
  testing: "JavaScript",
  "cloud-devops": "YAML",
  mobile: "TypeScript",
  "ml-data": "Python",
  security: "JavaScript",
};

function languageFor(config: InterviewConfig): string | null {
  for (const id of config.stackFocusIds) {
    if (STACK_LANGUAGE[id]) return STACK_LANGUAGE[id];
  }
  return null;
}

/**
 * Rounds started before the round length was configurable have no limit stored.
 * They get the default rather than an unbounded interview.
 */
const DEFAULT_LIMIT_SEC = voiceDurationMinutes(undefined) * 60;

/**
 * The topic list the interviewer is briefed on — stacks first, then focus.
 * Empty when nothing was chosen: the brief then derives the topics from the
 * role. It used to fall back to the round's own name, which as a "topic" told
 * the model nothing except "technical", and "technical" it read as "code".
 */
function topicsFor(config: InterviewConfig) {
  const topics = [...config.stackFocusIds, ...config.focusAreaIds].map(prettyLabel);
  return [...new Set(topics)];
}

/* ── bootstrap ─────────────────────────────────────────────────────────── */

/**
 * The accepted submission an "explain your solution" round is about — the
 * caller's own and accepted, checked on every read (lib/solution-interview),
 * since the setup row only names it. Null for any other round.
 */
function solvedSubmission(submissionId: string | null, userId: string) {
  if (!submissionId) return Promise.resolve(null);
  return prisma.submission.findFirst({
    where: { id: submissionId, userId, verdict: "ACCEPTED" },
    select: { code: true, language: true, problem: { select: { title: true, slug: true, difficulty: true, description: true } } },
  });
}

/**
 * @route   GET /api/interviews/session/:sessionId/voice
 * @desc    Everything the voice screen needs to render before it connects
 * @access  Private
 */
router.get("/session/:sessionId/voice", requireAuth, async (req: any, res) => {
  try {
    const check = await guard(req.params.sessionId, req.user.userId);
    if (!check.ok) return res.status(check.status).json({ error: check.error });

    const session = check.data;
    const config = configFrom(session.savedInterview, session.resumeBrief);
    const state = stateOf(session.voiceState);

    // A reload mid-interview should not lose what has already been said.
    // The high-water mark is taken over *every* event type: lifecycle rows
    // (question_started, connection_lost, …) consume sequence numbers too,
    // and computing it from the transcript alone handed a resumed client
    // numbers already taken — its new lines then hit the unique constraint
    // and `skipDuplicates` silently dropped them.
    const [events, highWater, solved] = await Promise.all([
      prisma.interviewEvent.findMany({
        where: { sessionId: session.id, type: "transcript" },
        orderBy: { sequence: "asc" },
        select: { sequence: true, speaker: true, text: true, questionNumber: true },
      }),
      prisma.interviewEvent.aggregate({ where: { sessionId: session.id }, _max: { sequence: true } }),
      solvedSubmission(session.savedInterview.submissionId, req.user.userId),
    ]);

    res.json({
      session: {
        id: session.id,
        status: session.status,
        mode: session.mode,
        questionBudget: session.questionBudget,
        startedAt: session.startedAt,
        durationLimitSec: session.durationLimitSec ?? DEFAULT_LIMIT_SEC,
      },
      // The frozen resume brief stays server-side; which resume it was is enough for the page.
      setup: { ...config, resume: undefined, resumeId: session.savedInterview.resumeId },
      language: languageFor(config),
      topics: topicsFor(config),
      state,
      /** Who runs the round (null: started before there was a choice) and the language it opens in. */
      interviewer: interviewerFor(state.interviewer)?.id ?? null,
      conversationLanguage: conversationLanguage(state.language),
      transcript: events,
      /**
       * An "explain your solution" round's problem and the candidate's own
       * accepted code, which the room shows beside the call (the owner,
       * 2026-11-03: the candidate needs it in front of them to answer). The
       * interviewer reads the same code (the credential route). Null otherwise.
       */
      solution: solved
        ? { title: solved.problem.title, slug: solved.problem.slug, difficulty: solved.problem.difficulty, language: solved.language, code: solved.code }
        : null,
      /** Where a resumed client must continue counting from. */
      nextSequence: (highWater._max.sequence ?? 0) + 1,
      /** Seconds already burned, so a resumed round does not restart the clock. */
      elapsedSec: session.startedAt
        ? Math.max(0, Math.round((Date.now() - session.startedAt.getTime()) / 1000))
        : 0,
    });
  } catch (error: any) {
    console.error("[voice] bootstrap failed:", error?.message);
    res.status(500).json({ error: "Failed to load the voice interview" });
  }
});

/* ── credentials ───────────────────────────────────────────────────────── */

/**
 * @route   POST /api/interviews/session/:sessionId/voice/session
 * @desc    Mint a short-lived credential for the browser's realtime socket
 * @access  Private
 *
 * Called once to connect and again on every reconnect — tokens are single-use
 * by design, so a resumed session needs a fresh one.
 */
router.post("/session/:sessionId/voice/session", requireAuth, voiceCredentialLimiter, async (req: any, res) => {
  // Set once this request has stamped the round's start (below), so a failure
  // after it can take the stamp back.
  let claimedStart = false;
  try {
    const check = await guard(req.params.sessionId, req.user.userId);
    if (!check.ok) return res.status(check.status).json({ error: check.error });

    const session = check.data;
    if (session.status !== "started") {
      return res.status(409).json({ error: "This interview has already been closed" });
    }
    // The clock is the server's too. The client stops itself when its own
    // count runs out, but a session reopened after the budget had elapsed
    // could still mint a credential and keep talking for free.
    const limitSec = session.durationLimitSec ?? DEFAULT_LIMIT_SEC;
    if (session.startedAt && Date.now() - session.startedAt.getTime() > (limitSec + 120) * 1000) {
      return res.status(409).json({ error: "This interview's time is up. End it to get your report.", expired: true });
    }

    const provider = realtimeProvider();
    if (!provider.isConfigured()) {
      return res.status(503).json({ error: "Voice interviews are not available on this deployment" });
    }

    // The first connect is when a spoken round counts as sat (entitlements
    // SAT_ROUND) and so when it is charged: the allowance is asked again here,
    // not only at /start, and before the credential — a refusal costs the
    // model nothing. Stamp, then count with the stamp in (satRoundFits), and
    // take the stamp back if the round does not fit. `onCredit` is decided
    // now too, so the round spends whichever allowance it is actually sat on.
    if (!session.startedAt) {
      // A round of a company simulation is the run's; one opened on credits
      // was priced at /start and is charged by satRoundFits once stamped.
      const simulation = session.savedInterview.simulationRunId
        ? await simulationCoversRound(req.user.userId, session.savedInterview.id, session.id)
        : false;
      const quota =
        session.creditCost === null
          ? await checkInterviewQuota(req.user.userId, req.user.email, "voice", { simulation })
          : { denial: null, onCredit: false };
      if (quota.denial) return res.status(402).json(quota.denial);
      const stamp = await prisma.mockInterviewSession.updateMany({
        where: { id: session.id, startedAt: null },
        data: { startedAt: new Date(), onCredit: quota.onCredit },
      });
      claimedStart = stamp.count === 1;
      if (
        claimedStart &&
        // Asked again with the stamp in: two rounds of one setup racing for
        // its one free sitting both see the other and both pay as usual.
        !(await satRoundFits(req.user.userId, req.user.email, {
          id: session.id,
          mode: "voice",
          onCredit: quota.onCredit,
          creditCost: session.creditCost,
          simulation: simulation && (await simulationCoversRound(req.user.userId, session.savedInterview.id, session.id)),
        }))
      ) {
        await prisma.mockInterviewSession.updateMany({ where: { id: session.id }, data: { startedAt: null } });
        return res.status(402).json(SAT_ROUND_REFUSAL);
      }
      // Now sat: the dashboard's plan ticks "Do a mock interview" from it (services/onboarding-plan).
      if (claimedStart) invalidateDashboard(req.user.userId);
    }

    const config = configFrom(session.savedInterview, session.resumeBrief);
    const state = stateOf(session.voiceState);

    // Questions already asked, so a reconnect does not re-ask them. Only the
    // interviewer's own lines: what the candidate said is context the model
    // rebuilds from its resumption handle, and repeating it here would be the
    // "send the whole transcript every time" cost PHASE 17 rules out.
    // Independent reads, one round trip: this runs on every connect and
    // every reconnect, when the candidate is waiting to hear a voice.
    const submissionId = session.savedInterview.submissionId;
    const [asked, user, solved, grounding] = await Promise.all([
      prisma.interviewEvent.findMany({
        where: { sessionId: session.id, type: "question_started" },
        orderBy: { sequence: "asc" },
        select: { text: true },
        take: 20,
      }),
      prisma.user.findUnique({
        where: { id: req.user.userId },
        select: { name: true },
      }),
      // An "explain your solution" round briefs on the submission it was made
      // for — the candidate's own, and only an accepted one (both checked
      // again here, not only at /explain, since the setup row is the client's
      // to point at).
      solvedSubmission(submissionId, req.user.userId),
      interviewGrounding(config.company, config.roundId),
    ]);

    const credential = await provider.createCredential(
      buildContext({
        config,
        durationMinutes: Math.round((session.durationLimitSec ?? DEFAULT_LIMIT_SEC) / 60),
        language: languageFor(config),
        roleLabel: prettyLabel(config.roleId),
        roundLabel: prettyLabel(config.roundId),
        topics: topicsFor(config),
        askedSoFar: asked.map((a) => a.text ?? "").filter(Boolean),
        currentQuestion: state.currentQuestion,
        candidateName: user?.name ?? null,
        interviewer: interviewerFor(state.interviewer),
        openingLanguage: conversationLanguage(state.language),
        grounding,
        solution: solved
          ? solutionBrief({
              title: solved.problem.title,
              difficulty: solved.problem.difficulty,
              statement: solved.problem.description,
              language: solved.language,
              code: solved.code,
            })
          : null,
      }),
      // Resuming picks the conversation back up inside the model rather than
      // starting a second interview with the same candidate.
      typeof req.body?.resume === "boolean" && req.body.resume ? state.resumeHandle : null,
    );

    // The clock started with the stamp above, which is also the charge.

    res.json({
      provider: credential.provider,
      model: credential.model,
      url: credential.url,
      setup: credential.setup,
      expiresAt: credential.expiresAt,
    });
  } catch (error: any) {
    // No credential, no round: a first connect that failed after its stamp
    // takes the stamp back, or a provider outage would spend the slot.
    if (claimedStart) {
      await prisma.mockInterviewSession
        .updateMany({ where: { id: req.params.sessionId, startedAt: { not: null } }, data: { startedAt: null } })
        .catch((err: unknown) => console.error("[voice] could not undo the start stamp:", (err as Error)?.message));
    }
    if (error instanceof RealtimeUnavailable) {
      return res.status(503).json({ error: error.message });
    }
    console.error("[voice] token mint failed:", error?.message);
    res.status(500).json({ error: "Could not start the voice session" });
  }
});

/* ── incremental persistence ───────────────────────────────────────────── */

/**
 * @route   POST /api/interviews/session/:sessionId/voice/events
 * @desc    Append transcript lines and lifecycle events as they happen
 * @access  Private
 *
 * The client batches on a short timer and posts without awaiting — audio must
 * never wait on a database write. Sequence numbers come from the client, which
 * is the only party that knows the true order of things it observed, and the
 * unique constraint makes a retried batch idempotent rather than duplicated.
 */
router.post("/session/:sessionId/voice/events", requireAuth, async (req: any, res) => {
  try {
    const check = await guard(req.params.sessionId, req.user.userId);
    if (!check.ok) return res.status(check.status).json({ error: check.error });

    const session = check.data;
    // A closed round stays writable only for the last flush a leaving tab
    // sends (keepalive, after End). Before, a finished round took batches
    // for ever and an account could grow InterviewEvent without bound.
    const closedAt = session.endedAt ?? session.completedAt;
    if (session.status !== "started" && (!closedAt || Date.now() - closedAt.getTime() > CLOSED_EVENT_GRACE_MS)) {
      return res.status(409).json({ error: "This interview was already closed" });
    }
    const rows = sanitizeEvents(req.body?.events).map((event) => ({
      ...event,
      sessionId: session.id,
      // Prisma types Json input as its own union; the sanitiser has already
      // guaranteed this is a plain object.
      metadata: event.metadata as object,
    }));

    if (rows.length === 0) return res.json({ success: true, written: 0 });

    // skipDuplicates makes a resent batch a no-op. Without it a flaky network
    // turns one retry into a doubled turn in the transcript, which then scores
    // as if the candidate said everything twice.
    // The state rides along on the same request rather than costing another
    // — and in the same wave as the events, not after them. They are different
    // tables and neither reads the other, so awaiting them in turn spent a
    // round trip for nothing on an endpoint the browser posts on a timer for
    // the whole round.
    //
    // The interviewer and language were fixed by /start. The client never
    // reports them, and a report that did would re-voice the round on its
    // next reconnect, so they are dropped rather than merged.
    const reported =
      req.body?.state && typeof req.body.state === "object" && !Array.isArray(req.body.state)
        ? Object.fromEntries(
            Object.entries(req.body.state as Record<string, unknown>).filter(
              ([key]) => !(SERVER_OWNED_STATE as readonly string[]).includes(key),
            ),
          )
        : null;
    const stateWrite =
      reported
        ? prisma.mockInterviewSession.update({
            where: { id: session.id },
            data: { voiceState: { ...stateOf(session.voiceState), ...reported } as object },
            // Nothing reads this back, and without a select the update returns
            // the whole session — voiceState, summary, every report column —
            // on an endpoint posted on a timer for the length of the round.
            select: { id: true },
          })
        : null;

    const [written] = await Promise.all([
      prisma.interviewEvent.createMany({ data: rows, skipDuplicates: true }),
      stateWrite,
    ]);

    res.json({ success: true, written: written.count });
  } catch (error: any) {
    console.error("[voice] event write failed:", error?.message);
    res.status(500).json({ error: "Failed to record interview events" });
  }
});

/* ── completion ────────────────────────────────────────────────────────── */

/** Enough of a conversation to be worth scoring at all. */
const MIN_CANDIDATE_WORDS = 12;

/**
 * @route   POST /api/interviews/session/:sessionId/voice/complete
 * @desc    Close a spoken round: derive question rows, score, write the report
 * @access  Private
 */
router.post("/session/:sessionId/voice/complete", requireAuth, async (req: any, res) => {
  const { sessionId } = req.params;

  try {
    const check = await guard(sessionId, req.user.userId);
    if (!check.ok) return res.status(check.status).json({ error: check.error });

    const session = check.data;

    if (session.status === "completed") {
      return res.json({ success: true, alreadyCompleted: true });
    }
    if (session.status !== "started") {
      return res.status(409).json({ error: "This interview was already closed" });
    }

    // Anything the client managed to flush on its way out is already written;
    // this is simply the last read of it.
    const events = await prisma.interviewEvent.findMany({
      where: { sessionId: session.id, type: "transcript" },
      orderBy: { sequence: "asc" },
      select: { speaker: true, text: true },
    });

    const lines = coalesce(events);
    const spokenWords = candidateWordCount(lines);

    const endedAt = new Date();
    const durationSec = session.startedAt
      ? Math.max(0, Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000))
      : null;

    // Connected, said nothing, left. There is nothing to score and no report
    // worth writing, so it closes the same way an abandoned written round does.
    //
    // Never connected (no `startedAt`) closes the same way, whatever the
    // transcript says: the stamp at /voice/session is where a spoken round
    // passes the allowance (satRoundFits), and the transcript is the
    // client's to write — scoring one here let rounds opened ahead on one
    // free slot all be "sat" and reported without ever being counted.
    if (!session.startedAt || spokenWords < MIN_CANDIDATE_WORDS) {
      const abandoned = await prisma.mockInterviewSession.update({
        where: { id: session.id },
        data: { status: "abandoned", completedAt: endedAt, endedAt, durationSec },
      });
      invalidateInterviewHistory(session.userId);
      return res.json({ success: true, abandoned: true, session: abandoned });
    }

    const config = configFrom(session.savedInterview, session.resumeBrief);

    // Not `session.questionBudget`: on a spoken round that is the placeholder
    // from /start (four for ten minutes), and handing it to the breakdown as
    // the interview's question count had a forty-turn round scored as four
    // rows. The transcript is the only thing that knows how many were asked.
    const { questions, usage } = await analyzeVoiceTranscript(config, lines, askingTurnCount(lines));

    // Enough was said to score (the word count above passed) and yet the
    // analysis found no questions: that is the model failing, not the
    // candidate walking out. Filing it as abandoned threw away a real round
    // for good; the session stays open and the candidate is asked to try
    // closing it again.
    if (questions.length === 0) {
      console.error(`[voice] analysis returned no questions for session ${session.id} (${spokenWords} candidate words)`);
      return res.status(503).json({
        error: "Your interview could not be scored right now. Nothing is lost — try ending it again in a moment.",
        retryable: true,
      });
    }

    // The rows the rest of the product already knows how to read. Written after
    // the fact, but shaped exactly like the ones a typed round writes as it goes.
    //
    // One statement, not one per question. This was a $transaction of N upserts,
    // which is N sequential round trips to a database ~500ms away: a thirteen
    // question breakdown spent 5806ms inside a transaction Prisma expires at
    // 5000ms, and the rollback could not run on the expired transaction either
    // (P2028), so a single row survived and the round was stranded "started"
    // with a torn write behind it. It only ever passed locally because a
    // localhost database answers in well under a millisecond.
    //
    // Any rows here belong to an attempt that failed — a round that succeeded
    // returned at the `completed` check above — and the breakdown is a model
    // call, so a retry produces different questions. Keeping the survivors of
    // the last attempt would score a report against two different breakdowns
    // spliced together, so the slate is cleared first. One extra round trip.
    await prisma.mockInterviewQuestion.deleteMany({ where: { sessionId: session.id } });

    // `skipDuplicates` keeps exactly the old semantics — the upserts declared
    // `update: {}`, so an existing row was already left untouched — and makes a
    // retry after a partial write safe. One INSERT is atomic on its own, so the
    // transaction wrapper is not replaced by anything.
    await prisma.mockInterviewQuestion.createMany({
      data: questions.map((q, index) => ({
        sessionId: session.id,
        orderIndex: index,
        questionText: q.question,
        followUps: q.followUps,
        userAnswer: q.answer,
        topic: q.topic,
        difficulty: q.difficulty,
        focusArea: q.focusArea,
        expectedSkills: q.expectedSkills,
        evaluationScore: q.score,
        verdict: q.verdict,
        feedback: q.feedback,
        missed: q.missed,
        status: "evaluated",
      })),
      skipDuplicates: true,
    });

    const stored = await prisma.mockInterviewQuestion.findMany({
      where: { sessionId: session.id, status: "evaluated" },
      orderBy: { orderIndex: "asc" },
    });

    const completed = await finalizeInterview(
      // The budget becomes the count that actually fitted in the time. A spoken
      // round never had a target to miss, so a report reading "6 of 8" would be
      // describing a shortfall that does not exist.
      { id: session.id, userId: session.userId, questionBudget: stored.length },
      config,
      stored,
      usage,
      { endedAt, durationSec, questionBudget: stored.length },
    );

    res.json({
      success: true,
      session: { id: completed.id, status: completed.status, overallScore: completed.overallScore },
      questionsScored: stored.length,
    });
  } catch (error: any) {
    // The message alone was not enough to diagnose this from Railway logs: a
    // failure here can come from the breakdown call, the question write or the
    // report call, and they read alike. The session id is what makes the row
    // findable afterwards, and Prisma's `code` separates a database problem
    // (P1001/P2024 — this shared host aborts connections constantly) from a
    // model one.
    console.error(
      `[voice] completion failed for ${sessionId}:`,
      JSON.stringify({
        name: error?.name,
        code: error?.code,
        message: error?.message,
        stack: String(error?.stack ?? "").split("\n").slice(0, 4).join(" | "),
      }),
    );
    res.status(500).json({ error: "Failed to close the voice interview" });
  }
});

export default router;

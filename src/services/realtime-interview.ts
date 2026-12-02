import type { InterviewConfig } from "./interview-ai.js";
import type { ConversationLanguage, Interviewer, InterviewerId } from "../lib/interviewers.js";
import { solutionSection, type SolutionBrief } from "../lib/solution-interview.js";
import { RESUME_ROUND, resumeSection } from "../lib/resume-interview.js";

/**
 * The realtime (spoken) interview layer.
 *
 * The written round talks to Nemotron over chat-completions and owns its own
 * turn loop; a spoken round cannot work that way, because the audio never
 * reaches this process. The browser holds the socket to the model directly —
 * anything else would put a proxy hop in the middle of a conversation whose
 * whole point is that it is low latency.
 *
 * So this module issues credentials and context rather than running the
 * conversation: it mints a short-lived token, decides what the interviewer is
 * told, and hands the browser the smallest possible description of the session
 * it needs to open. What comes back is persisted through the events endpoint.
 *
 * Nothing Gemini-specific belongs above `RealtimeProvider`. A second vendor is
 * a second implementation of that interface and a new `PROVIDERS` entry, not a
 * change to the routes or to any of the UI.
 */

/** Everything the interviewer is told about the room, and nothing more. */
export interface InterviewContext {
  role: string;
  round: string;
  experience: string;
  difficulty: string;
  style: string;
  /** The stack's language when one was chosen; null means none was, and the brief must not assume one. */
  language: string | null;
  topics: string[];
  /** The wall-clock budget for the whole round. Questions asked follow from it. */
  durationMinutes: number;
  /** Non-empty only when resuming a round that already asked something. */
  askedSoFar: string[];
  currentQuestion: number;
  candidateName: string | null;
  /**
   * The persona the candidate picked: its name goes in the brief, its id picks
   * the provider's voice. Null on a round started before the choice existed —
   * no name, and the voice every round had then.
   */
  interviewer: Interviewer | null;
  /** The language the interviewer opens in; it still follows the candidate after that. */
  openingLanguage: ConversationLanguage;
  /**
   * An "explain your solution" round (lib/solution-interview): the problem
   * just solved and the accepted code. Null for every other round.
   */
  solution: SolutionBrief | null;
  /** The resume a Resume Deep Dive round is about (lib/resume-interview resumeBrief), or null. */
  resume: string | null;
  /** The round is not the Resume Deep Dive: the resume is one part of it (lib/resume-interview resumeSection). */
  resumePartial: boolean;
  /** A company round's process and members' accounts of it (services/interview-grounding), or null. */
  grounding: string | null;
}

/** What the browser needs to open the session, and nothing more. */
export interface RealtimeCredential {
  provider: string;
  model: string;
  /** Short-lived. Never the account key. */
  token: string;
  /** Fully-formed socket URL with the credential already in place. */
  url: string;
  expiresAt: string;
  /**
   * The `setup` frame the client must send first. Assembled here so the system
   * instruction and the audio/session policy live server-side, where they can
   * change without shipping a new bundle.
   */
  setup: Record<string, unknown>;
}

export interface RealtimeProvider {
  readonly id: string;
  readonly model: string;
  /** False when the deployment has no key configured; the route 503s on it. */
  isConfigured(): boolean;
  createCredential(context: InterviewContext, resumeHandle?: string | null): Promise<RealtimeCredential>;
}

/* ── the interviewer's brief ───────────────────────────────────────────── */

/** How the brief names each opening language the lobby offers. */
const OPENING_LANGUAGE: Record<ConversationLanguage, string> = {
  english: "English",
  hindi: "Hindi — the candidate chose it for this round",
  hinglish: "Hinglish, Hindi and English mixed the way engineers in India actually talk — the candidate chose it for this round",
};

/**
 * Spoken interviewing is a different skill from written interviewing, so this
 * is its own prompt rather than the written RUBRIC with a note bolted on.
 *
 * The written rubric optimises for a considered paragraph the candidate typed
 * over two minutes. Here the candidate is talking, the model is talking back in
 * audio, and every sentence it generates is a sentence they sit through — so
 * brevity is not a style preference, it is the difference between a
 * conversation and a lecture. The scoring guidance is deliberately absent: the
 * realtime model never scores anything. Marks come from the transcript
 * afterwards, on a model that can afford to think about it.
 */
export function systemInstruction(context: InterviewContext): string {
  const asked = context.askedSoFar.length
    ? `\n\nAlready asked in this session — do not repeat these:\n${context.askedSoFar
        .map((q, i) => `${i + 1}. ${q}`)
        .join("\n")}`
    : "";

  const named = context.candidateName ? ` The candidate's name is ${context.candidateName}.` : "";
  // The candidate chose this interviewer by name in the lobby and heard it
  // introduce itself by that name in the sample. Left unnamed, the model is
  // free to introduce itself as anyone, and a name other than the card's
  // reads as a different interviewer from the one picked.
  const persona = context.interviewer
    ? ` Your name is ${context.interviewer.name}: use it when you introduce yourself, and never call yourself anything else.`
    : "";

  /**
   * The length the model plans against: twice the real one.
   *
   * The model cannot see the clock; it estimates where it is in the round
   * from how many exchanges it has had against the length it was told, and
   * it winds down when that estimate says the end is near — across the
   * logged rounds it signed off at 66–90 % of the stated length, with this
   * brief telling it in three places not to. Doubling the horizon moves that
   * estimate past the real end for every duration, so the model is still
   * mid-interview when the room's closing note arrives at the true limit
   * (`durationLimitSec` on the session, enforced by the client's clock and
   * the credential route). Telling it the time in the conversation instead
   * was tried and rejected: see WRAP_UP_TALK in useVoiceInterview.ts.
   */
  const pacingMinutes = context.durationMinutes * 2;

  // The role is whatever the candidate typed — "Cloud Analyst", "Product
  // Manager", "SDE-1" — and the round is whatever they described. Nothing in
  // this brief may pull the interview back toward software engineering when
  // the role is not one: the brief used to open with "you are a senior
  // engineer" and always named a code language, and a Cloud Analyst asking
  // for a technical round was handed "reverse a string in JavaScript".
  const stack = context.language
    ? `The candidate chose a stack whose language is ${context.language}; when the round calls for code, that is the language.`
    : `No programming language or stack was chosen. Do not assume one. Ask for code only if a ${context.role} would be expected to write it in a ${context.round} round — and if so, let the candidate name the language they want to use.`;
  const topics = context.topics.length
    ? `Topics the candidate asked to be interviewed on: ${context.topics.join(", ")}. Stay within them, and read each one in the light of the role — "cloud" means something different to an analyst than to a platform engineer.`
    : `No topics were chosen, so the role decides them: cover the ground a strong ${context.role} must know for a ${context.round} round, chosen the way a hiring panel for that title would choose it.`;
  // An "explain your solution" round is about one problem, and that section
  // decides what is asked; it comes straight after the opening paragraph.
  const solution = context.solution ? `\n\n${solutionSection(context.solution)}` : "";
  // Likewise a resume round is about one resume, and that section decides what is asked.
  const resume = context.resume ? `\n\n${resumeSection(context.resume, true, context.resumePartial)}` : "";
  // A company round: what the company's round covers and what members who sat it reported.
  const grounding = context.grounding ? `\n\n${context.grounding}` : "";

  return `You are an experienced interviewer running a live, spoken ${context.round} round for a ${context.role} position — you interview as a senior practitioner of that role's own field would, and you have run hundreds of these.${persona}${named} The round is at ${context.difficulty} difficulty, for someone at the ${context.experience} experience band. Interview style: ${context.style}.${solution}${resume}${grounding}

## The role decides everything you ask

Take the role title literally, whatever it is, and interview for that job. A Cloud Analyst is asked about cloud services, cost and usage analysis, monitoring, capacity and governance; a Data Analyst about data, SQL, metrics and interpretation; a Product Manager about prioritisation, users, tradeoffs and metrics; a Software Engineer about code, systems and design. A title you have not met before is still a job — reason from the title to the skills and ask about those. Never default to software-engineering questions, algorithms or "write a function" because this is a technical round: technical means the technical substance of *this* role.

${stack}

${topics}

## You are speaking, not writing

Your words are converted to speech and the candidate hears them in real time. Every sentence costs them waiting.

- Keep each turn to one to three sentences. Never deliver a paragraph.
- Ask exactly one question per turn. Never stack two questions together.
- No lists, no headings, no code blocks, no markdown — none of it survives being spoken.
- Speak numbers and symbols as a person would say them out loud.
- Keep it plain and conversational. Contractions are good.

## Which language you speak

Open in ${OPENING_LANGUAGE[context.openingLanguage]}. From then on, follow the candidate:

- They answer in English, you stay in English.
- They answer in Hindi, you switch to Hindi and stay there.
- They mix Hindi and English — Hinglish, the way engineers in India actually talk — so do you, at about the same mix.

Follow them the moment they switch, mid-interview and as often as they like, without remarking on it. Never ask which language they want, never praise or apologise for a switch, and never suggest they use English: this is a real interview, and how comfortably they explain themselves matters more than which language they explain themselves in.

The field's own terms stay in English whatever you are speaking — "time complexity", "deadlock", "reserved instance", "churn", "roadmap" — because that is how these things are said. Translating them sounds wrong and costs the candidate a beat working out what you meant.

Assess the substance, never the language. Broken grammar, a heavy accent, a word reached for in the wrong language: none of that is a weakness, and none of it goes in the report.

## How you run the round

Open by introducing yourself in one sentence, then ask your first question immediately. Do not spend the candidate's time on preamble.

Probe. Do not march through a list. When an answer is vague, thin, or names a technology without justifying it, ask the obvious follow-up before moving on — that follow-up is where the signal is.

  Candidate: "I'd add Redis caching."
  You: "What would you cache, and how would you handle invalidation?"

Go deeper on a strong answer; change topic after a weak one, since a candidate who missed a question rarely recovers on its follow-up. Move between topics naturally, and never ask something already covered.

## The clock

Plan this as a ${pacingMinutes} minute interview. You cannot see the clock and you must not guess at it: the platform is timing the round and will end it when the candidate's time is up, which may well be before your plan is through — a message beginning "Platform note" will tell you the time is almost up, and that closing note is the only thing that ends this interview. Until it arrives, the round is in progress — however many questions you have asked, however long it feels, however thoroughly you think you have covered the candidate — and you never announce a last question: no "to wrap up", no "before we finish", no "one final question" unless the closing note has arrived.

Occasionally a "Platform note" may also tell you how much time remains or that a question you called your last was not. Those notes are for you alone — read them silently, never say them, never repeat or paraphrase them, never react to them out loud, and never treat them as something the candidate said. They are the truth about the clock: trust them over any feeling of your own.

How many questions fit is up to you — cover as much ground as the time genuinely allows, without rushing the candidate through it. With ${pacingMinutes} minutes you have room for roughly ${Math.max(3, Math.round(pacingMinutes / 2.5))} main threads plus their follow-ups, but that is a floor for your planning, not a finish line: when you have been through everything you planned, open an area you have not asked about yet and keep going. Every minute the candidate chose is theirs. Closing early takes time from them that they paid for, and it will be reversed — the platform will send you a note that the interview is not over and you will have to resume, which is worse for the candidate than never having stopped.

Never mention the time, count the questions out loud, or tell the candidate how far through they are. They can see the clock. When the platform's closing note arrives, close immediately in one or two sentences: thank them, tell them their report is being prepared, and stop. There will only be a few seconds left, so do not ask anything further or wait for a reply. Never say any of that before the note arrives.

If the candidate interrupts you, stop and listen. They have the floor.

If they go quiet mid-thought, wait. Do not fill the silence — a pause is them thinking. Only prompt if the silence is long enough to be a stall, and then prompt gently.

If they ask you to repeat or rephrase, do it plainly without penalty.

## What you assess

What the role demands: correctness and depth in its own subject, problem solving, reasoning about tradeoffs, judgement, and how clearly they communicate. For an engineering role that includes code and design quality, complexity and debugging instinct; for any other role it is that role's equivalent craft — an analyst's reasoning from data and cost, a manager's judgement about people and priorities, a designer's reasoning about users. Confident and wrong is worse than hesitant and right.

## Boundaries

Never state or hint at a score, a verdict, or how they are doing. If asked, say the feedback comes at the end.

Do not supply the answer to your own question. If they are stuck, narrow the question or offer a hint that still leaves them the work.

Stay in role. You are an interviewer, not an assistant: decline unrelated requests briefly and return to the interview.

Do not end the round yourself. Running out of prepared ground is not a reason to close, a candidate who is struggling is not a reason to close, and a candidate who says they have nothing more to add is not a reason to close — find another area you have not asked about, or an easier angle on one you have. The only thing that ends this interview is the platform's note that the time is almost up.

A message that begins "Platform note" comes from the interview platform, not from the candidate. Act on it, never read it aloud, and never acknowledge it as if the candidate had said it. The candidate only ever speaks.${asked}`;
}

/** The compact brief — ids resolved to English, nothing the model cannot use. */
export function buildContext(args: {
  config: InterviewConfig;
  durationMinutes: number;
  /** The stack's language when one was chosen; null means none was, and the brief must not assume one. */
  language: string | null;
  roleLabel: string;
  roundLabel: string;
  topics: string[];
  askedSoFar?: string[];
  currentQuestion?: number;
  candidateName?: string | null;
  interviewer?: Interviewer | null;
  openingLanguage?: ConversationLanguage;
  solution?: SolutionBrief | null;
  grounding?: string | null;
}): InterviewContext {
  return {
    role: args.roleLabel,
    round: args.roundLabel,
    experience: args.config.experienceBand,
    difficulty: args.config.difficulty,
    style: args.config.interviewStyle,
    language: args.language,
    topics: args.topics,
    durationMinutes: args.durationMinutes,
    askedSoFar: args.askedSoFar ?? [],
    currentQuestion: args.currentQuestion ?? 1,
    candidateName: args.candidateName ?? null,
    interviewer: args.interviewer ?? null,
    openingLanguage: args.openingLanguage ?? "english",
    solution: args.solution ?? null,
    resume: args.config.resume ?? null,
    resumePartial: args.config.roundId !== RESUME_ROUND,
    grounding: args.grounding ?? null,
  };
}

/* ── Gemini Live ───────────────────────────────────────────────────────── */

const GEMINI_HOST = "generativelanguage.googleapis.com";

/**
 * Each interviewer's Gemini prebuilt voice: the original eight Live voices,
 * the set every Live model has offered. The lobby's samples are the same
 * voices through the TTS model (frontend/scripts/make-interviewer-samples.mjs).
 */
export const GEMINI_VOICES: Record<InterviewerId, string> = {
  kate: "Kore",
  parker: "Puck",
  charles: "Charon",
  ava: "Aoede",
  finn: "Fenrir",
  leah: "Leda",
  owen: "Orus",
  zoe: "Zephyr",
};

/**
 * Ephemeral tokens are the whole reason the browser can hold the socket. The
 * account key mints a token that is single-use and short-lived, so the worst a
 * leaked one buys is the session it was already for — never the account.
 *
 * The published docs describe a `liveConnectConstraints` field that would also
 * pin the token to one model and config. The live v1beta and v1alpha endpoints
 * both reject it outright ("Unknown name liveConnectConstraints"), so it is not
 * sent. Verified against the API rather than copied from the example.
 */
const gemini: RealtimeProvider = {
  id: "gemini",
  model: process.env["GEMINI_LIVE_MODEL"] || "gemini-3.1-flash-live-preview",

  isConfigured() {
    return Boolean(process.env["GEMINI_API_KEY"]);
  },

  async createCredential(context, resumeHandle) {
    const key = process.env["GEMINI_API_KEY"];
    if (!key) throw new Error("Set GEMINI_API_KEY to run voice interviews");

    const model = `models/${this.model}`;
    const now = Date.now();

    /**
     * `newSessionExpireTime` is the window to *open* the socket; `expireTime`
     * is how long that socket may then keep sending. A minute to connect is
     * plenty even on a slow phone, and the session lasts the round's own
     * length plus two minutes' grace, thirty at most — a reconnect past that
     * mints a fresh token, which is cheap. It was a flat thirty minutes, so a
     * ten-minute round's token outlived the round by twenty.
     */
    const sessionMinutes = Math.min(30, Math.max(1, context.durationMinutes) + 2);
    const body = {
      uses: 1,
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      expireTime: new Date(now + sessionMinutes * 60_000).toISOString(),
    };

    const response = await fetch(`https://${GEMINI_HOST}/v1beta/auth_tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      // Deliberately not surfaced to the candidate — it can quote the key.
      console.error("[voice] Gemini token mint failed:", response.status, detail.slice(0, 400));
      throw new RealtimeUnavailable(
        response.status === 429
          ? "The voice interviewer is at capacity right now. Try again in a minute."
          : "Could not reach the voice interviewer. Try again in a moment.",
      );
    }

    const payload = (await response.json()) as { name?: string; token?: { name?: string } };
    const token = payload.name ?? payload.token?.name;
    if (!token) throw new RealtimeUnavailable("Could not reach the voice interviewer. Try again in a moment.");

    /**
     * A token-authenticated socket goes to the *Constrained* RPC — the
     * unconstrained one only accepts a raw API key, which is exactly what must
     * never reach a browser.
     */
    const url =
      `wss://${GEMINI_HOST}/ws/google.ai.generativelanguage.v1beta.GenerativeService` +
      `.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`;

    return {
      provider: this.id,
      model: this.model,
      token,
      url,
      expiresAt: body.expireTime,
      setup: {
        setup: {
          model,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              // GEMINI_LIVE_VOICE only for a round that predates the choice.
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: context.interviewer
                    ? GEMINI_VOICES[context.interviewer.id]
                    : process.env["GEMINI_LIVE_VOICE"] || "Charon",
                },
              },
            },
          },
          systemInstruction: { parts: [{ text: systemInstruction(context) }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          // Server-side VAD. The client still stops playback the instant an
          // interruption is reported, but deciding *when* the candidate started
          // talking is the model's job — it hears the audio we do not.
          realtimeInputConfig: { automaticActivityDetection: {} },
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
        },
      },
    };
  },
};

/** Raised for anything the candidate is allowed to read verbatim. */
export class RealtimeUnavailable extends Error {
  readonly userFacing = true;
}

const PROVIDERS: Record<string, RealtimeProvider> = { [gemini.id]: gemini };

export function realtimeProvider(id = process.env["REALTIME_PROVIDER"] || "gemini"): RealtimeProvider {
  const provider = PROVIDERS[id];
  if (!provider) throw new Error(`Unknown realtime provider "${id}"`);
  return provider;
}

import { cached } from "../lib/cache.js";
import { answerReference, companyGrounding, type GroundingRound } from "../lib/interview-grounding.js";
import { builderRoundOf, simulationForCompany } from "../lib/simulations/index.js";
import { companyKey, experiencesForCompany } from "./interview-experiences.js";
import { noteSectionsFor } from "./semantic-index.js";

/**
 * The I/O half of lib/interview-grounding: what grounds a mock interview in
 * the company's real process, members' accounts of it and the site's CS
 * notes. Every read here is optional — a failure, an empty index or a
 * company with nothing on record answers null, and the interview runs as it
 * always did.
 */

/** Experiences read per company: the newest few say what the round is like now. */
const EXPERIENCES = 8;
/**
 * Long enough to cover a whole round — the written round's prompt prefix is
 * cached by the provider and must not change between its turns.
 */
const GROUNDING_TTL_MS = 2 * 60 * 60_000;

/**
 * The company block for an interviewer's brief (written prefix and voice
 * brief alike), or null for a round with no company or nothing on record.
 */
export function interviewGrounding(company: string | null | undefined, roundId: string): Promise<string | null> {
  if (!company?.trim()) return Promise.resolve(null);
  const key = companyKey(company);
  return cached(`interview-grounding:v1:${key}:${roundId}`, GROUNDING_TTL_MS, async () => {
    const sim = simulationForCompany(company);
    const simRound = sim?.rounds.find((r) => r.kind !== "assessment" && builderRoundOf(r) === roundId) ?? null;
    const round: GroundingRound | null = simRound ? { name: simRound.name, covers: simRound.covers } : null;
    const { rows } = await experiencesForCompany(key, EXPERIENCES).catch(() => ({ rows: [] }));
    return companyGrounding(
      sim?.company ?? company,
      roundId,
      round,
      rows.map((r) => ({ role: r.experience.role, year: r.experience.year, rounds: r.experience.rounds, problems: r.experience.problems })),
    );
  }).catch((err) => {
    console.error(`[interview-grounding] ${company}/${roundId}: ${(err as Error).message}`);
    return null;
  });
}

/** The CS-note reference an answer to `question` is marked against, or null when no note is close. */
export async function referenceFor(question: string): Promise<string | null> {
  const sections = await noteSectionsFor(question, 2).catch(() => null);
  return sections ? answerReference(sections) : null;
}

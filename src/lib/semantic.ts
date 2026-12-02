/**
 * Meaning-based matching: the pure half. The vectors come from
 * lib/embeddings.ts; this file decides when they are asked for, what text a
 * page is embedded as, and how their answer joins the word-based one. Pinned
 * by semantic.test.ts.
 *
 * The thresholds were read off the local catalogue on 2026-12-03 (bge-small,
 * 2,053 problems, scratch/semantic-calibrate.mts): for 17 descriptions of a
 * problem the catalogue holds ("check if brackets are balanced", "smallest
 * window containing all characters of another string"), the answer ranked
 * first or second 16 times, at 0.745–0.897 and within 0.05 of the best —
 * where the words alone missed it in 11. Its near relatives sit just below
 * (the Stock I–IV family within 0.01), unrelated problems at ~0.45–0.6. A
 * one- or two-word query is noise to the model ("dp" scored a deadlock note
 * first) and is what the word index is good at, so it never asks.
 */

/** Cosine of two unit vectors. */
export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

export const SEMANTIC = {
  /** Fewest content words for a query to be read for its meaning. */
  minWords: 3,
  /** Below this, a problem is not offered on meaning alone. */
  minScore: 0.62,
  /** At or above this, and within strongMargin of the best, a problem is put ahead of word matches: the query described it. */
  strongScore: 0.72,
  strongMargin: 0.05,
  /** Problems within this of the best are offered after the word matches — the top cluster, not a long tail. */
  margin: 0.1,
  /**
   * Added to one of the words' top `wordTop` problems when ordering the strong
   * ones: of near-twins the model cannot tell apart ("…Buy and Sell Stock"
   * and "…Stock II" at 0.808 / 0.815 for "stock buy sell one time"), the one
   * the words ranked high goes first. The top only — the words found all
   * five Stock problems, and a bonus for each would change nothing.
   */
  wordBonus: 0.02,
  wordTop: 3,
  /** Meaning-only problems added to one search. */
  maxAdded: 20,
} as const;

/** Words that carry nothing about what a problem asks. Kept short: the model reads the rest. */
const FILLER = new Set([
  "a", "an", "the", "of", "to", "in", "on", "for", "and", "or", "with", "is", "are", "be", "that", "this", "it", "as", "by", "at", "from",
  "problem", "question", "find", "how", "what", "which", "where", "me", "i", "my", "do", "does", "can", "you", "give", "show",
]);

/** A normalized query (lib/problem-search `normalizeSearch`) worth asking the model about. */
export function isDescriptive(normalized: string): boolean {
  const words = normalized.split(" ").filter((w) => w && !FILLER.has(w));
  return words.length >= SEMANTIC.minWords;
}

/**
 * The word-ranked rows and the meaning-ranked ones as one list.
 *
 * - When the words were firm (every part matched a title, a number or a tag
 *   by name — lib/problem-search `rankSearch`), they answered the question:
 *   the word order stands and nothing is added. "amazon sliding window" is
 *   Amazon's sliding-window problems, not whatever sounds like them.
 * - Otherwise the problems the query plainly describes (≥ strongScore and
 *   within strongMargin of the best; one of the words' top few gets wordBonus)
 *   lead, the word matches follow in their order, and the rest of the top
 *   cluster comes last — so a description finds its problem first without
 *   losing what its words found.
 *
 * `scored` is every row's cosine against the query; rows are compared by
 * identity (the catalogue's own objects), and none appears twice.
 */
export function blendSemantic<T>(lexical: readonly T[], scored: ReadonlyArray<{ row: T; score: number }>, firm: boolean): T[] {
  if (firm || scored.length === 0) return [...lexical];
  let best = -Infinity;
  for (const s of scored) if (s.score > best) best = s.score;
  if (best < SEMANTIC.minScore) return [...lexical];
  const floor = Math.max(SEMANTIC.minScore, best - SEMANTIC.margin);
  const cluster = scored
    .filter((s) => s.score >= floor)
    .sort((a, b) => b.score - a.score)
    .slice(0, SEMANTIC.maxAdded);
  const byWords = new Set<T>(lexical.slice(0, SEMANTIC.wordTop));
  const strong = cluster
    .filter((s) => s.score >= SEMANTIC.strongScore && s.score >= best - SEMANTIC.strongMargin)
    .map((s) => ({ row: s.row, rank: s.score + (byWords.has(s.row) ? SEMANTIC.wordBonus : 0) }))
    .sort((a, b) => b.rank - a.rank)
    .map((s) => s.row);
  const seen = new Set<T>(strong);
  const out: T[] = [...strong];
  for (const row of lexical) if (!seen.has(row)) (seen.add(row), out.push(row));
  for (const s of cluster) if (!seen.has(s.row)) (seen.add(s.row), out.push(s.row));
  return out;
}

/**
 * Markdown as the plain prose a model should read: no code, figures,
 * tables, images or link targets, one space between words. The code groups
 * and figures carry the lesson's meaning in a way a text model does not
 * read well, and a code token is noise to it.
 */
export function plainProse(markdown: string): string {
  return markdown
    .replace(/(```|~~~)[\s\S]*?\1/g, " ")
    .replace(/^@(figure|walkthrough)\b.*$/gm, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A problem's statement as embedded: the part before its examples and
 * constraints — what is asked, not the sample numbers. `limit` characters
 * at most; the model reads ~256 tokens of it anyway.
 */
export function statementLead(description: string, limit = 700): string {
  const cut = description.search(/^\s*(#{1,6}\s*|\*\*)?(Example|Constraints|Input:|Note:|Follow[- ]up)/im);
  const head = cut > 0 ? description.slice(0, cut) : description;
  const prose = plainProse(head);
  return prose.length > limit ? `${prose.slice(0, limit).replace(/\s+\S*$/, "")}…` : prose;
}

export interface Section {
  /** The `##` heading, or null for the text before the first one. */
  heading: string | null;
  text: string;
}

/**
 * A document cut at its `##` headings into prose sections, each at most
 * `maxChars` (a longer one is cut at a sentence end into several with the
 * same heading). Sections with too little prose to say anything are dropped.
 */
export function proseSections(markdown: string, maxChars = 1200, minChars = 120): Section[] {
  const out: Section[] = [];
  const parts = markdown.split(/^##\s+(?!#)/m);
  parts.forEach((part, i) => {
    let heading: string | null = null;
    let body = part;
    if (i > 0) {
      const nl = part.indexOf("\n");
      heading = (nl === -1 ? part : part.slice(0, nl)).trim();
      body = nl === -1 ? "" : part.slice(nl + 1);
    }
    let text = plainProse(body);
    while (text.length > maxChars) {
      const window = text.slice(0, maxChars);
      const end = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "));
      const at = end > maxChars / 2 ? end + 1 : maxChars;
      out.push({ heading, text: text.slice(0, at).trim() });
      text = text.slice(at).trim();
    }
    if (text.length >= minChars) out.push({ heading, text });
  });
  return out;
}

/**
 * "Related problems" (services/problem-hubs `relatedProblems`) and the
 * problem a failed submission recommends: the candidates closest in meaning
 * to the problem on screen, with a little weight for what the tags already
 * say — each shared topic adds `RELATED.perTopic` (up to three), the same
 * difficulty `RELATED.sameDifficulty`. Small on purpose: two problems that
 * ask the same thing are related whatever their tags, while the tags break
 * the near-ties the model leaves between a topic's many problems.
 */
export const RELATED = { perTopic: 0.02, maxTopics: 3, sameDifficulty: 0.015 } as const;

export interface RelatedCandidate<T> {
  row: T;
  /** Cosine with the problem on screen. */
  score: number;
  sharedTopics: number;
  sameDifficulty: boolean;
}

export function relatedOrder<T>(candidates: ReadonlyArray<RelatedCandidate<T>>, limit: number): T[] {
  return candidates
    .map((c) => ({ row: c.row, rank: c.score + RELATED.perTopic * Math.min(c.sharedTopics, RELATED.maxTopics) + (c.sameDifficulty ? RELATED.sameDifficulty : 0) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map((c) => c.row);
}

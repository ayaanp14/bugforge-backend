/**
 * The most asked coding questions across companies (/companies/most-asked-coding-questions,
 * since 2026-12-14): one ranking computed over every company's tagged
 * question list — how many companies ask each question, which topics they
 * ask most, and how service and product companies differ in difficulty.
 *
 * Why it exists: after Google's November 2026 core update the site's
 * template pages stopped ranking, while ChatGPT kept sending most sign-ups.
 * Google's own AI optimisation guide and the GEO studies agree on what gets
 * cited: first-hand, non-commodity content with specific numbers. This page
 * is that — no other site publishes this aggregation of its own catalogue —
 * and every sentence on it is computed here from the data, so the edge HTML
 * (services/seo.ts mostAskedHead) and the SPA (pages/MostAskedPage) print
 * the same words and nothing is claimed the numbers do not show.
 *
 * Pure: the input is the company-questions export's shape (the nightly
 * GitHub list reads the same document), pinned by most-asked.test.ts.
 */

export type Difficulty = "Easy" | "Medium" | "Hard";
export type Family = "service" | "product";

export interface MostAskedInput {
  generatedAt: string;
  /** Topic name → its hub page. */
  topics: Record<string, string>;
  companies: Array<{
    name: string;
    family: Family | null;
    path: string;
    problems: Array<{ number: number | null; title: string; path: string; difficulty: Difficulty; topics: string[] }>;
  }>;
}

export interface RankedQuestion {
  rank: number;
  number: number | null;
  title: string;
  path: string;
  difficulty: Difficulty;
  topics: Array<{ name: string; path: string | null }>;
  /** The companies that ask it, by name. */
  companies: Array<{ name: string; path: string }>;
}

export interface TopicShare {
  name: string;
  path: string | null;
  /** Company–question pairs whose question carries the topic, as a percent of all pairs. */
  share: number;
  /** Companies with at least one question on the topic. */
  companies: number;
}

export interface FamilyMix {
  family: Family;
  companies: number;
  /** Example company names, the first three in the export's order. */
  examples: string[];
  /** Percent of the family's company–question pairs at each level; sums to 100. */
  easy: number;
  medium: number;
  hard: number;
  /** The questions most companies of the family ask, best first. */
  top: Array<{ title: string; path: string; companies: number }>;
}

export interface MostAsked {
  /** The day the numbers were computed, YYYY-MM-DD. */
  asOf: string;
  companies: number;
  questions: number;
  pairs: number;
  /** Questions tagged at five companies or more. */
  widelyAsked: number;
  top: RankedQuestion[];
  topics: TopicShare[];
  families: FamilyMix[];
  /** The page's direct answer, the first thing under the h1. */
  answer: string;
  /** The meta description. */
  description: string;
  /** How the list is built, as the page prints it. */
  method: string;
  /** The questions the page answers, in page order (its FAQPage). */
  faq: Array<{ q: string; a: string }>;
}

/** How many questions the ranking lists, topics it shows and questions per family. */
export const MOST_ASKED_LIMITS = { top: 50, topics: 12, familyTop: 5, widely: 5 } as const;

const ARTICLE: Record<Difficulty, string> = { Easy: "an easy", Medium: "a medium", Hard: "a hard" };

/** Numbers as the page prints them: 5,461. */
const count = (n: number) => n.toLocaleString("en-US");

/** "a, b and c". */
function listOf(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Whole percents that sum to exactly 100 (largest remainder), so a row of
 * easy/medium/hard never reads 99 % or 101 %. All zero when the total is.
 */
export function percents(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total === 0) return values.map(() => 0);
  const raw = values.map((v) => (v * 100) / total);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

interface Tally {
  number: number | null;
  title: string;
  path: string;
  difficulty: Difficulty;
  topics: string[];
  companies: Array<{ name: string; path: string; family: Family | null }>;
}

/** More companies first; then the catalogue's own order (its number); then the title. */
const byReach = (a: { companies: unknown[]; number: number | null; title: string }, b: { companies: unknown[]; number: number | null; title: string }) =>
  b.companies.length - a.companies.length || (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title);

export function mostAskedOf(input: MostAskedInput): MostAsked {
  const tallies = new Map<string, Tally>();
  let pairs = 0;
  const levelPairs: Record<Family, Record<Difficulty, number>> = { service: { Easy: 0, Medium: 0, Hard: 0 }, product: { Easy: 0, Medium: 0, Hard: 0 } };
  const topicPairs = new Map<string, number>();
  const topicCompanies = new Map<string, Set<string>>();

  for (const company of input.companies) {
    // A question listed twice under one company still counts once for it.
    const seen = new Set<string>();
    for (const p of company.problems) {
      if (seen.has(p.path)) continue;
      seen.add(p.path);
      pairs += 1;
      if (company.family) levelPairs[company.family][p.difficulty] += 1;
      for (const t of new Set(p.topics)) {
        topicPairs.set(t, (topicPairs.get(t) ?? 0) + 1);
        if (!topicCompanies.has(t)) topicCompanies.set(t, new Set());
        topicCompanies.get(t)!.add(company.name);
      }
      const tally = tallies.get(p.path) ?? { number: p.number, title: p.title, path: p.path, difficulty: p.difficulty, topics: p.topics, companies: [] };
      tally.companies.push({ name: company.name, path: company.path, family: company.family });
      tallies.set(p.path, tally);
    }
  }

  const ranked = [...tallies.values()].sort(byReach);
  const topicLink = (name: string) => ({ name, path: input.topics[name] ?? null });
  const top: RankedQuestion[] = ranked.slice(0, MOST_ASKED_LIMITS.top).map((t, i) => ({
    rank: i + 1,
    number: t.number,
    title: t.title,
    path: t.path,
    difficulty: t.difficulty,
    topics: t.topics.map(topicLink),
    companies: t.companies.map(({ name, path }) => ({ name, path })).sort((a, b) => a.name.localeCompare(b.name)),
  }));

  const topics: TopicShare[] = [...topicPairs]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MOST_ASKED_LIMITS.topics)
    .map(([name, n]) => ({ ...topicLink(name), share: pairs ? Math.round((n * 100) / pairs) : 0, companies: topicCompanies.get(name)?.size ?? 0 }));

  const families: FamilyMix[] = (["service", "product"] as const)
    .map((family) => {
      const members = input.companies.filter((c) => c.family === family);
      const levels = levelPairs[family];
      const [easy, medium, hard] = percents([levels.Easy, levels.Medium, levels.Hard]);
      const within = ranked
        .map((t) => ({ title: t.title, path: t.path, number: t.number, companies: t.companies.filter((c) => c.family === family) }))
        .filter((t) => t.companies.length > 0)
        .sort(byReach)
        .slice(0, MOST_ASKED_LIMITS.familyTop)
        .map((t) => ({ title: t.title, path: t.path, companies: t.companies.length }));
      return { family, companies: members.length, examples: members.slice(0, 3).map((c) => c.name), easy, medium, hard, top: within };
    })
    .filter((f) => f.companies > 0);

  const companies = input.companies.length;
  const questions = tallies.size;
  const widelyAsked = ranked.filter((t) => t.companies.length >= MOST_ASKED_LIMITS.widely).length;
  const asOf = input.generatedAt.slice(0, 10);

  const [first, second, third] = top;
  const answer = first
    ? `${first.title} is the most widely asked coding question in CodeKairo's company catalogue: ${first.companies.length} of the ${companies} companies with a question list tag it` +
      (second && third ? `, followed by ${second.title} (${second.companies.length}) and ${third.title} (${third.companies.length})` : "") +
      `. Across ${count(pairs)} company–question pairs, ` +
      (topics.length >= 3 ? `${listOf(topics.slice(0, 3).map((t) => t.name.toLowerCase()))} are the topics asked most.` : "the ranking below counts each company once per question.")
    : `No company in CodeKairo's catalogue has a question list yet.`;

  const description = first
    ? `The ${MOST_ASKED_LIMITS.top} most asked coding interview questions across ${companies} companies, ranked by how many ask each — ${first.title} leads at ${first.companies.length}. Topics and difficulty by company type.`
    : `The most asked coding interview questions across companies, ranked by how many companies ask each.`;

  const method =
    `Each of the ${companies} companies here has a question list on CodeKairo: the problems the catalogue tags with that company, compiled from public company-wise question lists. ` +
    `A tag says where a problem tends to come up; it is not a list published by the company, and CodeKairo is affiliated with none of them. ` +
    `A question counts once per company that tags it, so a question's number is how many of the ${companies} companies ask it; ties keep the catalogue's order. ` +
    `Topic shares count every topic a question carries. The numbers are recomputed every hour from the live catalogue; this copy is from ${asOf}.`;

  const faq: Array<{ q: string; a: string }> = [];
  if (first) {
    faq.push({
      q: "What is the most asked coding question in interviews?",
      a:
        `On CodeKairo's company lists it is ${first.title}, ${ARTICLE[first.difficulty]} problem on ${listOf(first.topics.slice(0, 2).map((t) => t.name.toLowerCase()))}: ${first.companies.length} of ${companies} companies tag it.` +
        (second && third ? ` ${second.title} (${second.companies.length} companies) and ${third.title} (${third.companies.length}) come next.` : ""),
    });
  }
  if (topics.length >= 3) {
    const [a, b, c] = topics;
    faq.push({
      q: "Which DSA topics do companies ask most?",
      a: `${a.name} (${a.share}% of company–question pairs), ${b.name} (${b.share}%) and ${c.name} (${c.share}%). ${a.companies === companies ? `All ${companies} companies` : `${a.companies} of the ${companies} companies`} ask at least one ${a.name.toLowerCase()} question.`,
    });
  }
  const service = families.find((f) => f.family === "service");
  const product = families.find((f) => f.family === "product");
  if (service && product) {
    faq.push({
      q: "Do service companies ask easier coding questions than product companies?",
      a:
        `On these lists, ${service.easy}% of the questions tagged for service companies such as ${listOf(service.examples)} are easy, against ${product.easy}% for product companies such as ${listOf(product.examples)}, ` +
        `where ${product.hard}% are hard (${service.hard}% at service companies).`,
    });
  }
  faq.push({
    q: "How is this list made?",
    a: `It counts, for each question in CodeKairo's catalogue, how many of ${companies} companies tag it — tags compiled from public company-wise question lists, not lists published by the companies. A question counts once per company.`,
  });
  faq.push({ q: "How often is it updated?", a: `Every hour, from the live catalogue. This copy was computed on ${asOf}.` });

  return { asOf, companies, questions, pairs, widelyAsked, top, topics, families, answer, description, method, faq };
}

import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { isCompanyTag } from "../lib/companies.js";
import { allNotes, notePath } from "../lib/cs-notes.js";
import { allLessons } from "../lib/roadmap-lessons.js";
import { DIMENSIONS, embedPassages, embedQuery, embeddingsEnabled, MODEL_ID, PASSAGE_BATCH } from "../lib/embeddings.js";
import { dot, proseSections, statementLead } from "../lib/semantic.js";
import { getCatalogue, type CatalogueRow } from "./dashboard.js";

/**
 * The meaning-based index, in memory: one vector per published problem
 * (search, lib/semantic `blendSemantic`) and one per prose section of every
 * CS note and roadmap lesson (the assistant's "pages on the site" block).
 *
 * Built in the background after boot, then again whenever the catalogue's
 * problems change. Until the first build finishes — minutes of one CPU on a
 * fresh database, seconds once EmbeddingCache holds the vectors — every
 * lookup answers null and the callers answer by words alone. ~2,700 vectors
 * × 1.5 KB ≈ 4 MB, so a lookup is a dot product per row with no index.
 *
 * What is never embedded: a problem's editorial, hints or solution (the
 * assistant would hand them out), a hidden test, anything a member wrote.
 * Everything here is a public page.
 */

/** How often the catalogue is compared with what was indexed. */
const REFRESH_MS = 10 * 60_000;
/** Rows read or touched per statement. */
const SQL_CHUNK = 500;
/** A cached vector no page has hashed to for this long is deleted. */
const PRUNE_AFTER_DAYS = 30;
/** Query vectors kept (a search box sends the same query again as it is paged and filtered). */
const QUERY_CACHE = 500;

export interface PageSection {
  kind: "note" | "lesson";
  /** The page's title, e.g. "Deadlock". */
  title: string;
  heading: string | null;
  /** Site path, e.g. /notes/operating-systems/deadlock. */
  path: string;
  text: string;
}

interface Index {
  /** The catalogue's id set and titles this was built from. */
  signature: string;
  problems: Map<string, Float32Array>;
  sections: Array<PageSection & { vector: Float32Array }>;
}

let current: Index | null = null;
let building: Promise<void> | null = null;

const hashOf = (text: string): string => createHash("sha256").update(`${MODEL_ID}\n${text}`).digest("hex");
const signatureOf = (catalogue: readonly CatalogueRow[]): string =>
  createHash("sha256").update(catalogue.map((r) => `${r.id}:${r.title}`).sort().join("\n")).digest("hex");

/** A problem as embedded: its title, its topics (companies say nothing about what it asks) and the statement's opening. */
export function problemText(row: Pick<CatalogueRow, "title" | "tags">, description: string): string {
  const topics = (Array.isArray(row.tags) ? (row.tags as unknown[]) : []).filter((t): t is string => typeof t === "string" && !isCompanyTag(t));
  return [row.title, topics.length ? `Topics: ${topics.join(", ")}` : "", statementLead(description)].filter(Boolean).join(". ");
}

/** Every CS note and roadmap lesson, cut into prose sections; each section's text opens with its page's title so it stands alone. */
export function pageSections(): PageSection[] {
  const out: PageSection[] = [];
  for (const n of allNotes()) {
    const path = notePath(n);
    out.push({ kind: "note", title: n.title, heading: null, path, text: `${n.title}: ${n.description} ${n.answer}` });
    for (const s of proseSections(n.body)) out.push({ kind: "note", title: n.title, heading: s.heading, path, text: `${n.title}${s.heading ? ` — ${s.heading}` : ""}: ${s.text}` });
  }
  for (const l of allLessons()) {
    const path = `/roadmap/${l.slug}`;
    out.push({ kind: "lesson", title: l.title, heading: null, path, text: `${l.title}: ${l.description} ${l.answer}` });
    for (const s of proseSections(l.body)) out.push({ kind: "lesson", title: l.title, heading: s.heading, path, text: `${l.title}${s.heading ? ` — ${s.heading}` : ""}: ${s.text}` });
  }
  return out;
}

const toBytes = (v: Float32Array): Uint8Array<ArrayBuffer> => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer);
function fromBytes(bytes: Uint8Array): Float32Array | null {
  if (bytes.byteLength !== DIMENSIONS * 4) return null;
  // Copied into an aligned buffer: a Buffer from the driver may sit at any offset of a shared pool.
  return new Float32Array(Uint8Array.from(bytes).buffer);
}

/**
 * Vectors for `texts`, in order: from EmbeddingCache where a row exists,
 * embedded (and written back) where not. Null when the model is unavailable
 * and something was missing — the build is abandoned, not half-made.
 */
async function vectorsFor(texts: readonly string[]): Promise<{ vectors: Float32Array[]; embedded: number } | null> {
  const hashes = texts.map(hashOf);
  const unique = [...new Set(hashes)];
  const found = new Map<string, Float32Array>();
  for (let i = 0; i < unique.length; i += SQL_CHUNK) {
    const slice = unique.slice(i, i + SQL_CHUNK);
    const rows = await prisma.embeddingCache.findMany({ where: { hash: { in: slice } }, select: { hash: true, vector: true } });
    for (const r of rows) {
      const v = fromBytes(r.vector);
      if (v) found.set(r.hash, v);
    }
    // Touched so the prune below keeps it; one UPDATE per 500 keys.
    await prisma.embeddingCache.updateMany({ where: { hash: { in: slice } }, data: { usedAt: new Date() } });
  }
  const missing: number[] = [];
  const queued = new Set<string>();
  hashes.forEach((h, i) => {
    if (!found.has(h) && !queued.has(h)) (queued.add(h), missing.push(i));
  });
  for (let i = 0; i < missing.length; i += PASSAGE_BATCH) {
    const batch = missing.slice(i, i + PASSAGE_BATCH);
    const vectors = await embedPassages(batch.map((at) => texts[at]!));
    if (!vectors) return null;
    await prisma.embeddingCache.createMany({
      data: batch.map((at, k) => ({ hash: hashes[at]!, vector: toBytes(vectors[k]!) })),
      skipDuplicates: true,
    });
    batch.forEach((at, k) => found.set(hashes[at]!, vectors[k]!));
  }
  return { vectors: hashes.map((h) => found.get(h)!), embedded: missing.length };
}

async function build(): Promise<void> {
  const started = Date.now();
  const catalogue = await getCatalogue();
  const signature = signatureOf(catalogue);
  if (current?.signature === signature) return;

  const statements = await prisma.problem.findMany({ where: { isPublished: true }, select: { id: true, description: true } });
  const descriptionOf = new Map(statements.map((s) => [s.id, s.description ?? ""]));
  const problemTexts = catalogue.map((row) => problemText(row, descriptionOf.get(row.id) ?? ""));
  // The pages are files in the image (read once per process); their vectors
  // come from the cache after the first build, and being read keeps them from the prune.
  const sectionList = pageSections();
  const result = await vectorsFor([...problemTexts, ...sectionList.map((s) => s.text)]);
  if (!result) return;
  const problems = new Map(catalogue.map((row, i) => [row.id, result.vectors[i]!]));
  current = {
    signature,
    problems,
    sections: sectionList.map((s, i) => ({ ...s, vector: result.vectors[problemTexts.length + i]! })),
  };
  console.log(`[semantic] indexed ${problems.size} problems and ${current.sections.length} page sections (${result.embedded} embedded, the rest cached) in ${Date.now() - started} ms`);

  const stale = new Date(Date.now() - PRUNE_AFTER_DAYS * 86_400_000);
  const pruned = await prisma.embeddingCache.deleteMany({ where: { usedAt: { lt: stale } } });
  if (pruned.count) console.log(`[semantic] pruned ${pruned.count} cached vectors no page uses`);
}

/** Builds now if nothing is building; a build that fails is logged and tried again at the next refresh. */
export function refreshSemanticIndex(): Promise<void> {
  if (building) return building;
  building = build()
    .catch((err) => console.error(`[semantic] index build failed: ${(err as Error).message}`))
    .finally(() => {
      building = null;
    });
  return building;
}

/** Called once after boot. */
export function startSemanticIndex(): void {
  if (!embeddingsEnabled()) return;
  void refreshSemanticIndex();
  setInterval(() => void refreshSemanticIndex(), REFRESH_MS).unref();
}

// ── Lookups ─────────────────────────────────────────────────────────────

const queryVectors = new Map<string, Float32Array>();
async function queryVector(text: string): Promise<Float32Array | null> {
  const key = text.trim().toLowerCase();
  const hit = queryVectors.get(key);
  if (hit) {
    // Re-inserted: a Map iterates in insertion order, so the oldest is always first.
    queryVectors.delete(key);
    queryVectors.set(key, hit);
    return hit;
  }
  const vector = await embedQuery(key);
  if (!vector) return null;
  queryVectors.set(key, vector);
  if (queryVectors.size > QUERY_CACHE) queryVectors.delete(queryVectors.keys().next().value!);
  return vector;
}

/**
 * Every row of `catalogue` scored against `query` (cosine), or null when the
 * index or the model is not available. Rows the index has not seen yet (a
 * problem published since the last build) are left out.
 */
export async function problemScores<T extends { id: string }>(query: string, catalogue: readonly T[]): Promise<Array<{ row: T; score: number }> | null> {
  const index = current;
  if (!index) return null;
  const q = await queryVector(query);
  if (!q) return null;
  const out: Array<{ row: T; score: number }> = [];
  for (const row of catalogue) {
    const v = index.problems.get(row.id);
    if (v) out.push({ row, score: dot(q, v) });
  }
  return out;
}

export const LEARNING = {
  /** A section below this is not about the question. */
  minScore: 0.6,
  /** Sections within this of the best. */
  margin: 0.12,
  maxSections: 4,
  /** Sections from one page, so one long note does not fill the block. */
  perPage: 2,
  /** Problems offered as practice: only close matches. */
  problemScore: 0.7,
  maxProblems: 3,
} as const;

export interface LearningMatch {
  sections: PageSection[];
  problems: Array<Pick<CatalogueRow, "slug" | "title" | "difficulty">>;
}

/** The note and lesson sections, and the problems, closest to a question; null when unavailable, empty lists when nothing is close. */
export async function learningMatches(question: string): Promise<LearningMatch | null> {
  const index = current;
  if (!index) return null;
  const q = await queryVector(question.slice(0, 500));
  if (!q) return null;

  const scored = index.sections.map((s) => ({ s, score: dot(q, s.vector) })).sort((a, b) => b.score - a.score);
  const best = scored[0]?.score ?? 0;
  const sections: PageSection[] = [];
  const perPage = new Map<string, number>();
  for (const { s, score } of scored) {
    if (score < LEARNING.minScore || score < best - LEARNING.margin || sections.length >= LEARNING.maxSections) break;
    const n = perPage.get(s.path) ?? 0;
    if (n >= LEARNING.perPage) continue;
    perPage.set(s.path, n + 1);
    const { vector: _vector, ...section } = s;
    sections.push(section);
  }

  const catalogue = await getCatalogue();
  const problems = catalogue
    .map((row) => ({ row, score: index.problems.has(row.id) ? dot(q, index.problems.get(row.id)!) : 0 }))
    .filter((p) => p.score >= LEARNING.problemScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, LEARNING.maxProblems)
    .map(({ row }) => ({ slug: row.slug, title: row.title, difficulty: row.difficulty }));
  return { sections, problems };
}

/**
 * `rows` scored by closeness in meaning to one problem (its stored vector —
 * no model call), or null when the index has not seen that problem. Rows the
 * index has not seen are left out.
 */
export function similarTo<T extends { id: string }>(problemId: string, rows: readonly T[]): Array<{ row: T; score: number }> | null {
  const index = current;
  const target = index?.problems.get(problemId);
  if (!index || !target) return null;
  const out: Array<{ row: T; score: number }> = [];
  for (const row of rows) {
    if (row.id === problemId) continue;
    const v = index.problems.get(row.id);
    if (v) out.push({ row, score: dot(target, v) });
  }
  return out;
}

/**
 * The CS-note sections closest to `text` (a question an interviewer asked,
 * a round's topics): at most `max`, at most one per note, at or above
 * `minScore`. Null when the index or the model is unavailable. Used by the
 * mock interviews (services/interview-grounding) — notes only, since a
 * roadmap lesson teaches a technique rather than states the facts an
 * interview answer is marked on.
 */
export async function noteSectionsFor(text: string, max = 2, minScore = 0.62): Promise<PageSection[] | null> {
  const index = current;
  if (!index) return null;
  const q = await queryVector(text.slice(0, 500));
  if (!q) return null;
  const seen = new Set<string>();
  const out: PageSection[] = [];
  for (const { s, score } of index.sections.filter((s) => s.kind === "note").map((s) => ({ s, score: dot(q, s.vector) })).sort((a, b) => b.score - a.score)) {
    if (score < minScore || out.length >= max) break;
    if (seen.has(s.path)) continue;
    seen.add(s.path);
    const { vector: _vector, ...section } = s;
    out.push(section);
  }
  return out;
}

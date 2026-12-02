import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Text → vector, in process: BAAI's bge-small-en-v1.5 (int8 ONNX, 384
 * dimensions) on onnxruntime-node's CPU provider. What services/semantic-index
 * builds its problem and learning-page indexes from, and what a search query
 * or an assistant question is turned into before they are compared.
 *
 * Why in process (2026-12-03, the owner's call): Bedrock's embedding models
 * are closed to this account (0 requests a minute, raised only by a support
 * case), and a search needs a vector per query, live. A 34 MB model on the
 * API's own CPU answers a query in ~5–8 ms on a desktop core, costs nothing
 * per query, and has nothing to expire. The API box became an 8 GB
 * t4g.large the same day; the session holds ~100 MB of that.
 *
 * Load is lazy and dynamic — `onnxruntime-node` is a native module, and
 * nothing that merely imports this file (a test, a script) should load it.
 * A failure to load (no model files, an unsupported CPU) is logged once and
 * turns every call into `null`: the callers answer without meaning-based
 * matching, never with an error.
 *
 * One inference at a time, on one intra-op thread: the box has two vCPUs and
 * the API is on the other. Queries go ahead of index-building batches, and a
 * query that cannot start within QUERY_WAIT_MS gives up (null) — a search is
 * answered by its words rather than wait behind a rebuild.
 */

/** The cached vectors are keyed by this (services/semantic-index) — bump it with the model's revision in scripts/fetch-embedding-model.mjs. */
export const MODEL_ID = "bge-small-en-v1.5@ea104da/q8";
export const DIMENSIONS = 384;

/** bge's instruction for the searching side; passages are embedded as they are. */
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
/** Tokens kept from a passage (the model takes 512; the opening of a page says what it is about, and the cost grows with length). */
const PASSAGE_TOKENS = 256;
const QUERY_TOKENS = 96;
/** How long a query may wait for the model before the caller answers without it. */
const QUERY_WAIT_MS = 250;
/** Texts per index-building run: small, so a query never waits behind much. */
export const PASSAGE_BATCH = 8;

const MODEL_DIR = process.env["EMBEDDINGS_MODEL_DIR"] || fileURLToPath(new URL("../../models/bge-small-en-v1.5/", import.meta.url));

export const embeddingsEnabled = (): boolean => process.env["EMBEDDINGS"] !== "off";

interface Encoded {
  ids: number[];
}
interface Model {
  encode(text: string): Encoded;
  run(batch: number[][]): Promise<Float32Array[]>;
  /** [SEP], put back on a text cut to its token limit. */
  sep: number;
}

let loading: Promise<Model | null> | null = null;

function load(): Promise<Model | null> {
  if (loading) return loading;
  loading = (async () => {
    if (!embeddingsEnabled()) return null;
    const dir = MODEL_DIR.endsWith("/") || MODEL_DIR.endsWith("\\") ? MODEL_DIR : `${MODEL_DIR}/`;
    if (!existsSync(`${dir}model_quantized.onnx`)) {
      console.warn(`[embeddings] no model at ${dir} — run scripts/fetch-embedding-model.mjs; search and the assistant answer without meaning-based matching`);
      return null;
    }
    try {
      const started = Date.now();
      // ONNX Runtime 1.31 ships Microsoft's 1DS telemetry and starts it on load
      // (a docker run printed "telemetry HTTPS uploads will be unavailable" only
      // for want of a CA bundle). Nothing about a search leaves this server, so
      // it is switched off before the native library reads its environment —
      // checked: with this set, the telemetry system never initialises. The
      // Dockerfile sets it too.
      process.env["ORT_DISABLE_TELEMETRY"] ??= "1";
      const [ortModule, { Tokenizer }] = await Promise.all([import("onnxruntime-node"), import("@huggingface/tokenizers")]);
      // A CommonJS package: compiled ESM sees its exports on `default`, tsx on the namespace itself.
      const ort: typeof ortModule.default = ortModule.default ?? (ortModule as unknown as typeof ortModule.default);
      const tokenizer = new Tokenizer(JSON.parse(readFileSync(`${dir}tokenizer.json`, "utf8")), JSON.parse(readFileSync(`${dir}tokenizer_config.json`, "utf8")));
      const session = await ort.InferenceSession.create(readFileSync(`${dir}model_quantized.onnx`), {
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
        graphOptimizationLevel: "all",
      });
      // An empty text encodes to exactly [CLS] [SEP].
      const sep = (tokenizer.encode("").ids as number[])[1]!;
      const wantsTypes = session.inputNames.includes("token_type_ids");
      const output = session.outputNames[0]!;
      console.log(`[embeddings] ${MODEL_ID} loaded in ${Date.now() - started} ms`);
      return {
        encode: (text: string) => tokenizer.encode(text) as Encoded,
        run: async (batch: number[][]) => {
          // Padded to the longest in the batch; the mask keeps the padding out of attention.
          const width = Math.max(...batch.map((ids) => ids.length));
          const size = batch.length * width;
          const ids = new BigInt64Array(size);
          const mask = new BigInt64Array(size);
          batch.forEach((row, i) => row.forEach((id, j) => {
            ids[i * width + j] = BigInt(id);
            mask[i * width + j] = 1n;
          }));
          const feeds: Record<string, InstanceType<typeof ort.Tensor>> = {
            input_ids: new ort.Tensor("int64", ids, [batch.length, width]),
            attention_mask: new ort.Tensor("int64", mask, [batch.length, width]),
          };
          if (wantsTypes) feeds["token_type_ids"] = new ort.Tensor("int64", new BigInt64Array(size), [batch.length, width]);
          const result = await session.run(feeds);
          const hidden = result[output]!.data as Float32Array;
          const dims = DIMENSIONS;
          // bge pools by the [CLS] token, then normalises: a dot product is the cosine.
          return batch.map((_, i) => normalise(hidden.slice(i * width * dims, i * width * dims + dims)));
        },
        sep,
      };
    } catch (err) {
      console.error(`[embeddings] failed to load the model — answering without meaning-based matching: ${(err as Error).message}`);
      return null;
    }
  })();
  return loading;
}

function normalise(v: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= norm;
  return v;
}

/** The text's tokens, cut to `limit` with its [SEP] kept: the tokenizer adds [CLS] … [SEP], and a cut must end the same way. */
function tokens(model: Model, text: string, limit: number): number[] {
  const ids = model.encode(text).ids;
  if (ids.length <= limit) return ids;
  return [...ids.slice(0, limit - 1), model.sep];
}

// ── One inference at a time, queries first ──────────────────────────────

interface Job {
  run: (model: Model) => Promise<void>;
  /** A query's deadline to start; Infinity for index work. */
  startBy: number;
  giveUp: () => void;
}
const queries: Job[] = [];
const passages: Job[] = [];
let busy = false;

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const job = queries.shift() ?? passages.shift();
      if (!job) return;
      if (Date.now() > job.startBy) {
        job.giveUp();
        continue;
      }
      const model = await load();
      if (!model) {
        job.giveUp();
        continue;
      }
      await job.run(model);
    }
  } finally {
    busy = false;
  }
}

function enqueue<T>(queue: Job[], startBy: number, work: (model: Model) => Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    queue.push({
      startBy,
      giveUp: () => resolve(null),
      run: async (model) => {
        try {
          resolve(await work(model));
        } catch (err) {
          console.error(`[embeddings] inference failed: ${(err as Error).message}`);
          resolve(null);
        }
      },
    });
    void pump();
  });
}

/** A search query or a question as a unit vector, or null when the model is unavailable or busy past QUERY_WAIT_MS. */
export function embedQuery(text: string): Promise<Float32Array | null> {
  if (!embeddingsEnabled() || !text.trim()) return Promise.resolve(null);
  return enqueue(queries, Date.now() + QUERY_WAIT_MS, async (model) => (await model.run([tokens(model, QUERY_PREFIX + text, QUERY_TOKENS)]))[0]!);
}

/** Passages as unit vectors, in order; null when the model is unavailable. Callers pass at most PASSAGE_BATCH. */
export function embedPassages(texts: readonly string[]): Promise<Float32Array[] | null> {
  if (!embeddingsEnabled() || texts.length === 0) return Promise.resolve(texts.length === 0 ? [] : null);
  return enqueue(passages, Infinity, (model) => model.run(texts.map((t) => tokens(model, t, PASSAGE_TOKENS))));
}

/** Whether the model loads here (a smoke check for scripts; the request paths never need to ask). */
export async function embeddingsReady(): Promise<boolean> {
  return (await load()) !== null;
}

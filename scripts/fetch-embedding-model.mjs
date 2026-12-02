#!/usr/bin/env node
/**
 * Downloads the embedding model lib/embeddings.ts runs into models/ — once,
 * pinned and checked.
 *
 *   node scripts/fetch-embedding-model.mjs            # → models/bge-small-en-v1.5/
 *
 * The Dockerfile runs it in the build stage, so the model ships inside the
 * image and the API never fetches anything at boot; locally, run it once
 * (models/ is gitignored — 34 MB of weights do not belong in the repo).
 *
 * BAAI's bge-small-en-v1.5 (MIT), as Xenova's int8 ONNX export: 33M
 * parameters, 384 dimensions, 34 MB. Chosen on 2026-12-03 after a probe on
 * catalogue-shaped text: a description ("pair of numbers in a sorted array
 * that add up to target", "minimum coins to make amount", "when do processes
 * get stuck waiting on each other") put the right page first at cosine
 * 0.72–0.87 against ~0.55 for the next, in 5–8 ms a query on one desktop
 * core. A pinned revision and a sha256 per file, so a changed upstream file
 * fails the build instead of silently changing every vector (the cached
 * vectors are keyed by MODEL_ID in lib/embeddings.ts — bump it with these).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Xenova/bge-small-en-v1.5";
const REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3";
const FILES = {
  "onnx/model_quantized.onnx": "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
  "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "models", "bge-small-en-v1.5");
mkdirSync(target, { recursive: true });

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

for (const [file, expected] of Object.entries(FILES)) {
  const out = join(target, file.split("/").pop());
  if (existsSync(out) && sha256(readFileSync(out)) === expected) {
    console.log(`ok      ${file}`);
    continue;
  }
  const url = `https://huggingface.co/${REPO}/resolve/${REVISION}/${file}`;
  let buf;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      buf = Buffer.from(await res.arrayBuffer());
      break;
    } catch (err) {
      if (attempt >= 3) throw new Error(`${file}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  const got = sha256(buf);
  if (got !== expected) throw new Error(`${file}: sha256 ${got}, expected ${expected}`);
  // Written beside and renamed, so an interrupted run never leaves a short file that passes the existence check.
  writeFileSync(`${out}.part`, buf);
  renameSync(`${out}.part`, out);
  console.log(`fetched ${file} (${(buf.length / 1e6).toFixed(1)} MB)`);
}

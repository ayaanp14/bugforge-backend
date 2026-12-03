import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkByOutput } from "./batch-judge.js";

describe("chunkByOutput", () => {
  const c = (n: number) => ({ input: "", expectedOutput: "x".repeat(n) });

  it("keeps an ordinary suite in one run", () => {
    const cases = Array.from({ length: 5003 }, () => c(400)); // ~2 MB, the largest real suite's size
    assert.equal(chunkByOutput(cases).length, 1);
  });

  it("splits a suite whose answers exceed the cap, keeping order", () => {
    const cases = Array.from({ length: 10 }, (_, i) => ({ input: String(i), expectedOutput: "x".repeat(300) }));
    const chunks = chunkByOutput(cases, 1000);
    assert.ok(chunks.length > 1);
    assert.deepEqual(chunks.flat(), cases);
    for (const chunk of chunks) assert.ok(chunk.reduce((s, x) => s + x.expectedOutput.length + 32, 0) <= 1000 || chunk.length === 1);
  });

  it("runs a case bigger than the cap on its own, and an empty suite as one empty run", () => {
    assert.deepEqual(chunkByOutput([c(5000)], 1000).map((x) => x.length), [1]);
    assert.deepEqual(chunkByOutput([], 1000), [[]]);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ModelFallback } from "./model-fallback.js";

const refuse = (status: number) => Object.assign(new Error(`provider ${status}`), { status });

describe("a withdrawn model", () => {
  for (const status of [404, 410]) {
    it(`hands the call to the backup on a ${status}, and is not asked again within the hour`, async () => {
      let now = 0;
      const gone: string[] = [];
      const asked: string[] = [];
      const models = new ModelFallback(["backup"], (m) => gone.push(m), () => now);
      const call = async (model: string) => {
        asked.push(model);
        if (model === "old") throw refuse(status);
        return model;
      };
      assert.equal(await models.run(["old"], call), "backup");
      assert.equal(await models.run(["old"], call), "backup");
      assert.deepEqual(asked, ["old", "backup", "backup"]);
      assert.deepEqual(gone, ["old"]);
      now = 61 * 60 * 1000;
      await models.run(["old"], call);
      assert.deepEqual(asked.slice(3), ["old", "backup"]);
    });
  }

  it("leaves every other failure to the caller", async () => {
    const asked: string[] = [];
    const models = new ModelFallback(["backup"]);
    for (const error of [refuse(503), refuse(400), new Error("unparsable")]) {
      await assert.rejects(models.run(["main"], async (m) => { asked.push(m); throw error; }), error);
    }
    assert.deepEqual(asked, ["main", "main", "main"]);
  });

  it("throws the provider's own error when nothing is served, and still asks next time", async () => {
    let calls = 0;
    const models = new ModelFallback(["backup"]);
    const call = async () => { calls += 1; throw refuse(410); };
    await assert.rejects(models.run(["old"], call), /provider 410/);
    await assert.rejects(models.run(["old"], call), /provider 410/);
    assert.equal(calls, 4);
  });
});

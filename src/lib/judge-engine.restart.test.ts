import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// A judge restart (deploy-judge.sh, a crash the unit recovers) refuses
// connections for a few seconds. A Run that arrives then must wait it out,
// not answer "the judge is down" (judge-engine RESTART_WINDOW_MS).
describe("a judge that is restarting", () => {
  it("is waited for: the run succeeds once it is back", async () => {
    // Find a free port, then leave it closed — the judge is "down".
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    process.env["JUDGE_URL"] = `http://127.0.0.1:${port}`;
    process.env["JUDGE_TOKEN"] = "";
    const { runCode } = await import("./judge-engine.js");

    // The judge comes back 1.2 s later and answers like go-judge.
    const judge = http.createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify([{ status: "Accepted", exitStatus: 0, time: 1_000_000, memory: 1024 * 1024, runTime: 2_000_000, files: { stdout: "back\n", stderr: "" } }]));
    });
    const reopened = new Promise<void>((resolve) => setTimeout(() => judge.listen(port, "127.0.0.1", resolve), 1200));

    try {
      const started = Date.now();
      const result = await runCode({ source_code: "print('back')", raw: true }, "python");
      assert.equal(result.status.id, 3);
      assert.equal(result.stdout?.trim(), "back");
      assert.ok(Date.now() - started >= 1000, "it waited for the judge rather than answering at once");
    } finally {
      await reopened;
      await new Promise<void>((resolve) => judge.close(() => resolve()));
    }
  });
});

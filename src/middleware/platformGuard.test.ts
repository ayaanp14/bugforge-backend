import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { generateSignature } from "../lib/crypto.js";
import { platformGuard } from "./platformGuard.js";

const HOUR = 60 * 60 * 1000;

/** One request through the guard: 200 when it passed, else the refusal. */
function call(method: string, stamp: number | string, opts: { signature?: string; platform?: string } = {}): { status: number; code?: string } {
  const path = "/api/problems/two-sum";
  const timestamp = String(stamp);
  const headers = {
    "x-app-platform": opts.platform ?? "codekairo-web",
    "x-app-timestamp": timestamp,
    "x-app-signature": opts.signature ?? generateSignature(method, path, timestamp),
  };
  const out: { status: number; code?: string } = { status: 200 };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: { code?: string }) {
      if (body.code) out.code = body.code;
      return res;
    },
  } as unknown as Response;
  platformGuard({ method, path, headers } as unknown as Request, res, () => {});
  return out;
}

describe("platformGuard", () => {
  it("lets a read through whatever the caller's clock says (Googlebot's renderer runs hours behind)", () => {
    for (const offset of [0, -3 * HOUR, -20 * HOUR, 5 * HOUR]) {
      assert.equal(call("GET", Date.now() + offset).status, 200, `offset ${offset}`);
      assert.equal(call("HEAD", Date.now() + offset).status, 200, `offset ${offset}`);
    }
  });

  it("still holds a write to the minute, and names the reason so the client re-syncs", () => {
    assert.equal(call("POST", Date.now()).status, 200);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.deepEqual(call(method, Date.now() - HOUR), { status: 403, code: "timestamp" });
  });

  it("still checks a read's signature and platform", () => {
    const now = Date.now();
    assert.deepEqual(call("GET", now, { signature: "00".repeat(32) }), { status: 403, code: "signature" });
    assert.deepEqual(call("GET", now - HOUR, { signature: generateSignature("GET", "/api/other", String(now - HOUR)) }), { status: 403, code: "signature" });
    assert.equal(call("GET", now, { platform: "someone-else" }).status, 403);
  });
});

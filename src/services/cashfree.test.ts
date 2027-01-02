import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createOrder, webhookUrl } from "./cashfree.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("production orders name the webhook; localhost names none", () => {
  assert.equal(webhookUrl({ NODE_ENV: "production" }), "https://api.codekairo.com/api/billing/webhook");
  assert.equal(webhookUrl({ BACKEND_PUBLIC_URL: "https://api.example.com/" }), "https://api.example.com/api/billing/webhook");
  assert.equal(webhookUrl({ BACKEND_PUBLIC_URL: "http://localhost:3001" }), undefined);
  assert.equal(webhookUrl({}), undefined);
});

test("createOrder sends the webhook as order_meta.notify_url", async () => {
  process.env["CASHFREE_APP_ID"] = "app";
  process.env["CASHFREE_SECRET_KEY"] = "secret";
  let sent: any;
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ payment_session_id: "s", cf_order_id: 1 }), { status: 200 });
  }) as typeof fetch;
  await createOrder({
    orderId: "ck_1",
    amount: 99,
    currency: "INR",
    customer: { id: "u1", name: null, email: null, phone: null },
    returnUrl: "https://codekairo.com/pricing?order=ck_1",
    notifyUrl: webhookUrl({ NODE_ENV: "production" }),
  });
  assert.equal(sent.order_meta.notify_url, "https://api.codekairo.com/api/billing/webhook");
});

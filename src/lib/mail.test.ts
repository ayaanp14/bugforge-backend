import test from "node:test";
import assert from "node:assert/strict";

import { envelopeOf, mailConfigured, mailRoad, sendTransactional, type Envelope, type MailTransports } from "./mail.js";
import { sesConfigured, sesRequest } from "./ses.js";
import { brevoBody } from "./brevo.js";
import { unsubscribeHeaders, unsubscribeToken, unsubscribeUrl, verifyUnsubscribe } from "./unsubscribe.js";

/**
 * The provider order (SES first, Brevo second — the owner's call, 2026-12-08),
 * the two request shapes, and the reminders' one-click unsubscribe link.
 * No AWS and no network: the transports are injected.
 */

const MAIL = { to: "person@codekairo.com", subject: "Subject", html: "<p>hi</p>", text: "hi", tags: ["otp", "verify_email"] };
const PROD = { NODE_ENV: "production", BREVO_API_KEY: "k" } as unknown as NodeJS.ProcessEnv;

function recorder(ses: boolean, brevo: boolean) {
  const calls: string[] = [];
  const transports: MailTransports = {
    ses: async () => (calls.push("ses"), ses),
    brevo: async () => (calls.push("brevo"), brevo),
  };
  return { calls, transports };
}

test("SES is on in production unless switched off, and off elsewhere unless switched on", () => {
  assert.equal(sesConfigured({ NODE_ENV: "production" } as NodeJS.ProcessEnv), true);
  assert.equal(sesConfigured({ NODE_ENV: "production", SES: "off" } as NodeJS.ProcessEnv), false);
  // A developer's machine signed in to AWS must not start mailing real addresses.
  assert.equal(sesConfigured({ NODE_ENV: "development" } as NodeJS.ProcessEnv), false);
  assert.equal(sesConfigured({} as NodeJS.ProcessEnv), false);
  assert.equal(sesConfigured({ SES: "on" } as unknown as NodeJS.ProcessEnv), true);

  assert.deepEqual(mailRoad(PROD), ["SES", "Brevo"]);
  assert.deepEqual(mailRoad({ BREVO_API_KEY: "k" } as unknown as NodeJS.ProcessEnv), ["Brevo"]);
  assert.equal(mailConfigured({} as NodeJS.ProcessEnv), false);
});

test("SES is tried first, and Brevo is not called when SES takes the mail", async () => {
  const { calls, transports } = recorder(true, true);
  assert.equal(await sendTransactional(MAIL, PROD, transports), true);
  assert.deepEqual(calls, ["ses"]);
});

test("a mail SES refuses goes to Brevo", async () => {
  const { calls, transports } = recorder(false, true);
  assert.equal(await sendTransactional(MAIL, PROD, transports), true);
  assert.deepEqual(calls, ["ses", "brevo"]);
});

test("both refusing is a false, not a throw", async () => {
  const { calls, transports } = recorder(false, false);
  assert.equal(await sendTransactional(MAIL, PROD, transports), false);
  assert.deepEqual(calls, ["ses", "brevo"]);
});

test("with SES off, Brevo alone is tried; with neither, nothing is", async () => {
  const brevoOnly = recorder(true, true);
  assert.equal(await sendTransactional(MAIL, { BREVO_API_KEY: "k" } as unknown as NodeJS.ProcessEnv, brevoOnly.transports), true);
  assert.deepEqual(brevoOnly.calls, ["brevo"]);

  const none = recorder(true, true);
  assert.equal(await sendTransactional(MAIL, {} as NodeJS.ProcessEnv, none.transports), false);
  assert.deepEqual(none.calls, []);
});

test("a reserved address reaches no provider", async () => {
  const { calls, transports } = recorder(true, true);
  assert.equal(await sendTransactional({ ...MAIL, to: "e2e_one@codekairo.test" }, PROD, transports), false);
  assert.deepEqual(calls, []);
});

test("the envelope resolves the sender and reply-to, a mail's own Reply-To winning", () => {
  const env = envelopeOf(MAIL, {} as NodeJS.ProcessEnv);
  assert.equal(env.fromEmail, "no-reply@codekairo.com");
  assert.equal(env.fromName, "CodeKairo");
  assert.equal(env.replyTo, "support@codekairo.com");
  assert.equal(envelopeOf({ ...MAIL, replyTo: "applicant@college.edu" }, {} as NodeJS.ProcessEnv).replyTo, "applicant@college.edu");
  assert.equal(envelopeOf(MAIL, { MAIL_FROM_EMAIL: "hello@codekairo.com" } as unknown as NodeJS.ProcessEnv).fromEmail, "hello@codekairo.com");
});

test("SES is handed the sender, both bodies, the headers and filterable tags", () => {
  const envelope: Envelope = {
    ...envelopeOf(MAIL, {} as NodeJS.ProcessEnv),
    tags: ["reminder", "weekly digest!"],
    headers: { "List-Unsubscribe": "<https://api.codekairo.com/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
  const req = sesRequest(envelope);
  assert.equal(req.FromEmailAddress, '"CodeKairo" <no-reply@codekairo.com>');
  assert.deepEqual(req.Destination, { ToAddresses: ["person@codekairo.com"] });
  assert.deepEqual(req.ReplyToAddresses, ["support@codekairo.com"]);
  assert.equal(req.Content?.Simple?.Subject?.Data, "Subject");
  assert.equal(req.Content?.Simple?.Body?.Html?.Data, "<p>hi</p>");
  assert.equal(req.Content?.Simple?.Body?.Text?.Data, "hi");
  assert.deepEqual(req.Content?.Simple?.Headers, [
    { Name: "List-Unsubscribe", Value: "<https://api.codekairo.com/x>" },
    { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
  ]);
  // SES refuses tag values outside [A-Za-z0-9_-].
  assert.deepEqual(req.EmailTags, [
    { Name: "category", Value: "reminder" },
    { Name: "detail", Value: "weekly_digest_" },
  ]);
  // No headers and no tags means neither key, not empty lists.
  const bare = sesRequest({ ...envelopeOf(MAIL, {} as NodeJS.ProcessEnv), tags: undefined });
  assert.equal(bare.Content?.Simple?.Headers, undefined);
  assert.equal(bare.EmailTags, undefined);
  // A display name cannot break out of its quotes.
  assert.equal(sesRequest({ ...envelopeOf(MAIL, {} as NodeJS.ProcessEnv), fromName: 'Code"Kairo\\' }).FromEmailAddress, '"CodeKairo" <no-reply@codekairo.com>');
});

test("Brevo is handed the same headers", () => {
  const body = brevoBody({ ...envelopeOf(MAIL, {} as NodeJS.ProcessEnv), headers: { "List-Unsubscribe": "<u>" } });
  assert.deepEqual(body["headers"], { "List-Unsubscribe": "<u>" });
  assert.equal(brevoBody(envelopeOf(MAIL, {} as NodeJS.ProcessEnv))["headers"], undefined);
});

test("an unsubscribe link verifies only for its own account and kind", () => {
  const key = Buffer.alloc(32, 7);
  const token = unsubscribeToken("user_1", "weekly_digest", key);
  assert.equal(verifyUnsubscribe("user_1", "weekly_digest", token, key), true);
  // Another account, another kind, a tampered token, another key: all refused.
  assert.equal(verifyUnsubscribe("user_2", "weekly_digest", token, key), false);
  assert.equal(verifyUnsubscribe("user_1", "streak_at_risk", token, key), false);
  assert.equal(verifyUnsubscribe("user_1", "weekly_digest", token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), key), false);
  assert.equal(verifyUnsubscribe("user_1", "weekly_digest", token, Buffer.alloc(32, 8)), false);
  // Only the mailed kinds exist; anything else, or a missing part, is refused.
  assert.equal(verifyUnsubscribe("user_1", "daily_kata", token, key), false);
  assert.equal(verifyUnsubscribe("user_1", "toString", token, key), false);
  assert.equal(verifyUnsubscribe(undefined, "weekly_digest", token, key), false);
  assert.equal(verifyUnsubscribe("user_1", "weekly_digest", undefined, key), false);
  assert.equal(verifyUnsubscribe("user_1", "weekly_digest", ["a"], key), false);
});

test("the headers are RFC 8058's pair, naming the signed link", () => {
  const key = Buffer.alloc(32, 7);
  const url = unsubscribeUrl("user_1", "streak_at_risk", "https://api.codekairo.com", key);
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://api.codekairo.com/api/email/unsubscribe");
  assert.equal(parsed.searchParams.get("u"), "user_1");
  assert.equal(parsed.searchParams.get("k"), "streak_at_risk");
  assert.equal(verifyUnsubscribe("user_1", "streak_at_risk", parsed.searchParams.get("t"), key), true);
  assert.deepEqual(unsubscribeHeaders("user_1", "streak_at_risk", "https://api.codekairo.com", key), {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});

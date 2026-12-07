/**
 * Brevo (formerly Sendinblue) transactional email — the API's second mail
 * provider since 2026-12-08, behind Amazon SES (lib/ses.ts). lib/mail.ts
 * decides the order; this file only knows how to hand Brevo one message.
 *
 * Why a provider at all, when the codes and reminders once posted to a hosted
 * flow: a flow cannot report a bounce, cannot be authenticated as the domain,
 * and its published URL sat in this repository's history. The flow survives
 * only as the codes' last resort (auth-mail.ts).
 *
 * The API is one POST — https://developers.brevo.com/reference/sendtransacemail:
 *   POST https://api.brevo.com/v3/smtp/email
 *   api-key: <key>            (not Authorization/Bearer — Brevo's own header)
 *   { sender:{email,name}, to:[{email}], subject, htmlContent, textContent, headers? }
 *   → 201 { messageId }       (202 when scheduled, which we never do)
 *
 * The sending domain (codekairo.com) is DNS-authenticated on the account, so
 * any address on it sends. The free plan is 300 a day, shared with whatever
 * else uses the account — fine for a fallback, not for the primary.
 */
import type { Envelope } from "./mail.js";

const ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const SEND_TIMEOUT_MS = 10_000;

export function brevoConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env["BREVO_API_KEY"]);
}

/** Brevo's request body for one message, pure so its shape is pinned without a network. */
export function brevoBody(mail: Envelope): Record<string, unknown> {
  return {
    sender: { email: mail.fromEmail, name: mail.fromName },
    to: [{ email: mail.to }],
    replyTo: { email: mail.replyTo },
    subject: mail.subject,
    htmlContent: mail.html,
    textContent: mail.text,
    ...(mail.tags?.length ? { tags: mail.tags } : {}),
    ...(mail.headers && Object.keys(mail.headers).length ? { headers: mail.headers } : {}),
  };
}

/**
 * Hand one message to Brevo. Resolves true when it was accepted; never throws
 * and never tells the caller why (lib/mail.ts). The reason goes to the log.
 */
export async function sendViaBrevo(mail: Envelope, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const key = env["BREVO_API_KEY"];
  if (!key) return false;
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(brevoBody(mail)),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.ok) return true;
    // Brevo answers a failure with {code, message}; the message names the
    // real cause (an unverified sender, a daily cap) and is worth having in
    // the log rather than a bare status. The recipient is deliberately not
    // logged with it.
    let detail = "";
    try {
      const err = (await res.json()) as { code?: string; message?: string };
      detail = err?.message ? ` — ${err.code ?? "error"}: ${err.message}` : "";
    } catch {
      // A non-JSON body (a gateway page) is not worth a second failure.
    }
    console.error(`[brevo] ${res.status} sending "${mail.subject}"${detail}`);
  } catch (err) {
    console.error(`[brevo] send failed for "${mail.subject}":`, (err as Error)?.message ?? err);
  }
  return false;
}

/**
 * The one place in the API that hands a message to a mail provider.
 *
 * Everything else — the one-time codes and the welcome (auth-mail.ts), the
 * reminders (email.ts), honours, the ambassador application, the video
 * studio's notices — composes a message and calls `sendTransactional` here.
 *
 * Two providers, in order (the owner's call, 2026-12-08):
 *  1. **Amazon SES** (lib/ses.ts) — primary since production access was
 *     granted: 50,000 a day, the same AWS account and region as the API, and
 *     no key in the env (the instance role).
 *  2. **Brevo** (lib/brevo.ts, `BREVO_API_KEY`) — the provider until then,
 *     kept as the second road: a send SES refuses or times out on goes to
 *     Brevo, so one provider's bad minute never costs a sign-in code.
 * The one-time codes keep a third road of their own after both (the hosted
 * flow, auth-mail.ts); nothing else is worth rescuing that far.
 *
 * Never throws, and never tells the caller *why* a send failed: the callers
 * answer their client identically whether or not the mail left, so an address
 * cannot be probed through a delivery failure. The reason goes to the log.
 */
import { brevoConfigured, sendViaBrevo } from "./brevo.js";
import { sendViaSes, sesConfigured } from "./ses.js";

export interface TransactionalEmail {
  to: string;
  subject: string;
  html: string;
  /** The plain-text alternative. Always send one: a code-only mail that a
   *  client renders as text should still carry the code. */
  text: string;
  /** For filtering the providers' logs: the first is the category ("otp",
   *  "reminder"), the second the detail (the purpose, the reminder's kind). */
  tags?: string[];
  /** Where a reply goes, when not the support inbox: an internal notice about a person replies to that person. */
  replyTo?: string;
  /** Extra message headers — List-Unsubscribe on the reminders (lib/unsubscribe.ts). */
  headers?: Record<string, string>;
}

/** A message with its sender resolved, as both providers are handed it. */
export interface Envelope extends TransactionalEmail {
  fromEmail: string;
  fromName: string;
  replyTo: string;
}

/**
 * A no-reply From and the published support inbox as Reply-To: a code is not
 * a conversation, but a person who replies to one should still reach
 * someone. codekairo.com is verified on both providers (DKIM on SES and
 * Brevo), so any address on it sends.
 */
const DEFAULT_FROM_EMAIL = "no-reply@codekairo.com";
const DEFAULT_FROM_NAME = "CodeKairo";
const DEFAULT_REPLY_TO = "support@codekairo.com";

export function envelopeOf(mail: TransactionalEmail, env: NodeJS.ProcessEnv = process.env): Envelope {
  return {
    ...mail,
    fromEmail: env["MAIL_FROM_EMAIL"] || DEFAULT_FROM_EMAIL,
    fromName: env["MAIL_FROM_NAME"] || DEFAULT_FROM_NAME,
    replyTo: mail.replyTo || env["MAIL_REPLY_TO"] || DEFAULT_REPLY_TO,
  };
}

/** Whether any provider can send from this process. */
export function mailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return sesConfigured(env) || brevoConfigured(env);
}

/** The providers this process will try, in order — for the boot log. */
export function mailRoad(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...(sesConfigured(env) ? ["SES"] : []), ...(brevoConfigured(env) ? ["Brevo"] : [])];
}

/**
 * An address on a domain reserved never to exist (RFC 2606 / RFC 6761: the
 * `.test`, `.example`, `.invalid` and `.localhost` TLDs, and example.com /
 * .net / .org) — no mail to one can ever arrive, so none is sent.
 *
 * Local `.env` carries a real BREVO_API_KEY, and the Playwright suite (and
 * anyone testing a sign-up by hand) registers `*@codekairo.test` accounts:
 * each registration handed Brevo a verification mail it could only bounce,
 * spending the free plan's 300 a day and the sender's bounce reputation on
 * nothing (seen 2026-10-06). On SES a bounce counts against the account's
 * reputation the same way. Every sender checks this before any provider or
 * flow; outside production the code mail prints the code instead
 * (auth-mail.ts), which is the only way such an account can be verified.
 */
const RESERVED_TLDS = new Set(["test", "example", "invalid", "localhost"]);
const RESERVED_DOMAINS = ["example.com", "example.net", "example.org"];

export function isReservedAddress(email: string): boolean {
  const at = email.lastIndexOf("@");
  const domain = (at >= 0 ? email.slice(at + 1) : "").trim().toLowerCase().replace(/\.+$/, "");
  if (!domain) return false;
  if (RESERVED_TLDS.has(domain.slice(domain.lastIndexOf(".") + 1))) return true;
  return RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The providers, injectable so mail.test.ts can pin the order without AWS or a network. */
export interface MailTransports {
  ses: (mail: Envelope, env: NodeJS.ProcessEnv) => Promise<boolean>;
  brevo: (mail: Envelope, env: NodeJS.ProcessEnv) => Promise<boolean>;
}
const TRANSPORTS: MailTransports = { ses: sendViaSes, brevo: sendViaBrevo };

/** Hand one message to the first provider that takes it. Resolves true when one did. */
export async function sendTransactional(
  mail: TransactionalEmail,
  env: NodeJS.ProcessEnv = process.env,
  transports: MailTransports = TRANSPORTS,
): Promise<boolean> {
  // The callers check first; this is the last line, for any sender added later.
  if (isReservedAddress(mail.to)) return false;
  const envelope = envelopeOf(mail, env);
  if (sesConfigured(env)) {
    if (await transports.ses(envelope, env)) return true;
    if (brevoConfigured(env)) console.error(`[mail] SES did not take "${mail.subject}"; trying Brevo`);
  }
  if (brevoConfigured(env)) return transports.brevo(envelope, env);
  return false;
}

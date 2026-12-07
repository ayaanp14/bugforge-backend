/**
 * One-click unsubscribe for the reminder mail (RFC 8058), since 2026-12-08.
 *
 * Gmail and Yahoo ask a sender of regular mail for a `List-Unsubscribe`
 * header with a one-click POST, and mark down mail without one; the reminders
 * only said "turn them off under Profile → Reminders", which needs a sign-in.
 * Each reminder now carries a link that turns that one kind off for that one
 * account (routes/unsubscribe.ts), with no sign-in.
 *
 * The link is the account id, the kind and an HMAC of both under a label of
 * its own beneath JWT_SECRET, so it cannot be forged for someone else's
 * account and cannot pass for any other token. It never expires: all it can
 * ever do is switch a reminder off, which the owner can switch back on.
 *
 * Never on a one-time code or the welcome: those are not mail anyone
 * subscribed to.
 */
import crypto from "node:crypto";
import { JWT_SECRET } from "./secrets.js";

/** The reminder kinds that are mailed, and the User column each turns off. */
export const UNSUBSCRIBABLE = {
  streak_at_risk: "remindStreak",
  weekly_digest: "weeklyDigest",
} as const;
export type UnsubscribeKind = keyof typeof UNSUBSCRIBABLE;
export type ReminderColumn = (typeof UNSUBSCRIBABLE)[UnsubscribeKind];

/** What a kind is called on the page a person lands on. */
export const KIND_LABELS: Record<UnsubscribeKind, string> = {
  streak_at_risk: "streak reminders",
  weekly_digest: "the weekly digest",
};

export function isUnsubscribeKind(kind: unknown): kind is UnsubscribeKind {
  return typeof kind === "string" && Object.prototype.hasOwnProperty.call(UNSUBSCRIBABLE, kind);
}

const KEY = crypto.createHmac("sha256", JWT_SECRET).update("mail-unsubscribe:v1").digest();

/** 128 bits of the HMAC, base64url: short enough for a link, far past guessing. */
export function unsubscribeToken(userId: string, kind: UnsubscribeKind, key: Buffer = KEY): string {
  return crypto.createHmac("sha256", key).update(`${userId}\n${kind}`).digest().subarray(0, 16).toString("base64url");
}

export function verifyUnsubscribe(userId: unknown, kind: unknown, token: unknown, key: Buffer = KEY): kind is UnsubscribeKind {
  if (typeof userId !== "string" || !userId || userId.length > 64 || !isUnsubscribeKind(kind) || typeof token !== "string") return false;
  const expected = Buffer.from(unsubscribeToken(userId, kind, key));
  const given = Buffer.from(token);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const API_ORIGIN = (process.env["BACKEND_PUBLIC_URL"] ?? "https://api.codekairo.com").replace(/\/+$/, "");

export function unsubscribeUrl(userId: string, kind: UnsubscribeKind, origin: string = API_ORIGIN, key: Buffer = KEY): string {
  const q = new URLSearchParams({ u: userId, k: kind, t: unsubscribeToken(userId, kind, key) });
  return `${origin}/api/email/unsubscribe?${q.toString()}`;
}

/** The two headers RFC 8058 asks for: the link, and that a POST to it is the whole unsubscribe. */
export function unsubscribeHeaders(userId: string, kind: UnsubscribeKind, origin: string = API_ORIGIN, key: Buffer = KEY): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl(userId, kind, origin, key)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

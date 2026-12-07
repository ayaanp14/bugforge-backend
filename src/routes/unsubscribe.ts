import { Router, type Request, type Response } from "express";
import { prisma } from "../lib/prisma.js";
import { FRONTEND_URL } from "../lib/sites.js";
import { KIND_LABELS, UNSUBSCRIBABLE, verifyUnsubscribe, type UnsubscribeKind } from "../lib/unsubscribe.js";
import { invalidateMe } from "../services/me.js";

/**
 * /api/email/unsubscribe — the link in a reminder's List-Unsubscribe header
 * and footer (lib/unsubscribe.ts). Mounted ahead of the platform guard: a
 * mail client posting the one-click request cannot sign it, and the signed
 * link is its own proof.
 *
 * GET only shows a button; POST unsubscribes. RFC 8058 asks for exactly that,
 * because mail scanners and link previews fetch every URL in a message — a
 * GET that unsubscribed would switch reminders off for people who never
 * clicked. Gmail and Yahoo send the POST themselves from their own
 * "Unsubscribe" button, with `List-Unsubscribe=One-Click` as the body, which
 * nothing here needs to read.
 *
 * A link that does not verify gets the same 400 page whatever was wrong with
 * it, so the endpoint says nothing about which accounts exist.
 */
const router = Router();

/**
 * The API's content policy denies everything (middleware/security-headers);
 * these two pages need their own inline styles and a form that posts back
 * here, and nothing else.
 */
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function page(res: Response, status: number, title: string, body: string): void {
  res
    .status(status)
    .set({ "Content-Security-Policy": PAGE_CSP, "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" })
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<meta name="robots" content="noindex"><title>${title} — CodeKairo</title>` +
        `<style>body{margin:0;font:16px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111;background:#fafafa}` +
        `main{max-width:440px;margin:12vh auto;padding:32px;background:#fff;border:1px solid #e5e5e5;border-radius:8px}` +
        `h1{font-size:20px;margin:0 0 12px}p{margin:0 0 16px;color:#333}a{color:#0068CC}` +
        `button{font:inherit;font-weight:600;color:#fff;background:#111;border:0;border-radius:6px;padding:10px 18px;cursor:pointer}</style>` +
        `</head><body><main>${body}</main></body></html>`,
    );
}

const MANAGE = `<p>Change any reminder under <a href="${FRONTEND_URL}/profile">Profile → Reminders</a>.</p>`;

function invalid(res: Response): void {
  page(res, 400, "Link not valid", `<h1>This link is not valid</h1><p>It may have been cut short when it was copied.</p>${MANAGE}`);
}

function readLink(req: Request): { userId: string; kind: UnsubscribeKind } | null {
  const { u, k, t } = req.query;
  return verifyUnsubscribe(u, k, t) ? { userId: u as string, kind: k } : null;
}

router.get("/", (req, res) => {
  const link = readLink(req);
  if (!link) return invalid(res);
  page(
    res,
    200,
    "Unsubscribe",
    `<h1>Stop ${KIND_LABELS[link.kind]}?</h1><p>You won't get ${KIND_LABELS[link.kind]} by email any more. In-app notifications are not affected.</p>` +
      `<form method="post"><button type="submit">Unsubscribe</button></form>`,
  );
});

router.post("/", async (req, res) => {
  const link = readLink(req);
  if (!link) return invalid(res);
  // updateMany: an account deleted since the mail went out is 0 rows, not a throw.
  const { count } = await prisma.user.updateMany({ where: { id: link.userId }, data: { [UNSUBSCRIBABLE[link.kind]]: false } });
  // /api/me carries the reminder switches; the profile must not show the old value.
  if (count) invalidateMe(link.userId);
  page(res, 200, "Unsubscribed", `<h1>You're unsubscribed</h1><p>You won't get ${KIND_LABELS[link.kind]} by email any more.</p>${MANAGE}`);
});

export default router;

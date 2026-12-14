import { escapeHtml } from "./mail-design.js";
import type { TransactionalEmail } from "./mail.js";
import type { NotificationInput } from "../services/notifications.js";

/**
 * The mail the team gets when someone applies to the ambassador programme
 * (routes/campus.ts). An application used to reach nobody: the row was saved,
 * a line went to the server log, and the page's "we reply either way" rested
 * on someone remembering to look.
 *
 * It is an internal notice, so plain markup rather than the welcome mail's
 * design. Every value is what a stranger typed into a public form: escaped in
 * the HTML, and a link only when `applicantLink` accepts it. Reply-To is the
 * applicant, so answering the mail answers them.
 */

const CAMPUS_INBOX = "support@codekairo.com";

export interface CampusApplication {
  name: string;
  email: string;
  college: string;
  why: string;
  phone: string | null;
  city: string | null;
  graduationYear: string | null;
  linkedin: string | null;
  instagram: string | null;
  reach: string | null;
}

/**
 * A profile field as something safe to click, or null to show it as text. The
 * form takes anything: a full URL, "linkedin.com/in/x", a bare "@handle". Only
 * http(s) passes, which is what keeps a `javascript:` value out of an href; the
 * admin panel draws these links too (routes/admin.ts).
 */
export function applicantLink(raw: string | null): string | null {
  const value = raw?.trim();
  if (!value || /\s/.test(value)) return null;
  const url = /^https?:\/\//i.test(value) ? value : /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\//i.test(value) ? `https://${value}` : null;
  if (!url) return null;
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

/** One line, however the fields were typed: the form's values are not trusted to hold no newlines. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The bell notice each admin account gets for an application (2026-12-14,
 * the owner's ask: the mail goes to the support inbox, which is not where
 * they look). One per application — the id in the type makes it distinct —
 * and `campus_application:` is a pushed type (lib/push.ts), so it reaches a
 * phone or a closed browser too. The words are a stranger's, but the bell
 * renders text, never HTML.
 */
export function campusApplicationNotice(app: Pick<CampusApplication, "name" | "college" | "city">, applicationId: string): NotificationInput {
  const where = [oneLine(app.college), app.city ? oneLine(app.city) : null].filter(Boolean).join(", ");
  return {
    type: `campus_application:${applicationId}`,
    title: `New ambassador application: ${oneLine(app.name).slice(0, 80)}`,
    body: `${where.slice(0, 160)}. Open the admin panel to review it.`,
    href: "/admin?tab=ambassadors",
  };
}

export function campusApplicationMail(app: CampusApplication, adminUrl: string): TransactionalEmail {
  const rows: Array<[string, string | null, string | null]> = [
    ["Name", app.name, null],
    ["Email", app.email, `mailto:${encodeURIComponent(app.email).replace(/%40/g, "@")}`],
    ["Phone / WhatsApp", app.phone, null],
    ["City", app.city, null],
    ["College", app.college, null],
    ["Graduating in", app.graduationYear, null],
    ["LinkedIn", app.linkedin, applicantLink(app.linkedin)],
    ["Instagram", app.instagram, applicantLink(app.instagram)],
    ["Clubs and groups they can reach", app.reach, null],
    ["What they would run in their first month", app.why, null],
  ];
  const filled = rows.filter((row): row is [string, string, string | null] => Boolean(row[1]));

  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111111;max-width:640px">
<p style="margin:0 0 16px">New ambassador application.</p>
${filled.map(([label, value, href]) => {
    const shown = escapeHtml(value).replace(/\r?\n/g, "<br>");
    return `<p style="margin:0 0 12px"><span style="color:#666666;font-size:12px">${escapeHtml(label)}</span><br>${href ? `<a href="${escapeHtml(href)}">${shown}</a>` : shown}</p>`;
  }).join("\n")}
<p style="margin:20px 0 0"><a href="${escapeHtml(adminUrl)}">Review it in the admin panel</a>. Replying to this mail goes to the applicant.</p>
</div>`;

  const text = [
    "New ambassador application.",
    "",
    ...filled.map(([label, value]) => `${label}: ${value}`),
    "",
    `Review it in the admin panel: ${adminUrl}`,
    "Replying to this mail goes to the applicant.",
  ].join("\n");

  return {
    to: CAMPUS_INBOX,
    replyTo: app.email,
    subject: `New ambassador application: ${oneLine(app.name)}, ${oneLine(app.college)}`,
    html,
    text,
    tags: ["campus-application"],
  };
}

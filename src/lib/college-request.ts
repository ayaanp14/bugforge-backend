import { escapeHtml } from "./mail-design.js";
import type { TransactionalEmail } from "./mail.js";
import type { NotificationInput } from "../services/notifications.js";

/**
 * A college asking for a free placement mock drive (the /colleges form;
 * routes/campus.ts saves it). Pure rules: what the form may send, the mail
 * the team gets, the bell notice.
 *
 * Why the form exists (2026-12-21): 295 placement offices were written to
 * twice and none had asked for it, so none of those lists may go through SES
 * (AWS allows it for members and people who opted in). An officer who ticks
 * the updates box here has opted in, and `updatesText` keeps the sentence
 * they ticked, as the page showed it — the proof AWS or the officer can ask
 * for. The box is optional: a drive is never conditional on it.
 */

export const COLLEGE_STATUSES = ["new", "contacted", "scheduled", "done", "declined"] as const;
export type CollegeStatus = (typeof COLLEGE_STATUSES)[number];
export const isCollegeStatus = (value: unknown): value is CollegeStatus => typeof value === "string" && (COLLEGE_STATUSES as readonly string[]).includes(value);

/** More than any one campus sends to a drive; past it the number is a typo. */
export const MAX_STUDENTS = 20_000;

export interface CollegeRequest {
  name: string;
  email: string;
  college: string;
  designation: string | null;
  phone: string | null;
  city: string | null;
  students: number | null;
  preferredWeek: string | null;
  note: string | null;
  /** The consent sentence as the page showed it, when the box was ticked; null when it was not. */
  updatesText: string | null;
}

/** Trimmed, control characters out (newlines kept only where `multiline`), capped; blank is absent. */
function text(raw: unknown, max: number, multiline = false): string | null {
  if (typeof raw !== "string") return null;
  const clean = (multiline ? raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ") : raw.replace(/[\s\u0000-\u001f\u007f]+/g, " ")).trim();
  return clean ? clean.slice(0, max) : null;
}

/** The campus form's loose address rule: a person replies to it, so a rare real address must not be refused. */
function email(raw: unknown): string | null {
  const value = text(raw, 254);
  return value && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(value) ? value.toLowerCase() : null;
}

/** "250", 250 or "1,200" → a count; anything else a person could mean nothing by → null. */
function count(raw: unknown): number | null | "bad" {
  if (raw === undefined || raw === null || raw === "") return null;
  const digits = String(raw).trim().replace(/,/g, "");
  if (!digits) return null;
  if (!/^\d{1,6}$/.test(digits)) return "bad";
  const n = Number(digits);
  return n >= 1 && n <= MAX_STUDENTS ? n : "bad";
}

export type ParsedCollegeRequest = { ok: true; value: CollegeRequest } | { ok: false; error: string };

export function parseCollegeRequest(body: unknown): ParsedCollegeRequest {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const name = text(b["name"], 120);
  const address = email(b["email"]);
  const college = text(b["college"], 200);
  const missing = [!name && "your name", !address && "a valid email address", !college && "your college"].filter(Boolean);
  if (!name || !address || !college) return { ok: false, error: `Please add ${missing.join(", ")}.` };
  const students = count(b["students"]);
  if (students === "bad") return { ok: false, error: `Enter the number of students as a number from 1 to ${MAX_STUDENTS.toLocaleString("en-IN")}.` };
  return {
    ok: true,
    value: {
      name,
      email: address,
      college,
      designation: text(b["designation"], 120),
      phone: text(b["phone"], 32),
      city: text(b["city"], 120),
      students,
      preferredWeek: text(b["preferredWeek"], 120),
      note: text(b["note"], 1500, true),
      updatesText: b["updates"] === true ? text(b["updatesText"], 400) : null,
    },
  };
}

/** Where the first two college mails told officers to reply, so it is the inbox that is watched. */
const COLLEGE_INBOX = "admin@codekairo.com";

export function collegeRequestNotice(req: Pick<CollegeRequest, "name" | "college" | "city" | "students">, id: string): NotificationInput {
  const where = [req.college, req.city].filter(Boolean).join(", ").slice(0, 160);
  return {
    type: `college_request:${id}`,
    title: `Mock drive request: ${req.college.slice(0, 80)}`,
    body: `${req.name.slice(0, 80)}, ${where}${req.students ? ` · about ${req.students} students` : ""}. Open the admin panel to reply.`,
    href: "/admin?tab=colleges",
  };
}

/** The team's copy. Every value is a stranger's: escaped in the HTML, one line in the subject. */
export function collegeRequestMail(req: CollegeRequest, adminUrl: string): TransactionalEmail {
  const rows: Array<[string, string | null]> = [
    ["Name", req.name],
    ["Role", req.designation],
    ["Email", req.email],
    ["Phone", req.phone],
    ["College", req.college],
    ["City", req.city],
    ["Students", req.students ? String(req.students) : null],
    ["Preferred week", req.preferredWeek],
    ["Note", req.note],
    ["Agreed to email updates", req.updatesText ? "Yes" : "No"],
  ];
  const filled = rows.filter((row): row is [string, string] => Boolean(row[1]));
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111111;max-width:640px">
<p style="margin:0 0 16px">A college asked for a placement mock drive.</p>
${filled.map(([label, value]) => `<p style="margin:0 0 12px"><span style="color:#666666;font-size:12px">${escapeHtml(label)}</span><br>${escapeHtml(value).replace(/\n/g, "<br>")}</p>`).join("\n")}
<p style="margin:20px 0 0"><a href="${escapeHtml(adminUrl)}">Open it in the admin panel</a>. Replying to this mail goes to the officer.</p>
</div>`;
  const plain = ["A college asked for a placement mock drive.", "", ...filled.map(([label, value]) => `${label}: ${value}`), "", `Open it in the admin panel: ${adminUrl}`, "Replying to this mail goes to the officer."].join("\n");
  return {
    to: COLLEGE_INBOX,
    replyTo: req.email,
    subject: `Mock drive request: ${req.college.slice(0, 120)}`,
    html,
    text: plain,
    tags: ["college-request"],
  };
}

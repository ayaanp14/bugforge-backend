import test from "node:test";
import assert from "node:assert/strict";

import { collegeRequestMail, collegeRequestNotice, isCollegeStatus, parseCollegeRequest } from "./college-request.js";
import { isPushed } from "./push.js";

const BODY = { name: " Dr. Meera Iyer ", email: "TPO@College.ac.in", college: "Example Institute of Technology" };
const parsed = (extra: Record<string, unknown> = {}) => {
  const r = parseCollegeRequest({ ...BODY, ...extra });
  assert.ok(r.ok);
  return r.value;
};

test("three fields are enough, tidied; the rest are null when blank", () => {
  assert.deepEqual(parsed({ phone: "  ", students: "" }), {
    name: "Dr. Meera Iyer", email: "tpo@college.ac.in", college: "Example Institute of Technology",
    designation: null, phone: null, city: null, students: null, preferredWeek: null, note: null, updatesText: null,
  });
});

test("what is missing is named", () => {
  assert.deepEqual(parseCollegeRequest({}), { ok: false, error: "Please add your name, a valid email address, your college." });
  assert.deepEqual(parseCollegeRequest({ ...BODY, email: "not an address" }), { ok: false, error: "Please add a valid email address." });
  assert.equal(parseCollegeRequest(null).ok, false);
});

test("students is a sensible count or refused, never silently dropped", () => {
  assert.equal(parsed({ students: "1,200" }).students, 1200);
  assert.equal(parsed({ students: 250 }).students, 250);
  for (const students of ["about 200", "-5", "0", "999999", "12.5"]) assert.equal(parseCollegeRequest({ ...BODY, students }).ok, false, students);
});

test("updates need the box ticked, and keep the sentence that was shown", () => {
  const updatesText = "Email me about drives.";
  assert.equal(parsed({ updates: true, updatesText }).updatesText, updatesText);
  // The sentence without the tick, a truthy non-true value, the tick without a sentence: none is consent.
  assert.equal(parsed({ updatesText }).updatesText, null);
  assert.equal(parsed({ updates: "false", updatesText }).updatesText, null);
  assert.equal(parsed({ updates: true }).updatesText, null);
});

test("the mail goes to the watched inbox and a reply to the officer", () => {
  const mail = collegeRequestMail(parsed({ students: 200, preferredWeek: "Second week of January" }), "https://codekairo.com/admin?tab=colleges");
  assert.equal(mail.to, "admin@codekairo.com");
  assert.equal(mail.replyTo, "tpo@college.ac.in");
  assert.ok(mail.text.includes("Students: 200") && mail.text.includes("Agreed to email updates: No") && !mail.text.includes("Phone"));
});

test("what a stranger typed cannot become markup or a second subject line", () => {
  const mail = collegeRequestMail(parsed({ college: "<img src=x>\r\nBcc: a@b.c", note: "<script>x</script>\nline two" }), "https://codekairo.com/admin");
  assert.ok(!mail.html.includes("<img") && !mail.html.includes("<script") && mail.html.includes("<br>line two"));
  assert.ok(!/[\r\n]/.test(mail.subject));
});

test("the notice is one per request, pushed, and opens the admin tab", () => {
  const notice = collegeRequestNotice(parsed({ city: "Pune", students: 80 }), "r1");
  assert.equal(notice.type, "college_request:r1");
  assert.ok(isPushed(notice.type));
  assert.equal(notice.href, "/admin?tab=colleges");
  assert.ok(notice.body.includes("Pune · about 80 students"));
});

test("statuses", () => {
  assert.ok(isCollegeStatus("scheduled"));
  assert.ok(!isCollegeStatus("pending"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { contentCardFor, contentCardUrl, lessonFaq, summarise, titles, trackDescription } from "./seo.js";

// The meta description of every content page — a problem statement, a bug
// report, a lesson — comes through here, and the SPA's lib/seo/summary is
// the same function. Pin the behaviour both must share.

test("a short text is returned whole, markup stripped", () => {
  assert.equal(summarise("Given `nums`, return **indices**."), "Given nums, return indices.");
  // "<" inside inline code is literal, not the start of a tag to strip.
  assert.equal(
    summarise("A peak index `p` with `0 < p < n - 1` and `arr[p] > arr[p + 1]`."),
    "A peak index p with 0 < p < n - 1 and arr[p] > arr[p + 1].",
  );
  assert.equal(summarise("Code like `a * b` stays; <b>tags</b> go."), "Code like a * b stays; tags go.");
  assert.equal(summarise("", "fallback"), "fallback");
});

test("whole sentences up to the limit, ending on one", () => {
  const out = summarise("The first sentence is here and it has some length to it. The second sentence follows the first one closely. The third one is long enough to push the total past the limit of the description by a comfortable margin, surely.");
  assert.equal(out, "The first sentence is here and it has some length to it. The second sentence follows the first one closely.");
});

test("a decimal, a version or an abbreviation is not a sentence boundary", () => {
  const text = "Add a Desk Lamp ($40.00) to the cart and the total goes NEGATIVE on larger carts, e.g. with three items. It shows $0.00 in staging but a small positive number in prod. More words follow here to make the text longer than the limit allows for.";
  const out = summarise(text);
  assert.ok(out.startsWith("Add a Desk Lamp ($40.00) to the cart"), out);
  assert.ok(out.endsWith("."), out);
  assert.ok(out.length <= 158, String(out.length));
});

test("one long sentence is cut on a word with an ellipsis", () => {
  const out = summarise("word ".repeat(80).trim() + ".");
  assert.ok(out.endsWith("…"));
  assert.ok(out.length <= 158);
});

/*
 * The title templates. The SPA's src/lib/seo/titles.ts holds the same
 * functions and its e2e suite compares a rendered page's title with the
 * HTML the edge served; these pin the shapes so a change here is a
 * deliberate one made in both places.
 */
test("every content page kind has a title with its intent first and the brand where it fits", () => {
  assert.equal(titles.problem("Two Sum", "Easy"), "Two Sum — Solution in Python, Java & C++ — CodeKairo");
  assert.equal(titles.topicHub("Arrays", 343), "Arrays Coding Problems: 343 Questions with Solutions");
  assert.equal(titles.companyHub("Google", 57), "Google Coding Interview Questions: 57 Tagged Problems");
  // A service company hires through an online test: "accenture coding questions" is the search.
  assert.equal(titles.companyHub("Accenture", 29, true), "Accenture Coding Questions: 29 Problems with Solutions");
  // A company's process, as searched: a service company recruits, a product company interviews.
  assert.equal(titles.simulation("TCS", "service", 4), "TCS Recruitment Process: 4 Rounds Explained — CodeKairo");
  assert.equal(titles.simulation("Google", "product", 5), "Google Interview Process: 5 Rounds Explained — CodeKairo");
  assert.equal(titles.simulations(25), "Recruitment Process of 25 Companies, Round by Round");
  assert.equal(titles.companies(80), "Company-Wise Coding Questions & Placement Prep: 80 Companies");
  // A system design practice problem: the problem's name, then the kind of page; a long name drops to the short suffix.
  assert.equal(titles.designProblem("Design a URL Shortener"), "Design a URL Shortener: System Design Interview Practice");
  assert.equal(titles.designProblem("Design a Notification System"), "Design a Notification System: System Design Practice");
  // A SQL problem's story title, then the technique searched for.
  assert.equal(titles.sqlProblem("Second Best Innings Score", "Window Functions"), "Second Best Innings Score — SQL Window Functions Problem");
  assert.equal(titles.bugHunt("The Checkout Meltdown", "JavaScript"), "The Checkout Meltdown — JavaScript Bug Hunt — CodeKairo");
  assert.equal(titles.bugHub("JavaScript", 105, "language"), "JavaScript Debugging Practice: 105 Bug Hunts on Real Code");
  assert.equal(titles.bugHub("Database", 29, "category"), "Database Bug Hunts: 29 Debugging Challenges — CodeKairo");
  assert.equal(titles.aptitudeCategory("Quantitative Aptitude", 517), "517 Quantitative Aptitude Questions with Solutions");
  assert.equal(titles.aptitudeTopic("Percentages"), "Percentages Aptitude Questions with Solutions — CodeKairo");
  assert.equal(titles.aptitudeQuestion("Remainder of a large power", "Number System"), "Remainder of a large power — Number System Question & Answer");
  assert.equal(titles.studyTrack("Java", 138), "Learn Java: Free Java Tutorial in 138 Lessons — CodeKairo");
  assert.equal(titles.studyLesson("Records", "Java", false), "Records — Java lesson — CodeKairo");
  assert.equal(titles.studyLesson("Module test", "Java", true), "Module test — Java checkpoint — CodeKairo");
  // A lesson with an authored search title is titled by it alone.
  assert.equal(titles.studyLesson("JDK, JRE and JVM — the three layers", "Java", false, "What Is the JVM? JDK vs JRE vs JVM Explained"), "What Is the JVM? JDK vs JRE vs JVM Explained — CodeKairo");
  assert.equal(titles.studyLesson("Records", "Java", false, null), "Records — Java lesson — CodeKairo");
  // A pattern is titled as its guide and its mock; a CodeKairo paper follows no company.
  assert.equal(titles.test("TCS NQT — Foundation", "TCS"), "TCS NQT — Foundation: Pattern, Syllabus & Mock Test");
  assert.equal(titles.test("Foundation", "Infosys"), "Foundation (Infosys): Pattern, Syllabus & Mock Test");
  assert.equal(titles.test("Thirty-Minute Sprint", "CodeKairo"), "Thirty-Minute Sprint — Free Mock Test — CodeKairo");
  assert.equal(titles.skillTest("Java", "Basic"), "Java Certification Test (Basic) — CodeKairo");
  // The longest skill still fits the 60-character budget, without the brand.
  assert.equal(titles.skillTest("Problem Solving (DSA)", "Intermediate"), "Problem Solving (DSA) Certification Test (Intermediate)");
  // An interview experience is titled as it is searched: company, role, then the year and how they came in.
  assert.equal(titles.experience("Amazon", "SDE Intern", 2025, "Off Campus"), "Amazon SDE Intern Interview Experience (2025, Off Campus)");
  assert.equal(titles.experience("Zoho", "MTS", 2026, null), "Zoho MTS Interview Experience (2026) — CodeKairo");
  // Too long for 60: the channel goes, then the year, and the role only when nothing else fits.
  assert.equal(titles.experience("Goldman Sachs", "Summer Analyst", 2025, "Off Campus"), "Goldman Sachs Summer Analyst Interview Experience (2025)");
  assert.equal(
    titles.experience("Intercontinental Exchange", "Full Stack Software Engineer", 2025, "Off Campus"),
    "Intercontinental Exchange Interview Experience (2025)",
  );
});

test("a track's description fits a results page and the SPA's copy of it", () => {
  const d = trackDescription("Java", 20, 138, "OpenJDK 18");
  assert.equal(d, "Learn Java free: 138 lessons in 20 modules, from first programs to interview questions, with exercises judged on OpenJDK 18 and a certificate.");
  // The longest runtime name the tracks use still fits.
  assert.ok(trackDescription("JavaScript", 16, 96, "Clang 18 · C++20").length <= 160);
});

test("a lesson's FAQ is its direct answer first, then its common questions", () => {
  assert.deepEqual(lessonFaq(null), {});
  assert.deepEqual(lessonFaq({ title: "t", description: "d", question: null, answer: null, faq: [] }), {});
  assert.deepEqual(lessonFaq({ title: "t", description: "d", question: "What is the JVM?", answer: "A machine.", faq: [{ q: "Why?", a: "Because." }] }), {
    faq: [
      { q: "What is the JVM?", a: "A machine." },
      { q: "Why?", a: "Because." },
    ],
  });
});

/*
 * The content pages' link-preview cards (lib/content-card): drawn from the
 * page's own head, only for the five kinds that have one, at an address the
 * SPA's lib/content-card rebuilds from the path alone.
 */
test("a content page's preview card says what its head says, and hubs keep the site's card", () => {
  type Head = Parameters<typeof contentCardFor>[1];
  const problem = { path: "/problems/two-sum", title: titles.problem("Two Sum", "Easy"), description: "", crumb: "Two Sum", facts: { difficulty: "Easy", keywords: ["Array", "Hash Table", "Math"] } } as Head;
  const card = contentCardFor("/problems/two-sum", problem);
  assert.equal(card?.kind, "problem");
  assert.equal(card?.title, "Two Sum");
  assert.equal(card?.eyebrow, "Easy · Array · Hash Table");
  const lesson = { path: "/study-plans/java/if-else", title: titles.studyLesson("if, else", "Java", false, "Java If-Else Statements"), description: "", crumb: "if, else", facts: { language: "Java", minutes: 12 } } as Head;
  assert.equal(contentCardFor("/study-plans/java/if-else", lesson)?.title, "Java If-Else Statements");
  // Hubs have cards too since 2026-10-01; the index pages still do not.
  const hub = { path: "/challenges/arrays", title: "Arrays", description: "", crumb: "Arrays", facts: { count: 120 } } as Head;
  assert.equal(contentCardFor("/challenges/arrays", hub)?.facts[0]?.value, "120");
  assert.equal(contentCardFor("/bug-hunts/javascript", { ...hub, path: "/bug-hunts/javascript" })?.label, "Bug hunts");
  assert.equal(contentCardFor("/roadmap", { ...hub, path: "/roadmap" }), null);
  // The title is in the address, so a retitled page gets a new picture; the brand suffix does not count.
  assert.match(contentCardUrl("/problems/two-sum", "Two Sum"), /\/api\/seo\/card\.png\?path=%2Fproblems%2Ftwo-sum&d=1&v=[0-9a-z]+$/);
  assert.equal(contentCardUrl("/problems/two-sum", "Two Sum — CodeKairo"), contentCardUrl("/problems/two-sum", "Two Sum"));
  assert.notEqual(contentCardUrl("/problems/two-sum", "Two Sum II"), contentCardUrl("/problems/two-sum", "Two Sum"));
});

test("the brand is added only where the whole title fits in 60 characters", () => {
  const long = titles.problem("Find First and Last Position of Element in Sorted Array", "Medium");
  // Past the budget with any dash suffix: the name keeps " Solution", no brand.
  assert.equal(long, "Find First and Last Position of Element in Sorted Array Solution");
  for (const t of [titles.problem("Two Sum", "Easy"), titles.test("Sprint", "CodeKairo"), titles.aptitudeTopic("Percentages")]) {
    assert.ok(t.endsWith(" — CodeKairo") && t.length <= 60, t);
  }
});

test("a long item title sheds its suffix a step at a time, down to the bare name", () => {
  assert.equal(titles.problem("Kth Smallest Element in a Sorted Matrix", "Medium"), "Kth Smallest Element in a Sorted Matrix — Problem & Solution");
  assert.equal(titles.aptitudeQuestion("Statement and assumption: the advertisement", "Mathematical Reasoning"), "Statement and assumption: the advertisement — Answer");
  assert.equal(titles.sqlProblem("Apple: Subscription Billing Lapses Recovered in the Grace Period", "Window Functions"), "Apple: Subscription Billing Lapses Recovered in the Grace Period");
  assert.equal(titles.bugHunt("Three Runs Deep Is Not Deep Enough for the Retry Queue Here", "Python"), "Three Runs Deep Is Not Deep Enough for the Retry Queue Here");
  const name = "Number of Sub-arrays of Size K and Average Greater than or Equal to Threshold";
  assert.equal(titles.problem(name, "Medium"), name);
});

test("two aptitude questions of one topic never share a title", () => {
  assert.notEqual(titles.aptitudeQuestion("Successive discounts", "Percentages"), titles.aptitudeQuestion("Percentage points", "Percentages"));
});

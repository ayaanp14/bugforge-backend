import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { adminEmails, optionalAuth } from "../middleware/auth.js";
import { ownerEmails } from "../lib/plans.js";
import { publicFormLimiter } from "../middleware/rate-limit.js";
import { BOT_SIGNAL_ERROR, botSignal } from "../lib/bot-check.js";
import { CAMPUS_APPLIED, createNotification, createNotificationOnce, type NotificationInput } from "../services/notifications.js";
import { sendTransactional } from "../lib/mail.js";
import { campusApplicationMail, campusApplicationNotice, type CampusApplication } from "../lib/campus-application-mail.js";
import { FRONTEND_URL } from "../lib/sites.js";
import { collegeRequestMail, collegeRequestNotice, parseCollegeRequest } from "../lib/college-request.js";

/**
 * Campus ambassador applications, and colleges asking for a mock drive.
 *
 * Open to signed-out visitors: the programme is advertised on the landing page,
 * and asking someone to create an account before they can express interest
 * loses most of them. `optionalAuth` attaches the user when there is one, so an
 * existing account gets linked without being required.
 */

const router = Router();

/**
 * A bell notice (and a push, lib/push.ts) on every account that may open the
 * admin panel — ADMIN_EMAIL and the owners, the same list isAdminEmail reads.
 * Never throws: the row is saved whatever happens here.
 */
async function notifyAdmins(notice: NotificationInput): Promise<void> {
  try {
    const emails = [...new Set([...adminEmails(), ...ownerEmails()])];
    const admins = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
    await Promise.all(admins.map((admin) => createNotification(admin.id, notice)));
  } catch (err) {
    console.error(`[campus] could not notify the admins (${notice.type}):`, (err as Error).message);
  }
}

/** Trim, cap, and treat blank as absent — an empty string is not a value. */
function text(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

/**
 * Deliberately permissive.
 *
 * This is the front door of a marketing programme, not an auth boundary — the
 * address is only ever used to reply to a human. A strict pattern here rejects
 * real addresses (long TLDs, plus-addressing, unicode domains) and the cost of
 * that is a lost applicant, whereas the cost of accepting a bad one is an email
 * that bounces.
 */
function email(raw: unknown): string | null {
  const value = text(raw, 254);
  if (!value) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLowerCase() : null;
}

/**
 * @route   POST /api/campus/apply
 * @desc    Apply to the campus ambassador programme
 * @access  Public (platform-signed)
 */
// Behind its own limiter: this is a public write that creates a row, and the
// general allowance (hundreds a minute) let a script fill the applications
// table with invented addresses.
router.post("/apply", publicFormLimiter, optionalAuth, async (req: any, res) => {
  try {
    // The honeypot and the fill time (lib/bot-check); the form is long, so
    // the default minimum is far below what a person takes.
    const bot = botSignal(req.body && typeof req.body === "object" ? req.body : {});
    if (bot) {
      console.warn(`[bot-check] campus application refused: ${bot}`);
      return res.status(400).json({ error: BOT_SIGNAL_ERROR[bot] });
    }
    const name = text(req.body?.name, 120);
    const address = email(req.body?.email);
    const college = text(req.body?.college, 200);
    const why = text(req.body?.why, 2000);

    const missing = [
      !name && "your name",
      !address && "a valid email address",
      !college && "your college",
      !why && "why you want to do this",
    ].filter(Boolean);

    if (missing.length > 0) {
      return res.status(400).json({ error: `Please add ${missing.join(", ")}.` });
    }

    // One application per person. Checked before the insert so the answer is a
    // sentence rather than a unique-constraint error.
    const existing = await prisma.campusAmbassador.findUnique({
      where: { email: address as string },
      select: { id: true, status: true },
    });

    if (existing) {
      return res.status(409).json({
        error: "We already have an application from this email — we'll be in touch.",
        alreadyApplied: true,
        // No `status`: the address is unverified, so anyone could type a
        // classmate's and learn whether their application was rejected.
      });
    }

    let application: CampusApplication & { id: string; createdAt: Date };
    try {
      application = await prisma.campusAmbassador.create({
        data: {
          name: name as string,
          email: address as string,
          college: college as string,
          why: why as string,
          phone: text(req.body?.phone, 32),
          city: text(req.body?.city, 120),
          graduationYear: text(req.body?.graduationYear, 12),
          linkedin: text(req.body?.linkedin, 300),
          instagram: text(req.body?.instagram, 300),
          reach: text(req.body?.reach, 1000),
          userId: req.user?.userId ?? null,
        },
        select: { id: true, createdAt: true, name: true, email: true, college: true, why: true, phone: true, city: true, graduationYear: true, linkedin: true, instagram: true, reach: true },
      });
    } catch (err) {
      // A double submit that beat the check above: the same sentence, not a 500.
      if ((err as { code?: string }).code === "P2002") {
        return res.status(409).json({
          error: "We already have an application from this email — we'll be in touch.",
          alreadyApplied: true,
        });
      }
      throw err;
    }

    // A signed-in applicant gets told in-app too, so the confirmation survives
    // them closing the tab.
    if (req.user?.userId) {
      void createNotificationOnce(req.user.userId, CAMPUS_APPLIED);
    }

    console.log(`[campus] new application from ${college} <${address}>`);

    // Not awaited: the applicant's answer never waits on a mail provider, and
    // the row is already saved, so a failed send still shows in the admin
    // panel. sendTransactional does not throw.
    void sendTransactional(campusApplicationMail(application, `${FRONTEND_URL}/admin?tab=ambassadors`)).then((sent) => {
      if (!sent) console.error(`[campus] the mail for application ${application.id} was not sent; it is in the admin panel`);
    });
    void notifyAdmins(campusApplicationNotice(application, application.id));

    res.status(201).json({
      success: true,
      applicationId: application.id,
      message: "Application received. We review these every week and reply either way.",
    });
  } catch (error: any) {
    console.error("[campus] application failed:", error?.message);
    res.status(500).json({ error: "Could not submit your application. Please try again." });
  }
});

/**
 * @route   POST /api/campus/drive-request
 * @desc    A college asks for a free placement mock drive (/colleges)
 * @access  Public (platform-signed)
 */
router.post("/drive-request", publicFormLimiter, async (req, res) => {
  try {
    const bot = botSignal(req.body && typeof req.body === "object" ? req.body : {});
    if (bot) {
      console.warn(`[bot-check] college request refused: ${bot}`);
      return res.status(400).json({ error: BOT_SIGNAL_ERROR[bot] });
    }
    const parsed = parseCollegeRequest(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const request = parsed.value;

    // One waiting request per address: a second press is not a second drive.
    // Once we have answered it the same office may ask again next term.
    const waiting = await prisma.collegeRequest.findFirst({ where: { email: request.email, status: "new" }, select: { id: true } });
    if (waiting) {
      return res.status(409).json({ error: "We already have a request from this email and will reply to it. To change something, write to admin@codekairo.com." });
    }

    const { id } = await prisma.collegeRequest.create({
      data: { ...request, updatesAt: request.updatesText ? new Date() : null },
      select: { id: true },
    });

    // Neither is awaited: the row is saved, and the admin panel shows it whatever these do.
    void sendTransactional(collegeRequestMail(request, `${FRONTEND_URL}/admin?tab=colleges`)).then((sent) => {
      if (!sent) console.error(`[campus] the mail for college request ${id} was not sent; it is in the admin panel`);
    });
    void notifyAdmins(collegeRequestNotice(request, id));

    return res.status(201).json({ success: true });
  } catch (error) {
    console.error("[campus] college request failed:", (error as Error)?.message);
    return res.status(500).json({ error: "Could not send your request. Please try again." });
  }
});

export default router;

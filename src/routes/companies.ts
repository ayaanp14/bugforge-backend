import { Router } from "express";
import { browserCache, SEEDED_CONTENT_MAX_AGE } from "../lib/http-cache.js";
import { companyDirectory } from "../services/company-directory.js";
import { mostAskedQuestions } from "../services/company-questions.js";

/**
 * /api/companies — the company directory (services/company-directory): every
 * company with its coding questions, test patterns, process and experiences.
 * Caller-free, shared-cached like the other seeded reads.
 */
const router = Router();

router.get("/", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), async (_req, res) => {
  res.json({ companies: await companyDirectory() });
});

/**
 * GET /api/companies/most-asked — the most asked coding questions across
 * every company's list (lib/most-asked): the ranking, topic shares, the
 * service/product difficulty mix and the page's sentences. Caller-free.
 */
router.get("/most-asked", browserCache(SEEDED_CONTENT_MAX_AGE, { shared: true }), async (_req, res) => {
  res.json(await mostAskedQuestions());
});

export default router;

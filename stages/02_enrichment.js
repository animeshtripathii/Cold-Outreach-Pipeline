/**
 * stages/02_enrichment.js — Prospeo Enrichment Stage
 *
 * For each company domain discovered in Stage 1, calls Prospeo's
 * /search-person endpoint to find C-suite / decision-maker contacts.
 *
 * Only contacts with a LinkedIn URL are kept; others are skipped because
 * Stage 3 needs the LinkedIn URL (or person_id) to resolve a verified email.
 *
 * Credit budget is logged before any API calls so the user can see
 * exactly how many credits this run will consume.
 *
 * Output shape: Array<{
 *   personId, firstName, lastName, title,
 *   linkedinUrl, companyName, companyDomain
 * }>
 */

import axios from 'axios';
import fs   from 'fs/promises';
import path from 'path';
import config       from '../config.js';
import logger       from '../utils/logger.js';
import { withRetry, sleep } from '../utils/rateLimiter.js';

const PROSPEO_HEADERS = {
  'x-api-key':    config.prospeo.apiKey,
  'Content-Type': 'application/json',
};

// Seniority levels we consider decision-makers
const TARGET_SENIORITY = ['c_suite', 'vp', 'director', 'manager'];

// Hard cap on Prospeo /search-person free tier
const DAILY_SEARCH_LIMIT = 50;

/**
 * Searches Prospeo for contacts at the given company domain.
 * @param {{ domain: string, name: string }} company
 * @param {number} maxContacts
 * @returns {Promise<Array>}
 */
async function searchContacts(company, maxContacts) {
  const payload = {
    company_domain: company.domain,
    seniority:      TARGET_SENIORITY,
    limit:          maxContacts,
  };

  try {
    const response = await withRetry(
      () =>
        axios.post(
          `${config.prospeo.baseUrl}/search-person`,
          payload,
          { headers: PROSPEO_HEADERS }
        ),
      { label: `Prospeo search-person(${company.domain})` }
    );

    const results = response.data?.response ?? [];
    return results;
  } catch (err) {
    const status  = err?.response?.status;
    const message = err?.response?.data?.message ?? err.message;
    logger.warn(`[Enrichment] FAILED for ${company.domain} — HTTP ${status ?? 'ERR'}: ${message}. Skipping.`);
    return [];
  }
}

/**
 * Main exported function for Stage 2.
 * @param {Array<{ domain: string, name: string }>} companies
 * @returns {Promise<Array>}
 */
export async function runEnrichment(companies) {
  logger.divider();
  logger.info('━━  STAGE 2: ENRICHMENT (Prospeo /search-person)  ━━');

  const totalRequests = companies.length;
  logger.info('[─ CREDIT BUDGET ─ Search Endpoint ─────────────────────────────]');
  logger.info(`[Enrichment]   Daily limit     : ${DAILY_SEARCH_LIMIT} requests/day`);
  logger.info(`[Enrichment]   This run uses   : ${totalRequests} credits`);
  logger.info(`[Enrichment]   Est. remaining  : ~${DAILY_SEARCH_LIMIT - totalRequests} credits after this run`);
  logger.info(`[Enrichment]   Rate            : 1/sec | 20/min`);
  logger.info('[Enrichment ─────────────────────────────────────────────────────]');

  const allContacts = [];

  for (const company of companies) {
    logger.info(`[Enrichment] Searching contacts for: ${company.name} (${company.domain})`);

    const results = await searchContacts(company, config.pipeline.maxContactsPerCompany);

    if (results.length === 0) {
      logger.warn(`[Enrichment] No contacts found for ${company.name}.`);
      await sleep(1100); // respect 1/sec rate limit
      continue;
    }

    const contacts = results
      .map((r) => {
        const p = r.person || r || {};
        return {
          personId:      p.person_id     || p.id            || null,
          firstName:     p.first_name    || '',
          lastName:      p.last_name     || '',
          title:         p.current_job_title || p.job_title || p.title || '',
          linkedinUrl:   p.linkedin_url  || p.linkedin      || '',
          companyName:   company.name,
          companyDomain: company.domain,
        };
      })
      // Must have either a personId or linkedinUrl for Stage 3 to work
      .filter((c) => c.personId || c.linkedinUrl);

    if (contacts.length === 0) {
      logger.warn(`[Enrichment] Results for ${company.name} had no usable person_id or LinkedIn URL. Skipping.`);
      await sleep(1100);
      continue;
    }

    contacts.forEach((c) =>
      logger.success(
        `[Enrichment] ✔ ${c.firstName} ${c.lastName} (${c.title}) @ ${c.companyName}`
      )
    );

    allContacts.push(...contacts);

    // Respect Prospeo 1 request/second rate limit
    await sleep(1100);
  }

  logger.info(`[Enrichment] Total contacts found: ${allContacts.length}`);

  // Persist checkpoint
  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/contacts.json'),
    JSON.stringify(allContacts, null, 2),
    'utf8'
  );
  logger.success('[Enrichment] ✔ Checkpoint saved → data/contacts.json');

  return allContacts;
}

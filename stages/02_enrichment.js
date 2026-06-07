// Stage 2 — Contact discovery via Prospeo /search-person
// For each company from Stage 1, finds decision-maker contacts filtered by seniority.
// Results are saved to data/contacts.json for Stage 3.

import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import config from '../config.js';
import logger from '../utils/logger.js';
import { withRetry, sleep } from '../utils/rateLimiter.js';

const PROSPEO_HEADERS = {
  'X-KEY': config.prospeo.apiKey,
  'Content-Type': 'application/json',
};

// Valid Prospeo seniority enum values (verified against live API)
const TARGET_SENIORITY = ['C-Suite', 'Founder/Owner', 'Director', 'Manager', 'Senior'];

const DAILY_SEARCH_LIMIT = 50; // Starter plan cap

/**
 * Calls Prospeo /search-person for a given company domain.
 * Uses the filters.company.websites structure required by the API.
 *
 * @param {{ domain: string, name: string }} company
 * @param {number} maxContacts
 * @returns {Promise<Array>}
 */
async function searchContacts(company, maxContacts) {
  const payload = {
    page: 1,
    filters: {
      company: {
        websites: { include: [company.domain] },
      },
      person_seniority: {
        include: TARGET_SENIORITY,
      },
    },
  };

  try {
    const response = await withRetry(
      () => axios.post(`${config.prospeo.baseUrl}/search-person`, payload, { headers: PROSPEO_HEADERS }),
      { label: `Prospeo search-person(${company.domain})` }
    );

    // Response: { results: [{ person: {...}, company: {...} }], pagination: {...} }
    const results = response.data?.results ?? [];
    return results.slice(0, maxContacts);
  } catch (err) {
    const status    = err?.response?.status;
    const errorCode = err?.response?.data?.error_code ?? '';
    const message   = err?.response?.data?.filter_error ?? err?.response?.data?.message ?? err.message;
    logger.warn(`[Enrichment] FAILED for ${company.domain} — HTTP ${status ?? 'ERR'} ${errorCode}: ${message}. Skipping.`);
    return [];
  }
}

/**
 * Entry point for Stage 2.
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
      await sleep(1100);
      continue;
    }

    const contacts = results
      .map((r) => {
        const p = r.person ?? {};
        return {
          personId:      p.id             || p.person_id     || null,
          firstName:     p.first_name     || '',
          lastName:      p.last_name      || '',
          title:         p.headline       || p.current_job_title || p.job_title || '',
          linkedinUrl:   p.linkedin_url   || '',
          companyName:   r.company?.name  || company.name,
          companyDomain: company.domain,
        };
      })
      .filter((c) => c.personId || c.linkedinUrl); // need at least one identifier for Stage 3

    if (contacts.length === 0) {
      logger.warn(`[Enrichment] No usable contacts (no person_id or LinkedIn) for ${company.name}. Skipping.`);
      await sleep(1100);
      continue;
    }

    contacts.forEach((c) =>
      logger.success(`[Enrichment] ✔ ${c.firstName} ${c.lastName} (${c.title}) @ ${c.companyName}`)
    );

    allContacts.push(...contacts);

    await sleep(1100); // 1 req/sec Prospeo rate limit
  }

  logger.info(`[Enrichment] Total contacts found: ${allContacts.length}`);

  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/contacts.json'),
    JSON.stringify(allContacts, null, 2),
    'utf8'
  );
  logger.success('[Enrichment] ✔ Checkpoint saved → data/contacts.json');

  return allContacts;
}

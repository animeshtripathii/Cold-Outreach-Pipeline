// Stage 1 — Company discovery via Apollo.io
// Enriches the seed domain to get firmographic data, then searches for
// lookalike B2B companies in the same size/sector band.

import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import config from '../config.js';
import logger from '../utils/logger.js';
import { withRetry, sleep } from '../utils/rateLimiter.js';

const APOLLO_HEADERS = {
  'x-api-key': config.apollo.apiKey,
  'Content-Type': 'application/json',
};

// Known false positives Apollo returns for broad industry tag searches
const BLOCKLIST = new Set([
  'hbr.org', 'ycombinator.com', 'google.com', 'microsoft.com',
  'amazon.com', 'linkedin.com', 'ted.com', 'thefemalelead.com',
  'colombiafintech.co', 'entrepreneur.com', 'inc.com', 'hackerrank.com',
  'stackoverflow.co', 'reddit.com', 'techcrunch.com', 'forbes.com',
]);

/**
 * Fetches firmographic data for the seed domain.
 * @param {string} domain
 * @returns {Promise<object | null>}
 */
async function enrichSeedDomain(domain) {
  logger.info(`[Discovery] Enriching seed domain: ${domain}`);
  try {
    const response = await withRetry(
      () =>
        axios.get(`${config.apollo.baseUrl}/organizations/enrich`, {
          headers: APOLLO_HEADERS,
          params: { domain },
        }),
      { label: `Apollo enrich(${domain})` }
    );
    const org = response.data?.organization;
    logger.success(`[Discovery] Seed company identified: "${org?.name ?? domain}"`);
    return org;
  } catch (err) {
    // Non-fatal — search still runs without seed profile
    logger.warn(`[Discovery] Seed enrich failed (${err?.response?.status ?? err.message}). Proceeding.`);
    return null;
  }
}

/**
 * Searches Apollo for B2B companies similar in size and sector to the seed.
 * Headcount ranges, keyword tags, and location are all derived from the seed profile.
 *
 * @param {string} seedDomain
 * @param {object | null} seedProfile
 * @returns {Promise<Array<{ domain, name }>>}
 */
async function findLookalikes(seedDomain, seedProfile) {
  logger.info(`[Discovery] Searching for B2B lookalike companies…`);

  // Map seed headcount to neighbouring size bands
  let headcountRanges = ['51,200', '201,500'];
  const empCount = seedProfile?.estimated_num_employees;
  if (empCount) {
    if (empCount <= 10)    headcountRanges = ['1,10', '11,20'];
    else if (empCount <= 20)   headcountRanges = ['1,10', '11,20', '21,50'];
    else if (empCount <= 50)   headcountRanges = ['11,20', '21,50', '51,200'];
    else if (empCount <= 200)  headcountRanges = ['21,50', '51,200', '201,500'];
    else if (empCount <= 500)  headcountRanges = ['51,200', '201,500', '501,1000'];
    else if (empCount <= 1000) headcountRanges = ['201,500', '501,1000', '1001,2000'];
    else if (empCount <= 2000) headcountRanges = ['501,1000', '1001,2000', '2001,5000'];
    else if (empCount <= 5000) headcountRanges = ['1001,2000', '2001,5000', '5001,10000'];
    else if (empCount <= 10000) headcountRanges = ['2001,5000', '5001,10000', '10001'];
    else headcountRanges = ['5001,10000', '10001'];
  }

  // Pull industry/keyword tags from seed profile
  let keywordTags = [];
  if (Array.isArray(seedProfile?.industries)) keywordTags.push(...seedProfile.industries.slice(0, 2));
  else if (seedProfile?.industry) keywordTags.push(seedProfile.industry);
  if (Array.isArray(seedProfile?.keywords)) keywordTags.push(...seedProfile.keywords.slice(0, 3));

  let finalTags = [...new Set(keywordTags)].map(t => t.trim()).filter(t => t.length > 2);
  if (finalTags.length === 0) finalTags = ['SaaS', 'Software', 'Fintech'];
  else finalTags = finalTags.slice(0, 5);

  const locations = seedProfile?.country
    ? [seedProfile.country]
    : ['United States', 'United Kingdom'];

  const payload = {
    organization_num_employees_ranges: headcountRanges,
    q_organization_keyword_tags:       finalTags,
    organization_locations:            locations,
    page:     1,
    per_page: config.pipeline.maxCompanies + 15,
  };

  logger.info(`[Discovery] Derived Lookalike Search Parameters:`);
  logger.info(`  • Headcount Ranges : ${headcountRanges.join(', ')}`);
  logger.info(`  • Keyword Tags     : ${finalTags.join(', ')}`);
  logger.info(`  • Country/Location : ${locations.join(', ')}`);

  const response = await withRetry(
    () => axios.post(`${config.apollo.baseUrl}/organizations/search`, payload, { headers: APOLLO_HEADERS }),
    { label: 'Apollo organization search' }
  );

  const raw = response.data?.organizations ?? [];

  const companies = raw
    .filter((org) => {
      const d = (org.primary_domain ?? org.website_url ?? '')
        .replace(/^https?:\/\//, '')
        .replace(/\/$/, '');
      return d && d !== seedDomain && !BLOCKLIST.has(d);
    })
    .slice(0, config.pipeline.maxCompanies)
    .map((org) => ({
      domain: (org.primary_domain ?? org.website_url ?? '')
        .replace(/^https?:\/\//, '')
        .replace(/\/$/, ''),
      name: org.name ?? 'Unknown',
    }));

  logger.success(`[Discovery] Found ${companies.length} target companies.`);
  companies.forEach((c) => logger.info(`  • ${c.name} (${c.domain})`));

  return companies;
}

/**
 * Entry point for Stage 1.
 * @param {string} seedDomain
 * @returns {Promise<Array<{ domain, name }>>}
 */
export async function runDiscovery(seedDomain) {
  logger.divider();
  logger.info('━━  STAGE 1: DISCOVERY (Apollo.io)  ━━');

  const seedProfile = await enrichSeedDomain(seedDomain);
  await sleep(500);

  const companies = await findLookalikes(seedDomain, seedProfile);

  if (companies.length === 0) {
    throw new Error('[Discovery] No lookalike companies found. Try a different seed domain or broaden filters.');
  }

  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/companies.json'),
    JSON.stringify(companies, null, 2),
    'utf8'
  );
  logger.success('[Discovery] ✔ Checkpoint saved → data/companies.json');

  return companies;
}
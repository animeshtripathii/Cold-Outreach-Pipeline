/**
 * stages/01_discovery.js — Apollo.io Discovery Stage
 *
 * Takes a seed domain, enriches it to extract basic firmographic data,
 * then searches for B2B tech lookalike companies filtered by headcount
 * band and tech-sector keyword tags.
 *
 * A blocklist filters out well-known non-target domains (media, incubators)
 * that Apollo often returns as false positives for broad tag searches.
 *
 * Output shape: Array<{ domain, name }>
 */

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

// Domains that are media outlets, incubators, or known Apollo false positives
const BLOCKLIST = new Set([
  'hbr.org', 'ycombinator.com', 'google.com', 'microsoft.com',
  'amazon.com', 'linkedin.com', 'ted.com', 'thefemalelead.com',
  'colombiafintech.co', 'entrepreneur.com', 'inc.com', 'hackerrank.com',
  'stackoverflow.co', 'reddit.com', 'techcrunch.com', 'forbes.com',
]);

/**
 * Enriches the seed domain to retrieve its firmographic data.
 * @param {string} domain
 * @returns {Promise<object | null>} The company organization profile, or null on error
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
    const name = org?.name ?? domain;
    logger.success(`[Discovery] Seed company identified: "${name}"`);
    return org;
  } catch (err) {
    // Non-fatal — we can still run the search without the enrichment
    logger.warn(`[Discovery] Could not enrich seed domain (${err?.response?.status ?? err.message}). Proceeding anyway.`);
    return null;
  }
}

/**
 * Searches Apollo for B2B tech companies in a similar size band and sector.
 * @param {string} seedDomain — excluded from results
 * @param {object | null} seedProfile — the enriched organization data of the seed
 * @returns {Promise<Array<{ domain, name }>>}
 */
async function findLookalikes(seedDomain, seedProfile) {
  logger.info(`[Discovery] Searching for B2B lookalike companies…`);

  // 1. Dynamic Headcount Ranges
  let headcountRanges = ['51,200', '201,500']; // Default fallback
  const empCount = seedProfile?.estimated_num_employees;
  if (empCount) {
    if (empCount <= 10) {
      headcountRanges = ['1,10', '11,20'];
    } else if (empCount <= 20) {
      headcountRanges = ['1,10', '11,20', '21,50'];
    } else if (empCount <= 50) {
      headcountRanges = ['11,20', '21,50', '51,200'];
    } else if (empCount <= 200) {
      headcountRanges = ['21,50', '51,200', '201,500'];
    } else if (empCount <= 500) {
      headcountRanges = ['51,200', '201,500', '501,1000'];
    } else if (empCount <= 1000) {
      headcountRanges = ['201,500', '501,1000', '1001,2000'];
    } else if (empCount <= 2000) {
      headcountRanges = ['501,1000', '1001,2000', '2001,5000'];
    } else if (empCount <= 5000) {
      headcountRanges = ['1001,2000', '2001,5000', '5001,10000'];
    } else if (empCount <= 10000) {
      headcountRanges = ['2001,5000', '5001,10000', '10001'];
    } else {
      headcountRanges = ['5001,10000', '10001'];
    }
  }

  // 2. Dynamic Industry / Keyword Tags
  let keywordTags = [];
  if (Array.isArray(seedProfile?.industries)) {
    keywordTags.push(...seedProfile.industries.slice(0, 2));
  } else if (seedProfile?.industry) {
    keywordTags.push(seedProfile.industry);
  }
  if (Array.isArray(seedProfile?.keywords)) {
    keywordTags.push(...seedProfile.keywords.slice(0, 3));
  }
  
  let finalTags = [...new Set(keywordTags)]
    .map(t => t.trim())
    .filter(t => t.length > 2);

  if (finalTags.length === 0) {
    finalTags = ['SaaS', 'Software', 'Fintech']; // Default fallback
  } else {
    finalTags = finalTags.slice(0, 5); // Cap at 5 tags
  }

  // 3. Dynamic Location
  let locations = [];
  if (seedProfile?.country) {
    locations.push(seedProfile.country);
  } else {
    locations.push('United States', 'United Kingdom'); // Default fallback
  }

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
    () =>
      axios.post(
        `${config.apollo.baseUrl}/organizations/search`,
        payload,
        { headers: APOLLO_HEADERS }
      ),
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
 * Main exported function for Stage 1.
 * @param {string} seedDomain
 * @returns {Promise<Array<{ domain, name }>>}
 */
export async function runDiscovery(seedDomain) {
  logger.divider();
  logger.info('━━  STAGE 1: DISCOVERY (Apollo.io)  ━━');

  const seedProfile = await enrichSeedDomain(seedDomain);
  await sleep(500); // brief pause between Apollo calls

  const companies = await findLookalikes(seedDomain, seedProfile);

  if (companies.length === 0) {
    throw new Error('[Discovery] No lookalike companies found. Try a different seed domain or broaden filters.');
  }

  // Persist checkpoint — also creates the data/ directory for downstream stages
  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/companies.json'),
    JSON.stringify(companies, null, 2),
    'utf8'
  );
  logger.success('[Discovery] ✔ Checkpoint saved → data/companies.json');

  return companies;
}
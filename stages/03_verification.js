/**
 * stages/03_verification.js — Prospeo Email Verification Stage
 *
 * For each contact found in Stage 2, calls Prospeo's /enrich-person
 * endpoint using the person_id (preferred) or linkedin_url as identifier
 * to resolve a verified work email.
 *
 * Only contacts whose email_status is "verified" are kept.
 * This protects sender reputation from bounces.
 *
 * Output shape: Array<{
 *   ...contact,
 *   email: string,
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

// Email statuses we consider safe to send to
const SAFE_EMAIL_STATUSES = new Set(['verified', 'valid', 'safe']);

/**
 * Calls Prospeo /enrich-person and resolves a verified email for one contact.
 * Returns null on error, missing email, or unverified email status.
 *
 * @param {{ firstName, lastName, linkedinUrl, companyName, personId, title }} contact
 * @returns {Promise<{ email: string, title: string, personId: string } | null>}
 */
async function resolveEmailFromLinkedIn(contact) {
  // Build request body — prefer person_id, fall back to linkedin_url
  const body = { only_verified_email: true };

  if (contact.personId) {
    body.person_id = contact.personId;
  } else if (contact.linkedinUrl) {
    body.linkedin_url = contact.linkedinUrl;
  } else {
    logger.warn(`[Verification] Skipping ${contact.firstName} ${contact.lastName} — no person_id or linkedin_url.`);
    return null;
  }

  try {
    const response = await withRetry(
      () =>
        axios.post(
          `${config.prospeo.baseUrl}/enrich-person`,
          body,
          { headers: PROSPEO_HEADERS }
        ),
      { label: `Prospeo enrich-person(${contact.firstName} ${contact.lastName})` }
    );

    const person      = response.data?.person   ?? response.data?.response ?? {};
    const email       = person.email            ?? person.work_email       ?? null;
    const emailStatus = (person.email_status    ?? person.status ?? '').toLowerCase();
    const resolvedTitle =
      person.current_job_title ?? person.job_title ?? person.title ?? contact.title ?? '';
    const resolvedPersonId =
      person.person_id ?? person.id ?? contact.personId ?? null;

    if (!email) {
      logger.warn(
        `[Verification] No email returned for ${contact.firstName} ${contact.lastName} @ ${contact.companyName}. Skipping.`
      );
      return null;
    }

    if (!SAFE_EMAIL_STATUSES.has(emailStatus)) {
      logger.warn(
        `[Verification] Email status "${emailStatus}" is not verified for ` +
        `${contact.firstName} ${contact.lastName} @ ${contact.companyName} — skipping to protect reputation.`
      );
      return null;
    }

    return {
      email:    email,
      title:    resolvedTitle,
      personId: resolvedPersonId,
    };
  } catch (err) {
    const status  = err?.response?.status;
    const message = err?.response?.data?.message ?? err.message;
    logger.error(
      `[Verification] FAILED for ${contact.firstName} ${contact.lastName} @ ${contact.companyName} ` +
      `— HTTP ${status ?? 'ERR'} ${message}. Skipping.`
    );
    return null;
  }
}

/**
 * Main exported function for Stage 3.
 * @param {Array} contacts — from Stage 2
 * @returns {Promise<Array>} — verified leads with .email populated
 */
export async function runVerification(contacts) {
  logger.divider();
  logger.info('━━  STAGE 3: VERIFICATION (Prospeo /enrich-person)  ━━');
  logger.info(`[Verification] Processing ${contacts.length} contact(s)…`);

  const verifiedLeads = [];
  let skipped = 0;

  for (const contact of contacts) {
    logger.divider('-');
    logger.info(
      `[Verification] Resolving email for: ${contact.firstName} ${contact.lastName} @ ${contact.companyName}`
    );

    const result = await resolveEmailFromLinkedIn(contact);

    if (result && result.email) {
      verifiedLeads.push({
        ...contact,
        email:    result.email,
        title:    result.title    || contact.title,
        personId: result.personId || contact.personId,
      });
      logger.success(
        `[Verification] ✔ ${contact.firstName} ${contact.lastName} @ ${contact.companyName} → ${result.email}`
      );
    } else {
      skipped++;
    }

    // Respect Prospeo 1 request/second rate limit
    await sleep(1100);
  }

  logger.info(
    `[Verification] Complete — ${verifiedLeads.length} verified, ${skipped} skipped.`
  );

  // Persist checkpoint
  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/verified.json'),
    JSON.stringify(verifiedLeads, null, 2),
    'utf8'
  );
  logger.success('[Verification] ✔ Checkpoint saved → data/verified.json');

  return verifiedLeads;
}

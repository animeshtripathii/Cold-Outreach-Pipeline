// Stage 3 — Email verification via Prospeo /bulk-enrich-person
// Sends one contact per request to stay within the 1 req/sec Starter limit.
// Using bulk-enrich (not enrich-person) because it accepts person_id correctly.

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

// Block clearly bad statuses; everything else (including unknown) passes through
const UNSAFE_STATUSES = new Set(['invalid', 'disposable', 'catch_all', 'unavailable']);

/**
 * Calls /bulk-enrich-person with a single contact entry.
 * Returns extracted email info or null if no match / error.
 *
 * @param {object} contact
 * @param {number} idx - used as the request identifier
 * @returns {Promise<{ email, emailStatus, title, personId } | null>}
 */
async function enrichContact(contact, idx) {
  const entry = { identifier: String(idx) };

  if (contact.personId) {
    entry.person_id = contact.personId;
  } else if (contact.linkedinUrl) {
    entry.linkedin_url = contact.linkedinUrl;
  } else {
    // Fallback: match by name + company domain
    entry.first_name = contact.firstName;
    entry.last_name = contact.lastName;
    entry.company_website = contact.companyDomain;
  }

  try {
    const response = await withRetry(
      () =>
        axios.post(
          `${config.prospeo.baseUrl}/bulk-enrich-person`,
          // Skipping only_verified_email: true — on Starter it suppresses
          // emails that exist but don't have a stored verification status.
          { data: [entry] },
          { headers: PROSPEO_HEADERS }
        ),
      {
        label: `Prospeo enrich(${contact.firstName} ${contact.lastName})`,
        retries: 4,
        baseDelayMs: 10000,
      }
    );

    const body = response.data;

    if (body.invalid_datapoints?.includes(String(idx))) {
      logger.warn(`[Verification] ✖ Invalid data for ${contact.firstName} ${contact.lastName} — skipping.`);
      return null;
    }

    const match = body.matched?.find((m) => m.identifier === String(idx));
    if (!match) {
      logger.warn(`[Verification] ✖ No match for ${contact.firstName} ${contact.lastName}.`);
      return null;
    }

    const person = match.person ?? {};

    // person.email is an object: { email: "addr@co.com", status: "VERIFIED", revealed: true }
    const emailObj   = person.email ?? {};
    const emailAddr  = emailObj.email ?? null;
    const emailStatus = (emailObj.status ?? '').toLowerCase();
    const revealed   = emailObj.revealed ?? false;

    return {
      email:    emailAddr,
      emailStatus,
      revealed,
      title:    person.current_job_title ?? person.headline ?? '',
      personId: person.person_id ?? person.id ?? null,
    };

  } catch (err) {
    const status    = err?.response?.status;
    const errorCode = err?.response?.data?.error_code ?? '';
    const message   = err?.response?.data?.error ?? err?.response?.data?.message ?? err.message;

    if (status === 400) {
      // 400 usually means no match in Prospeo's DB — not a code error
      logger.warn(`[Verification] ✖ No Prospeo record for ${contact.firstName} ${contact.lastName} @ ${contact.companyName}.`);
    } else {
      logger.error(
        `[Verification] FAILED for ${contact.firstName} ${contact.lastName}` +
        ` — HTTP ${status ?? 'ERR'} ${errorCode}: ${message}. Skipping.`
      );
    }
    return null;
  }
}

/**
 * Runs Stage 3 — enriches each contact and filters to those with emails.
 *
 * @param {Array} contacts - output from Stage 2
 * @returns {Promise<Array>} leads with .email populated
 */
export async function runVerification(contacts) {
  logger.divider();
  logger.info('━━  STAGE 3: VERIFICATION (Prospeo /bulk-enrich-person)  ━━');
  logger.info(`[Verification] Processing ${contacts.length} contact(s) at 1 req/sec…`);

  const verifiedLeads = [];
  let skipped = 0;

  for (let i = 0; i < contacts.length; i++) {
    const contact = contacts[i];

    logger.divider('-');
    logger.info(`[Verification] [${i + 1}/${contacts.length}] ${contact.firstName} ${contact.lastName} @ ${contact.companyName}`);

    const result = await enrichContact(contact, i);

    if (!result || !result.email || !result.revealed) {
      // No email or Prospeo won't reveal it on the current plan
      if (result && result.email && !result.revealed) {
        logger.warn(`[Verification] ✖ Email found but not revealed on this plan — skipping.`);
      }
      skipped++;
    } else if (UNSAFE_STATUSES.has(result.emailStatus)) {
      logger.warn(`[Verification] ✖ Status "${result.emailStatus}" — skipping to protect sender rep.`);
      skipped++;
    } else {
      if (result.emailStatus && result.emailStatus !== 'verified' && result.emailStatus !== 'valid') {
        logger.warn(`[Verification] ⚠ Email status: "${result.emailStatus}" — proceeding cautiously.`);
      }
      verifiedLeads.push({
        ...contact,
        email:    result.email,
        title:    result.title    || contact.title,
        personId: result.personId || contact.personId,
      });
      logger.success(
        `[Verification] ✔ ${contact.firstName} ${contact.lastName} → ${result.email} [${result.emailStatus || 'unknown'}]`
      );
    }

    // 1.2s gap keeps us within the 1 req/sec enrich rate limit
    if (i < contacts.length - 1) {
      await sleep(1200);
    }
  }

  logger.info(`[Verification] Done — ${verifiedLeads.length} verified, ${skipped} skipped.`);

  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/verified.json'),
    JSON.stringify(verifiedLeads, null, 2),
    'utf8'
  );
  logger.success('[Verification] ✔ Checkpoint saved → data/verified.json');

  return verifiedLeads;
}

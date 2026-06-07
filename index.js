/**
 * index.js — Pipeline Orchestrator
 *
 * Usage:
 *   node index.js <seed-domain>
 *   e.g.  node index.js stripe.com
 *
 * Runs 4 stages sequentially:
 *   1. Discovery     (Apollo.io)  — seed domain → lookalike company list
 *   2. Enrichment    (Prospeo)    — company domains → C-suite person objects + IDs
 *   3. Verification  (Prospeo)    — person_ids → verified work emails
 *   [SAFETY CHECKPOINT — user must confirm y/N before any email is sent]
 *   4. Outreach      (Brevo)      — verified leads → personalised emails sent
 *
 * Intermediate results are persisted to data/ after each stage so any
 * completed work is preserved if the pipeline is interrupted mid-run.
 */

// config.js MUST be the very first import — validates all env vars
// and exits immediately with a clear message if any key is missing.
import config from './config.js';

import logger               from './utils/logger.js';
import { safetyCheckpoint } from './utils/prompt.js';

import { runDiscovery    } from './stages/01_discovery.js';
import { runEnrichment   } from './stages/02_enrichment.js';
import { runVerification } from './stages/03_verification.js';
import { sendEmails      } from './stages/04_outreach.js';

// ─── CLI argument parsing ───────────────────────────────────────────────────

const seedDomain = process.argv[2]?.trim().toLowerCase();

if (!seedDomain) {
  console.error('\n❌  Usage: node index.js <seed-domain>');
  console.error('    Example: node index.js stripe.com\n');
  process.exit(1);
}

// Strip leading protocol if user passed a URL instead of a bare domain
const cleanSeed = seedDomain
  .replace(/^https?:\/\//, '')
  .replace(/\/$/, '');

// ─── Orchestrator ───────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(60));
  console.log('  🚀  Cold-Outreach Pipeline');
  console.log(`  Seed domain            : ${cleanSeed}`);
  console.log(`  Max companies          : ${config.pipeline.maxCompanies}`);
  console.log(`  Max contacts/company   : ${config.pipeline.maxContactsPerCompany}`);
  console.log('═'.repeat(60));

  // ── Stage 1: Discovery ───────────────────────────────────────────
  const companies = await runDiscovery(cleanSeed);

  // ── Stage 2: Enrichment ──────────────────────────────────────────
  const contacts = await runEnrichment(companies);

  if (contacts.length === 0) {
    logger.warn('\n⚠  No contacts found in Stage 2. Exiting pipeline.');
    logger.warn('   Check data/companies.json — the discovered domains may not');
    logger.warn('   have indexed contacts in Prospeo for the selected seniority levels.\n');
    process.exit(0);
  }

  // ── Stage 3: Verification ────────────────────────────────────────
  const verifiedLeads = await runVerification(contacts);

  if (verifiedLeads.length === 0) {
    logger.warn('\n⚠  No verified emails resolved in Stage 3. Exiting — no emails will be sent.');
    logger.warn('   Check data/contacts.json and confirm person_ids are valid.\n');
    process.exit(0);
  }

  // ── SAFETY CHECKPOINT ────────────────────────────────────────────
  // Blocks until the user explicitly types "y".
  // Any other input (n, Enter, Ctrl+C) aborts the pipeline cleanly.
  logger.divider();
  await safetyCheckpoint(verifiedLeads);

  // ── Stage 4: Outreach ────────────────────────────────────────────
  // Only reached after explicit user confirmation above.
  const auditLog = await sendEmails(verifiedLeads);

  // ── Final Summary ────────────────────────────────────────────────
  logger.divider();
  const sent   = auditLog.filter((r) => !r.error).length;
  const failed = auditLog.filter((r) =>  r.error).length;

  console.log('\n' + '═'.repeat(60));
  console.log('  ✅  Pipeline Complete');
  console.log(`  Emails sent    : ${sent}`);
  console.log(`  Emails failed  : ${failed}`);
  console.log('');
  console.log('  Checkpoint files written:');
  console.log('    • data/companies.json  — Stage 1 output (lookalike companies)');
  console.log('    • data/contacts.json   — Stage 2 output (person objects + IDs)');
  console.log('    • data/verified.json   — Stage 3 output (verified leads + emails)');
  console.log('    • data/sent.json       — Stage 4 audit log (send results)');
  console.log('═'.repeat(60) + '\n');
}

// ─── Global error handler ───────────────────────────────────────────────────

run().catch((err) => {
  logger.divider();
  logger.error('Pipeline encountered an unrecoverable error and has stopped:');
  logger.error(err?.message ?? String(err));

  if (err?.response?.data) {
    logger.error('API Response body:', JSON.stringify(err.response.data, null, 2));
  }

  console.log('\n💡  Tip: Check the data/ folder — any stage that completed');
  console.log('         successfully will have saved a JSON checkpoint file.\n');
  process.exit(1);
});
// Final orchestrator check

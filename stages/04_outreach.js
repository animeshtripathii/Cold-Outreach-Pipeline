// Stage 4 — Cold outreach via Brevo Transactional Email API
// Sends a personalised email to each verified lead from Stage 3.
// Only runs after the user confirms the safety checkpoint in index.js.
// Results are written to data/sent.json as an audit trail.

import fs from 'fs/promises';
import path from 'path';
import * as SibApiV3Sdk from '@getbrevo/brevo';
import config from '../config.js';
import logger from '../utils/logger.js';
import { sleep } from '../utils/rateLimiter.js';

// Initialise Brevo SDK — handle both old (apiKey map) and newer (setApiKey) SDK versions
const apiInstance = new SibApiV3Sdk.TransactionalEmailsApi();
if (apiInstance.authentications?.apiKey) {
  apiInstance.authentications.apiKey.apiKey = config.brevo.apiKey;
} else {
  apiInstance.setApiKey(0, config.brevo.apiKey);
}

/**
 * Builds the plain-text version of the outreach email.
 * @param {{ firstName: string, companyName: string }} lead
 * @returns {string}
 */
function buildTextBody(lead) {
  const firstName   = lead.firstName   || 'there';
  const companyName = lead.companyName || 'your company';

  return [
    `Hi ${firstName},`,
    '',
    `I came across ${companyName} and was impressed by what your team is building.`,
    '',
    `I'm reaching out because I think there could be a strong fit between our solutions and ${companyName}'s growth trajectory. We help B2B tech teams streamline their outreach and accelerate pipeline — without increasing headcount.`,
    '',
    `Would you be open to a 15-minute call this week to explore if there's a mutual fit?`,
    '',
    `Looking forward to connecting,`,
    config.brevo.fromName,
  ].join('\n');
}

/**
 * Builds the HTML version of the outreach email.
 * @param {{ firstName: string, companyName: string }} lead
 * @returns {string}
 */
function buildHtmlBody(lead) {
  const firstName   = lead.firstName   || 'there';
  const companyName = lead.companyName || 'your company';

  return `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#222;line-height:1.7;max-width:600px;margin:0 auto;padding:24px;">
  <p>Hi <strong>${firstName}</strong>,</p>
  <p>I came across <strong>${companyName}</strong> and was impressed by what your team is building.</p>
  <p>I'm reaching out because I think there could be a strong fit between our solutions and ${companyName}'s growth trajectory. We help B2B tech teams streamline their outreach and accelerate pipeline — without increasing headcount.</p>
  <p>Would you be open to a <strong>15-minute call</strong> this week to explore if there's a mutual fit?</p>
  <p>Looking forward to connecting,<br><strong>${config.brevo.fromName}</strong></p>
</body>
</html>
`.trim();
}

/**
 * Sends one email via Brevo and returns the result.
 * @param {object} lead
 * @returns {Promise<{ messageId?: string, error?: string }>}
 */
async function sendEmail(lead) {
  const sendSmtpEmail = new SibApiV3Sdk.SendSmtpEmail();

  sendSmtpEmail.sender      = { name: config.brevo.fromName, email: config.brevo.fromEmail };
  sendSmtpEmail.to          = [{ email: lead.email, name: `${lead.firstName} ${lead.lastName}`.trim() }];
  sendSmtpEmail.subject     = `Quick question for ${lead.companyName}`;
  sendSmtpEmail.textContent = buildTextBody(lead);
  sendSmtpEmail.htmlContent = buildHtmlBody(lead);

  try {
    const result = await apiInstance.sendTransacEmail(sendSmtpEmail);
    const messageId = result?.body?.messageId ?? result?.messageId ?? 'sent';
    return { messageId };
  } catch (err) {
    const message =
      err?.response?.body?.message ??
      err?.response?.text ??
      err?.message ??
      String(err);
    return { error: message };
  }
}

/**
 * Entry point for Stage 4.
 * @param {Array} verifiedLeads - output from Stage 3
 * @returns {Promise<Array>} audit log entries
 */
export async function sendEmails(verifiedLeads) {
  logger.divider();
  logger.info('━━  STAGE 4: OUTREACH (Brevo Transactional Email)  ━━');
  logger.info(`[Outreach] Sending to ${verifiedLeads.length} verified lead(s)…`);

  const auditLog = [];

  for (const lead of verifiedLeads) {
    logger.divider('-');
    logger.info(`[Outreach] Sending to ${lead.firstName} ${lead.lastName} <${lead.email}> @ ${lead.companyName}…`);

    const { messageId, error } = await sendEmail(lead);

    auditLog.push({
      firstName:   lead.firstName,
      lastName:    lead.lastName,
      email:       lead.email,
      companyName: lead.companyName,
      title:       lead.title,
      sentAt:      new Date().toISOString(),
      ...(messageId ? { messageId } : {}),
      ...(error     ? { error     } : {}),
    });

    if (error) {
      logger.error(`[Outreach] ✖ FAILED for ${lead.email} — ${error}`);
    } else {
      logger.success(`[Outreach] ✔ Sent → ${lead.email}  (messageId: ${messageId})`);
    }

    await sleep(500); // small gap to avoid Brevo burst triggers
  }

  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data/sent.json'),
    JSON.stringify(auditLog, null, 2),
    'utf8'
  );
  logger.success('[Outreach] ✔ Audit log saved → data/sent.json');

  return auditLog;
}

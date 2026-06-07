/**
 * utils/prompt.js
 *
 * Terminal y/n safety checkpoint.
 * Displays a formatted lead summary table, then blocks until the user
 * explicitly types "y" (yes) or "n" / anything else (abort).
 */

import readline from 'readline';

/**
 * Prints a formatted summary table of verified leads.
 * @param {Array<{ firstName: string, lastName: string, title: string, companyName: string, email: string }>} leads
 */
function printLeadSummary(leads) {
  const COL = { name: 28, title: 32, company: 26, email: 36 };

  const pad = (str, len) => String(str ?? '').padEnd(len).slice(0, len);

  const line = '┼' + [COL.name, COL.title, COL.company, COL.email]
    .map((w) => '─'.repeat(w + 2))
    .join('┼') + '┼';

  const row = (n, t, c, e) =>
    '│ ' + pad(n, COL.name) + ' │ ' + pad(t, COL.title) + ' │ ' +
    pad(c, COL.company) + ' │ ' + pad(e, COL.email) + ' │';

  console.log('\n\x1b[1m📋  LEAD SUMMARY — Emails to be sent:\x1b[0m\n');
  console.log(line);
  console.log(row('Name', 'Title', 'Company', 'Email'));
  console.log(line);

  for (const lead of leads) {
    const name = `${lead.firstName ?? ''} ${lead.lastName ?? ''}`.trim();
    console.log(row(name, lead.title, lead.companyName, lead.email));
  }

  console.log(line);
  console.log(`\n  Total: \x1b[1m${leads.length}\x1b[0m email(s) will be sent.\n`);
}

/**
 * Asks the user to confirm before proceeding.
 * Resolves to `true` if the user types "y", `false` otherwise.
 * @returns {Promise<boolean>}
 */
function askConfirmation() {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    rl.question('⚡  Proceed and send these emails? [y/N]: ', (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'y');
    });
  });
}

/**
 * Full safety checkpoint — display summary and ask for confirmation.
 * Exits the process if the user does not confirm.
 * @param {Array} leads
 */
export async function safetyCheckpoint(leads) {
  printLeadSummary(leads);
  const confirmed = await askConfirmation();

  if (!confirmed) {
    console.log('\n🛑  Aborted by user. No emails were sent.\n');
    process.exit(0);
  }

  console.log('\n✅  Confirmed. Proceeding to send emails…\n');
}

/**
 * config.js
 *
 * Loads environment variables from .env and validates that every required
 * key is present BEFORE any pipeline stage runs. Exits with a clear error
 * message if anything is missing so the user knows exactly what to fix.
 */

import 'dotenv/config';

// Keys that MUST be set for the pipeline to function
const REQUIRED_KEYS = [
  'APOLLO_API_KEY',
  'PROSPEO_API_KEY',
  'BREVO_API_KEY',
  'BREVO_FROM_EMAIL',
  'BREVO_FROM_NAME',
];

/**
 * Checks that all required environment variables are present.
 * Terminates the process immediately if any are missing.
 */
function validateConfig() {
  const missing = REQUIRED_KEYS.filter((key) => !process.env[key]?.trim());

  if (missing.length > 0) {
    console.error('\n❌  Missing required environment variables:');
    missing.forEach((key) => console.error(`    • ${key}`));
    console.error(
      '\n👉  Copy .env.example → .env and fill in your API keys.\n'
    );
    process.exit(1);
  }
}

// Run validation immediately when this module is imported
validateConfig();

// Export typed config object so every module imports from one place
const config = {
  apollo: {
    apiKey: process.env.APOLLO_API_KEY,
    baseUrl: 'https://api.apollo.io/api/v1',
  },

  prospeo: {
    apiKey: process.env.PROSPEO_API_KEY,
    baseUrl: 'https://api.prospeo.io',
  },

  brevo: {
    apiKey:     process.env.BREVO_API_KEY,
    fromEmail:  process.env.BREVO_FROM_EMAIL,
    fromName:   process.env.BREVO_FROM_NAME,
  },

  pipeline: {
    maxCompanies:          parseInt(process.env.MAX_COMPANIES            ?? '5', 10),
    maxContactsPerCompany: parseInt(process.env.MAX_CONTACTS_PER_COMPANY ?? '2', 10),
  },
};

export default config;

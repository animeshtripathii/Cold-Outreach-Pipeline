/**
 * utils/logger.js
 *
 * Lightweight timestamped console logger.
 * Levels: info (cyan), warn (yellow), error (red), success (green).
 */

const RESET = '\x1b[0m';
const CYAN  = '\x1b[36m';
const YELLOW = '\x1b[33m';
const RED   = '\x1b[31m';
const GREEN = '\x1b[32m';
const DIM   = '\x1b[2m';

function timestamp() {
  return `${DIM}[${new Date().toISOString()}]${RESET}`;
}

const logger = {
  info:    (...args) => console.log(timestamp(), `${CYAN}ℹ${RESET}`, ...args),
  warn:    (...args) => console.warn(timestamp(), `${YELLOW}⚠${RESET}`, ...args),
  error:   (...args) => console.error(timestamp(), `${RED}✖${RESET}`, ...args),
  success: (...args) => console.log(timestamp(), `${GREEN}✔${RESET}`, ...args),
  divider: ()        => console.log(`\n${'─'.repeat(60)}\n`),
};

export default logger;

// Logger finalized

/**
 * utils/rateLimiter.js
 *
 * Wraps any async API call with:
 *   • Configurable retry count
 *   • Smart backoff on 429: reads Prospeo's x-minute-reset-seconds /
 *     x-second-reset-seconds headers, or standard Retry-After, before
 *     falling back to exponential backoff
 *   • Exponential backoff on 5xx (server error)
 *   • Clear logging on every retry attempt
 *
 * Usage:
 *   const result = await withRetry(() => axios.post(...), { retries: 3, baseDelayMs: 5000 });
 */

import logger from './logger.js';

const DEFAULT_RETRIES    = 3;
const DEFAULT_BASE_DELAY = 5000; // ms — increased to 5s to handle Prospeo per-second limit

/**
 * Sleeps for `ms` milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Determines whether an error is retryable (rate-limit or server-side).
 * @param {any} err - Axios error object
 * @returns {boolean}
 */
function isRetryable(err) {
  const status = err?.response?.status;
  return status === 429 || (status >= 500 && status < 600);
}

/**
 * Extracts the ideal wait time from a 429 response.
 *
 * Priority order:
 *   1. Prospeo x-minute-reset-seconds header (seconds until minute quota resets)
 *   2. Prospeo x-second-reset-seconds header (seconds until per-second quota resets)
 *   3. Standard Retry-After header (seconds or HTTP date)
 *   4. Falls back to exponential backoff calculation
 *
 * @param {any} err         - Axios error with response
 * @param {number} fallback - Fallback delay in ms if no header found
 * @returns {number} Delay in milliseconds
 */
function getRateLimitDelay(err, fallback) {
  const headers = err?.response?.headers ?? {};

  // Prospeo-specific: per-minute reset (most conservative — wait for full quota)
  const minuteReset = headers['x-minute-reset-seconds'];
  if (minuteReset) {
    const ms = (parseInt(minuteReset, 10) + 1) * 1000; // +1s buffer
    logger.warn(`[RateLimit] Prospeo minute quota resets in ${minuteReset}s — waiting ${ms}ms.`);
    return ms;
  }

  // Prospeo-specific: per-second reset
  const secondReset = headers['x-second-reset-seconds'];
  if (secondReset) {
    const ms = (parseInt(secondReset, 10) + 1) * 1000;
    logger.warn(`[RateLimit] Prospeo second quota resets in ${secondReset}s — waiting ${ms}ms.`);
    return ms;
  }

  // Standard Retry-After header (numeric seconds or HTTP date string)
  const retryAfter = headers['retry-after'];
  if (retryAfter) {
    const parsed = parseInt(retryAfter, 10);
    if (!isNaN(parsed)) {
      const ms = (parsed + 1) * 1000;
      logger.warn(`[RateLimit] Retry-After: ${parsed}s — waiting ${ms}ms.`);
      return ms;
    }
    // HTTP-date format
    const date = Date.parse(retryAfter);
    if (!isNaN(date)) {
      const ms = Math.max(date - Date.now() + 1000, 1000);
      logger.warn(`[RateLimit] Retry-After date: waiting ${ms}ms.`);
      return ms;
    }
  }

  return fallback;
}

/**
 * Executes `fn` with retry logic and smart rate-limit backoff.
 *
 * @param {() => Promise<any>} fn
 * @param {{ retries?: number, baseDelayMs?: number, label?: string }} [opts]
 * @returns {Promise<any>}
 */
export async function withRetry(fn, opts = {}) {
  const {
    retries     = DEFAULT_RETRIES,
    baseDelayMs = DEFAULT_BASE_DELAY,
    label       = 'request',
  } = opts;

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const isLast = attempt > retries;

      if (isLast || !isRetryable(err)) {
        throw err;
      }

      const status = err?.response?.status ?? 'unknown';

      let delay;
      if (status === 429) {
        // For rate-limit errors: prefer headers, fall back to exponential
        delay = getRateLimitDelay(err, baseDelayMs * Math.pow(2, attempt - 1));
      } else {
        // For 5xx: standard exponential backoff
        delay = baseDelayMs * Math.pow(2, attempt - 1);
      }

      logger.warn(
        `${label} failed (HTTP ${status}). Retrying attempt ${attempt + 1}/${retries + 1} in ${(delay / 1000).toFixed(1)}s…`
      );
      await sleep(delay);
    }
  }
}

// Rate limits checked

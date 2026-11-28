'use strict';

/**
 * Delivery rules.
 *   - order: inside one case, a message waits while an earlier one is failing
 *   - retries: exponential backoff, then `failed` for a person to see
 *   - Meta's customer service window: free-form messages only within 24 h of the customer's last
 *     message. Outside it the message is `held`, an approved template invites the customer to reply
 *     (once), and held messages go out, in order, as soon as the customer writes again.
 *     WaSender has no such window.
 */

const MAX_ATTEMPTS = 8;
const SERVICE_WINDOW_MS = 24 * 3600 * 1000;
const WINDOW_SAFETY_MS = 10 * 60 * 1000; // do not start a send seconds before the window closes

const backoffMs = (attempts) => Math.min(30000 * 2 ** attempts, 3600000);

function needsServiceWindow(provider) {
  return provider === 'cloud_api';
}

function windowOpen({ provider, lastInboundAt, now }) {
  if (!needsServiceWindow(provider)) return true;
  const t = lastInboundAt ? new Date(lastInboundAt).getTime() : NaN;
  return Number.isFinite(t) && now.getTime() - t < SERVICE_WINDOW_MS - WINDOW_SAFETY_MS;
}

/** The patch for an entry whose send failed. */
function failurePatch(entry, err, now) {
  const attempts = (entry.attempts || 0) + 1;
  const lastError = String((err && err.message) || err).slice(0, 200);
  return attempts >= MAX_ATTEMPTS
    ? { status: 'failed', attempts, lastError }
    : { attempts, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)).toISOString(), lastError };
}

module.exports = { MAX_ATTEMPTS, SERVICE_WINDOW_MS, backoffMs, needsServiceWindow, windowOpen, failurePatch };

'use strict';

/**
 * Delivery rules.
 *   - order: inside one case, a message waits while an earlier one is failing
 *   - retries: exponential backoff, then `failed` for a person to see
 *   - Meta's customer service window: free-form messages only within 24 h of the customer's last
 *     message. Outside it the message is `held`, an approved template invites the customer to reply
 *     (once), and held messages go out, in order, as soon as the customer writes again.
 *     WaSender has no such window.
 *   - fewer sends: consecutive texts of one case are sent as one message (WaSender allows one
 *     message every 5 s with account protection), within WhatsApp's length limit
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

const MAX_MERGED_LENGTH = 3500; // WhatsApp allows 4096 characters

/** The patch for an entry whose send failed. A provider's "retry after" wins over the backoff. */
function failurePatch(entry, err, now) {
  const attempts = (entry.attempts || 0) + 1;
  const lastError = String((err && err.message) || err).slice(0, 200);
  const waitMs = err && err.retryAfterSeconds ? Math.max(1000, err.retryAfterSeconds * 1000) : backoffMs(attempts);
  return attempts >= MAX_ATTEMPTS
    ? { status: 'failed', attempts, lastError, failedAt: now.toISOString(), alertPending: true } // the alerts module e-mails the platform team
    : { attempts, nextAttemptAt: new Date(now.getTime() + waitMs).toISOString(), lastError };
}

/**
 * Groups entries into sends: consecutive text entries of the same case and recipient become one
 * message (blank line between them); documents are sent alone. Order is kept.
 * Returns [{ entries, kind, text?, document? }].
 */
function toSends(entries) {
  const sends = [];
  for (const e of entries) {
    const last = sends[sends.length - 1];
    if (e.kind !== 'document' && last && last.kind === 'text' && last.entries[0].caseId === e.caseId && last.entries[0].to === e.to
      && last.text.length + 2 + String(e.text || '').length <= MAX_MERGED_LENGTH) {
      last.entries.push(e);
      last.text = `${last.text}\n\n${e.text || ''}`;
      continue;
    }
    sends.push(e.kind === 'document' ? { kind: 'document', entries: [e], text: e.text, document: e.document } : { kind: 'text', entries: [e], text: String(e.text || '') });
  }
  return sends;
}

module.exports = { MAX_ATTEMPTS, SERVICE_WINDOW_MS, backoffMs, needsServiceWindow, windowOpen, failurePatch, toSends };

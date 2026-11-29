'use strict';

/**
 * What deserves an e-mail, and how often.
 *   whatsapp_down    an insurer's number is linked and on, but not connected for DOWN_GRACE_MS:
 *                    to the insurer's admins and the platform team; again every REMIND_MS while it
 *                    lasts; once more when it is back
 *   messages_failed  WhatsApp messages that could not be delivered after every retry: to the platform
 *                    team, one e-mail per insurer per check
 *   error_spike      ERROR_SPIKE errors or more logged in the last hour: to the platform team
 */

const DOWN_GRACE_MS = 10 * 60 * 1000;   // a phone briefly offline is not an incident
const REMIND_MS = 24 * 3600 * 1000;
const ERROR_SPIKE = 30;
const DOWN_STATES = Object.freeze(['disconnected', 'logged_out', 'expired', 'need_scan', 'need_passkey']);

/** connection: { tenantId, enabled, linked, connection, connectionAt } from the WhatsApp module */
function isDown(c, now) {
  if (!c || !c.enabled || !c.linked || !DOWN_STATES.includes(c.connection)) return false;
  const since = c.connectionAt ? new Date(c.connectionAt).getTime() : NaN;
  return !Number.isFinite(since) || now.getTime() - since >= DOWN_GRACE_MS;
}

/**
 * Lasting conditions (open / remind / resolve). open: the stored open alerts { key: { lastSentAt } };
 * current: the conditions true now { key: details }. Returns the sends to make.
 */
function lastingActions({ open, current, now }) {
  const actions = [];
  for (const [key, details] of Object.entries(current)) {
    const was = open[key];
    if (!was) actions.push({ type: 'open', key, details });
    else if (now.getTime() - new Date(was.lastSentAt).getTime() >= REMIND_MS) actions.push({ type: 'remind', key, details });
  }
  for (const key of Object.keys(open)) if (!(key in current)) actions.push({ type: 'resolve', key, details: open[key].details || {} });
  return actions;
}

const hourKey = (d) => d.toISOString().slice(0, 13); // 2026-11-28T14

module.exports = { DOWN_GRACE_MS, REMIND_MS, ERROR_SPIKE, DOWN_STATES, isDown, lastingActions, hourKey };

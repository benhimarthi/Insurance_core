'use strict';

/**
 * Ports of the alerts module.
 *
 * @typedef {object} Mailer             { send({ to: string[], subject, text, html, idempotencyKey }) -> Promise }
 * @typedef {object} AlertStore         open alerts and the platform's settings
 * @property {() => Promise<object>} listOpen          { key: { kind, tenantId, details, openedAt, lastSentAt } }
 * @property {(key, alert) => Promise} saveOpen
 * @property {(key) => Promise} close
 * @property {() => Promise<{ emails: string[] }>} getSettings
 * @property {(settings, actor) => Promise} saveSettings
 * @typedef {object} ErrorCounter       { record(), countSince(date) -> Promise<number> }
 * @typedef {object} Signals            what the other modules report (wired in index.js)
 * @property {() => Promise<Array>} whatsappConnections   [{ tenantId, enabled, linked, connection, connectionAt, displayNumber }]
 * @property {() => Promise<Array>} failedMessages        [{ id, tenantId, lastError }] not yet alerted
 * @property {(ids) => Promise} ackFailedMessages
 * @typedef {object} Recipients         { tenantAdmins(tenantId) -> Promise<string[]> }
 * @typedef {object} TenantLoader       { load(tenantId) -> { tenant } | null }
 * @typedef {object} PlatformGuard      ({ caller }) -> identity, throws FORBIDDEN for non-platform staff
 */

module.exports = {};

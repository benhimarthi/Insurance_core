'use strict';

/**
 * Ports of the WhatsApp module.
 *
 * @typedef {object} SettingsStore    one insurer's WhatsApp settings, keys decrypted in memory only
 * @property {(tenantId) => Promise<StoredSettings|null>} get
 * @property {(tenantId, { settings, credentials, actor, reason }) => Promise<StoredSettings>} save  merges keys, writes an audit record
 *   StoredSettings: { provider, enabled, displayNumber, phoneNumberId?, template?, credentials, hints, updatedAt, updatedBy }
 *
 * @typedef {object} Providers        builds a provider adapter from stored settings
 * @property {(stored) => ProviderAdapter} create
 *
 * @typedef {object} ProviderAdapter  one WhatsApp provider account (WaSender session, Cloud API number)
 * @property {({ headers, rawBody }) => boolean} verifyRequest     webhook authenticity
 * @property {(query) => string|null} [verifySubscription]          Cloud API GET handshake: the challenge, or null
 * @property {(body) => Inbound[]} parseInbound                     { messageId, from: '+digits', text, attachments: [{ mimeType, filename, ref }] }
 * @property {(to, text) => Promise} sendText
 * @property {(to, { url, filename, mimeType, caption }) => Promise} sendDocument
 * @property {(to, { name, language }) => Promise} [sendTemplate]   Cloud API only
 * @property {(attachment) => Promise<Buffer>} downloadMedia
 *   Errors: err.windowClosed = true when the provider refuses a free-form message (outside 24 h).
 *
 * @typedef {object} Conversation     the conversation module
 * @property {({ tenantId, tenant, config, inbound }) => Promise<{ duplicate, caseDoc?, outbox? }>} receive
 *
 * @typedef {object} Outbox           the shared outbox (src/server/repository.js)
 * @property {(limit) => Promise<Entry[]>} listDue                   pending entries due now
 * @property {(id, patch) => Promise} mark
 * @property {(tenantId, customerId) => Promise<Entry[]>} takeWaiting  held and pending entries of a customer, held ones set back to pending (oldest first)
 * @property {(tenantId, customerId) => Promise<boolean>} hasHeld
 * @property {(tenantId, customerId) => Promise<object|null>} getCustomer   for lastInboundAt
 *
 * @typedef {object} Files            signed links for documents (policy PDFs)
 * @property {(path, ttlMs) => Promise<string>} getSignedUrl
 *
 * @typedef {object} Authorizer       the auth module: ({ caller, tenantId, permission, reason }) => context
 * @typedef {object} TenantLoader     { load(tenantId) -> { tenant, config } | null }
 */

module.exports = {};

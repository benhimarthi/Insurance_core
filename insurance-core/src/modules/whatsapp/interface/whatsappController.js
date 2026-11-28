'use strict';

const { AppError } = require('../../../shared/errors');

/**
 * The `whatsapp` callable (platform team, tenants:manage, with a reason):
 *   get, configure { settings, credentials? }, setEnabled { enabled }, sendTest { to }
 *   linking a WaSender number by QR code: saveAccountToken { token }, startLink { displayNumber }, linkStatus, unlink
 *   the insurer's admin (channel:manage): status, reconnect, linkStatus, sendTest
 */
function createWhatsAppController(api) {
  const actions = {
    get: ({ c }) => api.getWhatsAppSettings(c),
    configure: ({ c, d }) => api.configureWhatsApp({ ...c, settings: d.settings, credentials: d.credentials }),
    setEnabled: ({ c, d }) => api.setWhatsAppEnabled({ ...c, enabled: d.enabled }),
    sendTest: ({ c, d }) => api.sendWhatsAppTest({ ...c, to: d.to }),
    saveAccountToken: ({ c, d }) => api.saveAccountToken({ ...c, token: d.token }),
    startLink: ({ c, d }) => api.startLink({ ...c, displayNumber: d.displayNumber }),
    linkStatus: ({ c }) => api.linkStatus(c),
    unlink: ({ c }) => api.unlink(c),
    status: ({ c }) => api.getWhatsAppStatus(c),
    reconnect: ({ c }) => api.reconnect(c),
  };
  return async function handle({ auth, data }) {
    const d = data || {};
    const action = Object.prototype.hasOwnProperty.call(actions, d.action) ? actions[d.action] : null;
    if (!action) throw new AppError('invalid-argument', 'Unknown action.');
    if (typeof d.tenantId !== 'string' || !d.tenantId) throw new AppError('invalid-argument', 'Invalid tenant.');
    return action({ d, c: { caller: auth, tenantId: d.tenantId, reason: d.reason } });
  };
}

/** The provider webhook over HTTP: { method, tenantId, headers, rawBody, body, query } -> { status, body | text }. */
function createWebhookController({ receive, verifySubscription }) {
  return async function handleWebhook({ method, tenantId, headers, rawBody, body, query }) {
    if (typeof tenantId !== 'string' || !/^[a-z0-9-]{3,40}$/.test(tenantId)) return { status: 404, body: { error: 'unknown_tenant' } };
    if (method === 'GET') return verifySubscription({ tenantId, query });
    if (method !== 'POST') return { status: 405, body: { error: 'method_not_allowed' } };
    return receive({ tenantId, headers, rawBody, body });
  };
}

module.exports = { createWhatsAppController, createWebhookController };

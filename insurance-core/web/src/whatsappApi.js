/**
 * Client of the `whatsapp` callable (platform team). Reads reuse a reason asked once per insurer per
 * page load, like the tenants client; changes carry the note typed in the panel.
 */
export function createWhatsAppApi({ call, askReason, getContext }) {
  const sessionReasons = new Map();

  async function readReason(tenantId) {
    const ctx = getContext();
    const viaPlatform = ctx && ctx.tenantId === tenantId && (ctx.access === 'platform' || (ctx.platformOnly || []).includes('tenants:manage'));
    if (!viaPlatform) return undefined;
    if (!sessionReasons.has(tenantId)) {
      const reason = await askReason('whatsapp');
      if (typeof reason !== 'string' || reason.trim().length < 5) throw Object.assign(new Error('REASON_CANCELLED'), { code: 'cancelled' });
      sessionReasons.set(tenantId, reason.trim());
    }
    return sessionReasons.get(tenantId);
  }

  const w = (tenantId, payload) => call('whatsapp', { tenantId, ...payload });
  return {
    get: async (tenantId) => w(tenantId, { action: 'get', reason: await readReason(tenantId) }),
    configure: (tenantId, { settings, credentials, reason }) => w(tenantId, { action: 'configure', settings, credentials, reason }),
    setEnabled: (tenantId, { enabled, reason }) => w(tenantId, { action: 'setEnabled', enabled, reason }),
    sendTest: (tenantId, { to, reason }) => w(tenantId, { action: 'sendTest', to, reason }),
    // linking a WaSender number by QR code
    saveAccountToken: (tenantId, { token, reason }) => w(tenantId, { action: 'saveAccountToken', token, reason }),
    startLink: (tenantId, { displayNumber, reason }) => w(tenantId, { action: 'startLink', displayNumber, reason }),
    linkStatus: async (tenantId) => w(tenantId, { action: 'linkStatus', reason: await readReason(tenantId) }),
    unlink: (tenantId, { reason }) => w(tenantId, { action: 'unlink', reason }),
    // the insurer's admin (channel:manage): no reason needed for their own insurer
    status: async (tenantId) => w(tenantId, { action: 'status', reason: await readReason(tenantId) }),
    reconnect: async (tenantId) => w(tenantId, { action: 'reconnect', reason: await readReason(tenantId) }),
  };
}

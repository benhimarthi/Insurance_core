'use strict';

/**
 * WaSender account API (Personal Access Token, account-level): creates and links sessions, so the
 * platform team can connect an insurer's number from the staff app by scanning a QR code.
 * Per WaSender's API docs:
 *   POST   /whatsapp-sessions                    create -> data { id, status, api_key, webhook_secret, ... }
 *   PUT    /whatsapp-sessions/{id}               update (webhook settings synced when connected)
 *   GET    /whatsapp-sessions/{id}               details -> data { status, api_key, webhook_secret, ... }
 *   POST   /whatsapp-sessions/{id}/connect       -> data { status: NEED_SCAN, qrCode } | { status: CONNECTED }
 *   GET    /whatsapp-sessions/{id}/qrcode        -> data { qrCode }   (the QR string; the browser draws it)
 *   POST   /whatsapp-sessions/{id}/disconnect
 * Errors carry `providerError` (WaSender's message: no subscription, session limit...).
 */
function createWaSenderAccount({ token, baseUrl = 'https://www.wasenderapi.com/api', fetchImpl = fetch }) {
  async function call(method, path, body) {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    try { json = res.status === 204 ? {} : await res.json(); } catch { json = null; }
    if (!res.ok || (json && json.success === false)) {
      const msg = (json && (json.error || json.message)) || `HTTP ${res.status}`;
      throw Object.assign(new Error(`WaSender ${method} ${path.replace(/\d+/g, ':id')} failed: ${String(msg).slice(0, 160)}`), { providerError: String(msg).slice(0, 200), status: res.status });
    }
    return (json && json.data) || {};
  }
  const sid = (id) => {
    if (!/^\d{1,18}$/.test(String(id))) throw new Error('bad WaSender session id');
    return String(id);
  };
  const session = (d) => ({
    id: d.id, status: String(d.status || '').toLowerCase() || null,
    apiKey: d.api_key || null, webhookSecret: d.webhook_secret || null, phoneNumber: d.phone_number || null,
  });

  return {
    async createSession(p) { return session(await call('POST', '/whatsapp-sessions', p)); },
    async updateSession(id, p) { return session(await call('PUT', `/whatsapp-sessions/${sid(id)}`, p)); },
    async getSession(id) { return session(await call('GET', `/whatsapp-sessions/${sid(id)}`)); },
    async connect(id) {
      const d = await call('POST', `/whatsapp-sessions/${sid(id)}/connect`, {});
      return { status: String(d.status || '').toLowerCase(), qrCode: d.qrCode || null };
    },
    async getQrCode(id) { return (await call('GET', `/whatsapp-sessions/${sid(id)}/qrcode`)).qrCode || null; },
    async disconnect(id) { await call('POST', `/whatsapp-sessions/${sid(id)}/disconnect`, {}); },
  };
}

module.exports = { createWaSenderAccount };

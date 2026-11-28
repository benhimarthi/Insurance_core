'use strict';

const { safeEqual } = require('../../../shared/crypto');

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/**
 * WaSender (a WhatsApp Web session behind an HTTP API), per WaSender's API docs (wasenderapi.com/api-docs).
 * Credentials: { apiKey, webhookSecret } of one session.
 *   - send:     POST {baseUrl}/send-message, Bearer session API key: { to, text } or { to, text, documentUrl, fileName }
 *   - webhook:  header X-Webhook-Signature equals the session's webhook secret (a shared secret, not an HMAC);
 *               event "messages.received": data.messages { key.id, key.fromMe, key.cleanedSenderPn, messageBody,
 *               message.imageMessage | documentMessage }; event "session.status": data.status
 *   - media:    POST {baseUrl}/decrypt-media { data: { messages: { key, message } } } -> { publicUrl }
 *   - limits:   HTTP 429 with retry_after (seconds): 5 s with account protection, 60 s on a trial.
 *               Short waits are waited out here; longer ones go back to the outbox (err.retryAfterSeconds).
 */
const MAX_INLINE_WAIT_S = 6;

function createWaSenderAdapter({ apiKey, webhookSecret, baseUrl = 'https://www.wasenderapi.com/api', fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const digits = (s) => String(s || '').replace(/\D/g, '');

  async function post(endpoint, payload, attempt = 1) {
    const res = await fetchImpl(`${baseUrl}/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) {
      let wait = 5;
      try { wait = Number((await res.json()).retry_after) || wait; } catch { /* default */ }
      if (wait <= MAX_INLINE_WAIT_S && attempt < 4) { await sleep(wait * 1000 + 250); return post(endpoint, payload, attempt + 1); }
      throw Object.assign(new Error(`WaSender rate limit: retry in ${wait} s`), { retryAfterSeconds: wait });
    }
    if (!res.ok) {
      let detail = '';
      try { const b = await res.json(); detail = b.message || b.error || ''; } catch { /* not JSON */ }
      throw new Error(`WaSender ${endpoint} failed with HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 120)}` : ''}`);
    }
    return res.json();
  }

  return {
    verifyRequest({ headers }) {
      return safeEqual(headers && headers['x-webhook-signature'], webhookSecret);
    },

    /** session.status events: the session's new state (connected, need_scan, logged_out...). */
    parseStatus(body) {
      return body && body.event === 'session.status' && body.data && typeof body.data.status === 'string' ? body.data.status.toLowerCase() : null;
    },

    parseInbound(body) {
      if (!body || body.event !== 'messages.received') return [];
      const raw = body.data && body.data.messages;
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const out = [];
      for (const m of list) {
        if (!m || !m.key || m.key.fromMe) continue; // our own echoes
        if (String(m.key.remoteJid || '').endsWith('@g.us')) continue; // groups (also ignored at the session level)
        const from = digits(m.key.cleanedSenderPn);
        if (!from || !m.key.id) continue;
        const attachments = [];
        const media = m.message && (m.message.imageMessage || m.message.documentMessage);
        if (media) attachments.push({ mimeType: media.mimetype, filename: media.fileName || null, ref: { key: m.key, message: m.message } });
        out.push({ messageId: String(m.key.id), from: `+${from}`, text: m.messageBody || (media && media.caption) || '', attachments });
      }
      return out;
    },

    sendText: (to, text) => post('send-message', { to, text }),

    sendDocument: (to, { url, filename, caption }) => post('send-message', { to, ...(caption ? { text: caption } : {}), documentUrl: url, fileName: filename }),

    async downloadMedia(attachment) {
      const decrypted = await post('decrypt-media', { data: { messages: attachment.ref } });
      const url = decrypted && (decrypted.publicUrl || (decrypted.data && decrypted.data.publicUrl));
      if (!url) throw new Error('WaSender did not return a media URL');
      const res = await fetchImpl(url);
      if (!res.ok) throw new Error(`Media download failed with HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_MEDIA_BYTES) throw new Error('media too large');
      return bytes;
    },
  };
}

module.exports = { createWaSenderAdapter };

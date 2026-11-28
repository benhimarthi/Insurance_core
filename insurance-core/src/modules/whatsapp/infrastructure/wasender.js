'use strict';

const { safeEqual } = require('../../../shared/crypto');

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/**
 * WaSender (a WhatsApp Web session behind an HTTP API). Credentials: { apiKey, webhookSecret }.
 *   - send:    POST {baseUrl}/send-message, Bearer session API key, body { to, text }
 *   - webhook: header x-webhook-signature equals the webhook secret (a shared secret, not an HMAC);
 *              event "messages.received" with data.messages.{ key.id, key.cleanedSenderPn, key.fromMe, messageBody }
 * NOT verified against live WaSender yet (check on the first live test and adjust only this file):
 * document sending (documentUrl / fileName fields) and media download (/decrypt-media and the
 * imageMessage / documentMessage payload shape). A failure there is safe: the outbox retries a
 * document, and an unreadable photo makes the chat ask for it again.
 */
function createWaSenderAdapter({ apiKey, webhookSecret, baseUrl = 'https://www.wasenderapi.com/api', fetchImpl = fetch }) {
  const digits = (s) => String(s || '').replace(/\D/g, '');

  async function post(endpoint, payload) {
    const res = await fetchImpl(`${baseUrl}/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`WaSender ${endpoint} failed with HTTP ${res.status}`);
    return res.json();
  }

  return {
    verifyRequest({ headers }) {
      return safeEqual(headers && headers['x-webhook-signature'], webhookSecret);
    },

    parseInbound(body) {
      if (!body || body.event !== 'messages.received') return [];
      const raw = body.data && body.data.messages;
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const out = [];
      for (const m of list) {
        if (!m || !m.key || m.key.fromMe) continue; // our own echoes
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

    sendDocument: (to, { url, filename, caption }) => post('send-message', { to, text: caption || '', documentUrl: url, fileName: filename }), // UNVERIFIED field names

    async downloadMedia(attachment) { // UNVERIFIED endpoint and response shape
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

'use strict';

const crypto = require('crypto');
const { safeEqual } = require('../../../shared/crypto');

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const WINDOW_CLOSED_CODES = new Set([131047]); // "Re-engagement message": more than 24 h since the customer's last message

/**
 * Meta WhatsApp Cloud API (Graph API). Credentials: { accessToken, appSecret, verifyToken };
 * settings: phoneNumberId. Written from Meta's documented API; check on the first live test:
 *   - webhook GET  ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...  -> echo the challenge
 *   - webhook POST header X-Hub-Signature-256: "sha256=" + HMAC-SHA256(appSecret, raw body), hex
 *   - messages     entry[].changes[].value.messages[] (value.statuses: delivery receipts, ignored)
 *   - send         POST /{version}/{phoneNumberId}/messages  { messaging_product: "whatsapp", to, type, ... }
 *   - media        GET /{version}/{mediaId} -> { url }, then GET url with the same Bearer token
 * graphVersion is a parameter because Meta retires old versions.
 */
function createCloudApiAdapter({ accessToken, appSecret, verifyToken, phoneNumberId, graphVersion = 'v21.0', baseUrl = 'https://graph.facebook.com', fetchImpl = fetch }) {
  const api = `${baseUrl}/${graphVersion}`;
  const auth = { authorization: `Bearer ${accessToken}` };

  async function send(to, message) {
    const res = await fetchImpl(`${api}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to).replace(/\D/g, ''), ...message }),
    });
    if (res.ok) return res.json();
    let code = null;
    let detail = '';
    try { const e = (await res.json()).error || {}; code = e.code; detail = e.message || ''; } catch { /* not JSON */ }
    const err = new Error(`Cloud API send failed with HTTP ${res.status}${code ? ` (code ${code})` : ''}${detail ? `: ${String(detail).slice(0, 120)}` : ''}`);
    if (WINDOW_CLOSED_CODES.has(Number(code))) err.windowClosed = true;
    throw err;
  }

  function textOf(m) {
    switch (m.type) {
      case 'text': return (m.text && m.text.body) || '';
      case 'image': return (m.image && m.image.caption) || '';
      case 'document': return (m.document && m.document.caption) || '';
      case 'button': return (m.button && m.button.text) || '';
      case 'interactive': {
        const i = m.interactive || {};
        return (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '';
      }
      default: return ''; // audio, stickers, locations...: the conversation asks again
    }
  }

  return {
    verifySubscription(query) {
      if (query['hub.mode'] !== 'subscribe' || !safeEqual(query['hub.verify_token'], verifyToken)) return null;
      const challenge = String(query['hub.challenge'] || '');
      return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
    },

    verifyRequest({ headers, rawBody }) {
      if (!rawBody || !appSecret) return false;
      const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
      return safeEqual(headers && headers['x-hub-signature-256'], expected);
    },

    parseInbound(body) {
      if (!body || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return [];
      const out = [];
      for (const entry of body.entry) {
        for (const change of (entry && entry.changes) || []) {
          const v = change && change.field === 'messages' ? change.value : null;
          if (!v || !Array.isArray(v.messages)) continue;
          if (v.metadata && v.metadata.phone_number_id && String(v.metadata.phone_number_id) !== String(phoneNumberId)) continue; // another number
          for (const m of v.messages) {
            if (!m || !m.id || !/^\d{6,15}$/.test(String(m.from || ''))) continue;
            const media = m.type === 'image' ? m.image : m.type === 'document' ? m.document : null;
            const attachments = media && media.id ? [{ mimeType: media.mime_type, filename: media.filename || null, ref: { mediaId: String(media.id) } }] : [];
            out.push({ messageId: String(m.id), from: `+${m.from}`, text: textOf(m), attachments });
          }
        }
      }
      return out;
    },

    sendText: (to, text) => send(to, { type: 'text', text: { body: String(text).slice(0, 4096), preview_url: true } }),

    sendDocument: (to, { url, filename, caption }) => send(to, { type: 'document', document: { link: url, filename, ...(caption ? { caption: String(caption).slice(0, 1024) } : {}) } }),

    sendTemplate: (to, { name, language }) => send(to, { type: 'template', template: { name, language: { code: language } } }),

    async downloadMedia(attachment) {
      const id = attachment && attachment.ref && attachment.ref.mediaId;
      if (!id || !/^\d+$/.test(id)) throw new Error('bad media id');
      const meta = await fetchImpl(`${api}/${id}`, { headers: auth });
      if (!meta.ok) throw new Error(`Cloud API media lookup failed with HTTP ${meta.status}`);
      const info = await meta.json();
      if (!info.url || !/^https:\/\//.test(info.url)) throw new Error('Cloud API returned no media URL');
      if (info.file_size && Number(info.file_size) > MAX_MEDIA_BYTES) throw new Error('media too large');
      const res = await fetchImpl(info.url, { headers: auth });
      if (!res.ok) throw new Error(`Cloud API media download failed with HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_MEDIA_BYTES) throw new Error('media too large');
      return bytes;
    },
  };
}

module.exports = { createCloudApiAdapter, WINDOW_CLOSED_CODES };

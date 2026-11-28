'use strict';

/**
 * Resend (resend.com), per its API reference: POST https://api.resend.com/emails, Bearer API key,
 * { from, to: [...] (max 50), subject, html, text }; header Idempotency-Key (kept 24 h) against
 * duplicates on retry; 429 when over the rate limit (10 requests/s per team).
 * `from` must be on a domain verified in Resend; onboarding@resend.dev only reaches the account owner.
 */
function createResendMailer({ apiKey, from, baseUrl = 'https://api.resend.com', fetchImpl = fetch }) {
  if (!apiKey) throw new Error('Resend needs an API key (RESEND_API_KEY).');
  if (!from) throw new Error('Resend needs a sender (ALERTS_FROM), e.g. "Insurance Core <alertes@your-domain>".');
  return {
    async send({ to, subject, text, html, idempotencyKey }) {
      const res = await fetchImpl(`${baseUrl}/emails`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(idempotencyKey ? { 'idempotency-key': String(idempotencyKey).slice(0, 256) } : {}) },
        body: JSON.stringify({ from, to: to.slice(0, 50), subject, text, html }),
      });
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (!res.ok) {
        const msg = (body && (body.message || body.error || body.name)) || `HTTP ${res.status}`;
        throw Object.assign(new Error(`Resend failed with HTTP ${res.status}: ${String(msg).slice(0, 160)}`), { providerError: String(msg).slice(0, 200) });
      }
      return { id: body && body.id };
    },
  };
}

module.exports = { createResendMailer };

'use strict';

const { safeEqual } = require('../../../shared/crypto');

/**
 * In-memory provider for tests and local demos: inbound is already normalized ({ messages: [...] }),
 * sends are recorded. `failNext` makes the next N sends fail; `windowClosedNext` makes them fail as
 * Meta does outside the 24 h window; `withTemplates` adds sendTemplate (Cloud API behaviour).
 */
function createMemoryProvider({ secret = 'test-secret', withTemplates = false } = {}) {
  const p = {
    sent: [],
    failNext: 0,
    windowClosedNext: 0,
    verifyRequest: ({ headers }) => safeEqual(headers && headers['x-webhook-signature'], secret),
    verifySubscription: (q) => (q && q['hub.verify_token'] === secret ? String(q['hub.challenge']) : null),
    parseInbound: (body) => ((body && body.messages) || []).map((m) => ({ ...m, attachments: (m.attachments || []).map((a) => ({ ...a, ref: a })) })),
    async sendText(to, text) { maybeFail(); p.sent.push({ kind: 'text', to, text }); },
    async sendDocument(to, doc) { maybeFail(); p.sent.push({ kind: 'document', to, ...doc }); },
    // a real JPEG header: uploads are checked by content, not by declared type
    async downloadMedia() { return Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.from('fake-jpeg-body')]); },
    texts: () => p.sent.filter((s) => s.kind === 'text').map((s) => s.text),
  };
  if (withTemplates) p.sendTemplate = async (to, t) => { p.sent.push({ kind: 'template', to, ...t }); };
  function maybeFail() {
    if (p.windowClosedNext > 0) { p.windowClosedNext -= 1; throw Object.assign(new Error('window closed (code 131047)'), { windowClosed: true }); }
    if (p.failNext > 0) { p.failNext -= 1; throw new Error('send failed'); }
  }
  return p;
}

module.exports = { createMemoryProvider };

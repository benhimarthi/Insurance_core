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

/**
 * In-memory WaSender account for tests: sessions go need_scan -> connected when `scan(id)` is called.
 * `failNext` makes the next call fail as WaSender does (e.g. no subscription).
 */
function createMemoryWaSenderAccount() {
  const sessions = new Map();
  let next = 1;
  const a = {
    sessions, calls: [], failNext: null,
    scan(id) { sessions.get(id).status = 'connected'; },
    guard(name, args) { a.calls.push([name, ...args]); if (a.failNext) { const m = a.failNext; a.failNext = null; throw Object.assign(new Error(m), { providerError: m }); } },
    async createSession(p) { a.guard('create', [p]); const id = next++; const s = { id, status: 'disconnected', apiKey: `sess-key-${id}-abcdef`, webhookSecret: `hook-secret-${id}-abcd`, options: p }; sessions.set(id, s); return { ...s }; },
    async updateSession(id, p) { a.guard('update', [id, p]); Object.assign(sessions.get(id), { options: p }); return { ...sessions.get(id) }; },
    async getSession(id) { a.guard('get', [id]); return { ...sessions.get(id) }; },
    async connect(id) { a.guard('connect', [id]); const s = sessions.get(id); if (s.status === 'connected') return { status: 'connected', qrCode: null }; s.status = 'need_scan'; return { status: 'need_scan', qrCode: `2@qr-${id}-${a.calls.length}` }; },
    async getQrCode(id) { a.guard('qrcode', [id]); return `2@qr-${id}-${a.calls.length}`; },
    async disconnect(id) { a.guard('disconnect', [id]); sessions.get(id).status = 'disconnected'; },
  };
  return a;
}

module.exports = { createMemoryProvider, createMemoryWaSenderAccount };

'use strict';

const MAX_INBOUND_PER_CALL = 20;

/**
 * The provider's webhook for one insurer: check it is really the provider, hand each customer message
 * to the conversation module, then send the replies. Messages still waiting for this customer (held
 * outside Meta's 24 h window, or behind a failed one) go first, in order: the customer just wrote,
 * so the window is open again.
 *
 * Answers: 200 (also for events that are not messages: providers retry anything else), 401 bad
 * signature, 404 unknown or disabled insurer, 500 when a message failed (the provider redelivers;
 * the conversation module deduplicates).
 */
function makeReceive({ tenants, settingsStore, providers, conversation, outbox, deliver, logger }) {
  async function setup(tenantId) {
    const loaded = await tenants.load(tenantId);
    if (!loaded) return { error: { status: 404, body: { error: 'unknown_tenant' } } };
    const stored = await settingsStore.get(tenantId);
    if (!stored || !stored.enabled) return { error: { status: 404, body: { error: 'whatsapp_not_enabled' } } };
    return { loaded, stored, adapter: providers.create(stored) };
  }

  /** Cloud API subscription check (GET): echo the challenge if the verify token matches. */
  async function verifySubscription({ tenantId, query }) {
    const s = await setup(tenantId);
    if (s.error) return s.error;
    const challenge = s.adapter.verifySubscription ? s.adapter.verifySubscription(query || {}) : null;
    return challenge === null ? { status: 403, body: { error: 'bad_verify_token' } } : { status: 200, text: challenge };
  }

  async function receive({ tenantId, headers, rawBody, body }) {
    const s = await setup(tenantId);
    if (s.error) return s.error;
    const { loaded, adapter } = s;
    if (!adapter.verifyRequest({ headers: headers || {}, rawBody })) return { status: 401, body: { error: 'bad_signature' } };

    const connection = adapter.parseStatus ? adapter.parseStatus(body) : null; // WaSender session.status
    if (connection) {
      await settingsStore.saveConnection(tenantId, connection);
      if (connection !== 'connected') logger.error(`whatsapp ${tenantId}: session is ${connection}`);
      return { status: 200, body: { ok: true } };
    }

    let failed = false;
    for (const m of adapter.parseInbound(body).slice(0, MAX_INBOUND_PER_CALL)) {
      try {
        const inbound = {
          messageId: m.messageId,
          from: m.from,
          text: m.text || '',
          channel: 'whatsapp',
          attachments: (m.attachments || []).map((a) => ({
            mimeType: a.mimeType, filename: a.filename || null, download: () => adapter.downloadMedia(a),
            ...(a.demoFixture ? { demoFixture: a.demoFixture } : {}), // test provider only; the conversation keeps it for demo insurers
          })),
        };
        const res = await conversation.receive({ tenantId, ...loaded, inbound });
        if (res.duplicate) continue;
        const customerId = res.caseDoc && res.caseDoc.customerId;
        const waiting = customerId ? await outbox.takeWaiting(tenantId, customerId) : []; // includes this reply's entries
        const ids = new Set(waiting.map((e) => e.id));
        await deliver([...waiting, ...(res.outbox || []).filter((e) => !ids.has(e.id))], { openWindows: new Set([`${tenantId}|${customerId}`]) });
      } catch (err) {
        failed = true;
        logger.error(`whatsapp inbound ${m.messageId} failed: ${err.message}`);
      }
    }
    return { status: failed ? 500 : 200, body: { ok: !failed } };
  }

  return { receive, verifySubscription };
}

module.exports = { makeReceive };

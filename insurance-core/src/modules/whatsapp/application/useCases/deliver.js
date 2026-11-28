'use strict';

const { windowOpen, needsServiceWindow, failurePatch } = require('../../domain/delivery');

/**
 * Sends outbox entries of the WhatsApp channel, at least once, in order per case (see domain/delivery.js).
 * openWindows: customers known to have just written (`${tenantId}|${customerId}`), before their
 * customer record shows it.
 */
function makeDeliver({ settingsStore, providers, outbox, files, clock, logger }) {
  return async function deliver(entries, { openWindows = new Set() } = {}) {
    const stats = { sent: 0, failed: 0, held: 0 };
    const blockedCases = new Set();
    const adapters = new Map(); // tenantId -> { stored, adapter } | null, for this run
    const reengaged = new Set();

    async function adapterFor(tenantId) {
      if (!adapters.has(tenantId)) {
        const stored = await settingsStore.get(tenantId);
        adapters.set(tenantId, stored && stored.enabled ? { stored, adapter: providers.create(stored) } : null);
      }
      return adapters.get(tenantId);
    }

    async function hold(e, stored, adapter) {
      const key = `${e.tenantId}|${e.customerId}`;
      let note = null;
      if (!reengaged.has(key)) {
        reengaged.add(key);
        const alreadyHeld = await outbox.hasHeld(e.tenantId, e.customerId);
        if (!alreadyHeld && stored.template && adapter.sendTemplate) {
          try { await adapter.sendTemplate(e.to, stored.template); note = 'template_sent'; } catch (err) { note = `template_failed: ${String(err.message).slice(0, 120)}`; }
        } else if (!alreadyHeld && !stored.template) {
          note = 'no_template';
          logger.error(`whatsapp ${e.tenantId}: customer outside the 24 h window and no template configured; message held`);
        }
      }
      await outbox.mark(e.id, { status: 'held', heldAt: clock.now().toISOString(), ...(note ? { holdNote: note } : {}) });
      stats.held += 1;
    }

    for (const e of entries) {
      if (e.status !== 'pending' || e.channel !== 'whatsapp' || blockedCases.has(e.caseId)) continue;
      const now = clock.now();
      try {
        const a = await adapterFor(e.tenantId);
        if (!a) throw new Error('WhatsApp is not set up or not enabled for this insurer');
        const { stored, adapter } = a;
        if (!e.to) throw new Error('no WhatsApp number for this customer');

        if (needsServiceWindow(stored.provider) && !openWindows.has(`${e.tenantId}|${e.customerId}`)) {
          const customer = e.customerId ? await outbox.getCustomer(e.tenantId, e.customerId) : null;
          if (!windowOpen({ provider: stored.provider, lastInboundAt: customer && customer.lastInboundAt, now })) {
            await hold(e, stored, adapter);
            blockedCases.add(e.caseId); // later messages of the case wait behind it
            continue;
          }
        }

        if (e.kind === 'document') {
          const url = await files.getSignedUrl(e.document.path, 15 * 60 * 1000);
          await adapter.sendDocument(e.to, { url, filename: e.document.filename, mimeType: e.document.mimeType, caption: e.text });
        } else {
          await adapter.sendText(e.to, e.text);
        }
        await outbox.mark(e.id, { status: 'sent', attempts: (e.attempts || 0) + 1, sentAt: now.toISOString() });
        stats.sent += 1;
      } catch (err) {
        const a = adapters.get(e.tenantId);
        if (err && err.windowClosed && a) { // the provider says the window is closed: hold instead of retrying
          await hold(e, a.stored, a.adapter);
          blockedCases.add(e.caseId);
          continue;
        }
        await outbox.mark(e.id, failurePatch(e, err, now));
        logger.error(`whatsapp outbox ${e.id} failed (attempt ${(e.attempts || 0) + 1}): ${err.message}`);
        blockedCases.add(e.caseId);
        stats.failed += 1;
      }
    }
    return stats;
  };
}

module.exports = { makeDeliver };

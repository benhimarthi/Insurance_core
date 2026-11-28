'use strict';

const { isDown, lastingActions, ERROR_SPIKE, hourKey } = require('../../domain/rules');
const messages = require('../../domain/messages');

/** One pass of the checks (the scheduled job). Never throws: a failed send is retried next pass. */
function makeRunChecks({ store, signals, errors, recipients, mailer, tenants, appUrl, clock, logger }) {
  const nameOf = async (tenantId) => { const t = await tenants.load(tenantId).catch(() => null); return (t && t.tenant && t.tenant.name) || tenantId; };
  const unique = (list) => [...new Set(list.filter(Boolean).map((e) => String(e).trim().toLowerCase()))];

  async function send(to, mail, idempotencyKey) {
    const list = unique(to);
    if (!list.length) { logger.error(`alert "${mail.subject}" has no recipient`); return false; }
    try { await mailer.send({ to: list, ...mail, idempotencyKey }); return true; } catch (err) { logger.error(`alert e-mail failed: ${err.message}`); return false; }
  }

  return async function runChecks() {
    const now = clock.now();
    const report = { sent: 0, open: 0 };
    const platform = (await store.getSettings()).emails || [];

    // lasting conditions: WhatsApp numbers down, error spike
    const current = {};
    for (const c of await signals.whatsappConnections()) {
      if (isDown(c, now)) current[`whatsapp_down:${c.tenantId}`] = { kind: 'whatsapp_down', tenantId: c.tenantId, displayNumber: c.displayNumber || null, connection: c.connection };
    }
    const errorCount = await errors.countSince(new Date(now.getTime() - 3600 * 1000));
    if (errorCount >= ERROR_SPIKE) current.error_spike = { kind: 'error_spike', count: errorCount };

    const open = await store.listOpen();
    for (const a of lastingActions({ open, current, now })) {
      const d = a.details;
      let ok;
      if (d.kind === 'whatsapp_down') {
        const tenantName = await nameOf(d.tenantId);
        ok = await send([...platform, ...await recipients.tenantAdmins(d.tenantId)], messages.whatsappDown({ type: a.type, tenantName, displayNumber: d.displayNumber, connection: d.connection, appUrl }), `${a.key}:${a.type}:${now.toISOString().slice(0, 16)}`);
      } else {
        ok = await send(platform, messages.errorSpike({ type: a.type, count: d.count }), `${a.key}:${a.type}:${hourKey(now)}`);
      }
      if (!ok) continue;
      report.sent += 1;
      if (a.type === 'resolve') await store.close(a.key);
      else await store.saveOpen(a.key, { ...d, openedAt: (open[a.key] && open[a.key].openedAt) || now.toISOString(), lastSentAt: now.toISOString(), details: d });
    }

    // events: undeliverable WhatsApp messages, one e-mail per insurer
    const failed = await signals.failedMessages();
    const byTenant = new Map();
    for (const f of failed) { if (!byTenant.has(f.tenantId)) byTenant.set(f.tenantId, []); byTenant.get(f.tenantId).push(f); }
    for (const [tenantId, list] of byTenant) {
      const ok = await send(platform, messages.messagesFailed({ tenantName: await nameOf(tenantId), count: list.length, examples: list.map((f) => f.lastError).filter(Boolean) }), `failed:${tenantId}:${list.map((f) => f.id).sort()[0]}`);
      if (ok) { await signals.ackFailedMessages(list.map((f) => f.id)); report.sent += 1; }
    }
    report.open = Object.keys(await store.listOpen()).length;
    return report;
  };
}

module.exports = { makeRunChecks };

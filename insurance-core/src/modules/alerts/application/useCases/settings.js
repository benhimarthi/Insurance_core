'use strict';

const { AppError } = require('../../../../shared/errors');
const messages = require('../../domain/messages');

const EMAIL = /^[^\s@<>,;]{1,64}@[^\s@<>,;]{1,190}\.[a-z]{2,24}$/i;

/** The platform team: who receives the platform alerts, a test e-mail, the alerts open now. */
function makeAlertSettings({ guard, store, mailer, from, appUrl }) {
  async function view() {
    const [settings, open] = await Promise.all([store.getSettings(), store.listOpen()]);
    return {
      emails: settings.emails || [], from: from || null, mailerConfigured: !!mailer,
      open: Object.entries(open).map(([key, a]) => ({ key, kind: a.kind, tenantId: a.tenantId || null, openedAt: a.openedAt, lastSentAt: a.lastSentAt, connection: a.connection || null, count: a.count || null })),
      updatedAt: settings.updatedAt || null, updatedBy: settings.updatedByEmail || null,
    };
  }

  async function getAlertSettings({ caller }) { await guard({ caller }); return view(); }

  async function setAlertRecipients({ caller, emails, reason }) {
    const identity = await guard({ caller });
    if (!(typeof reason === 'string' && reason.trim().length >= 5)) throw new AppError('invalid-argument', 'REASON_REQUIRED');
    const list = (Array.isArray(emails) ? emails : []).map((e) => String(e).trim()).filter(Boolean);
    const bad = list.filter((e) => !EMAIL.test(e));
    if (bad.length || list.length > 20) throw new AppError('invalid-argument', 'ALERTS_INVALID', { errors: bad.map((e) => ({ path: 'emails', message: `Not an e-mail address: ${e}` })).concat(list.length > 20 ? [{ path: 'emails', message: 'At most 20 addresses.' }] : []) });
    await store.saveSettings({ emails: [...new Set(list.map((e) => e.toLowerCase()))] }, { uid: identity.uid, email: identity.email, reason: reason.trim() });
    return view();
  }

  async function sendAlertTest({ caller, to }) {
    await guard({ caller });
    if (!mailer) throw new AppError('failed-precondition', 'ALERTS_NO_MAILER');
    const list = to ? [String(to).trim()] : (await store.getSettings()).emails || [];
    if (!list.length || list.some((e) => !EMAIL.test(e))) throw new AppError('invalid-argument', 'ALERTS_INVALID', { errors: [{ path: 'to', message: 'Give an e-mail address, or save the recipients first.' }] });
    try { await mailer.send({ to: list, ...messages.testMail({ appUrl }) }); } catch (err) {
      throw new AppError('failed-precondition', 'ALERTS_SEND_FAILED', { providerError: String(err.providerError || err.message).slice(0, 200) });
    }
    return { ok: true, to: list };
  }

  return { getAlertSettings, setAlertRecipients, sendAlertTest };
}

module.exports = { makeAlertSettings, EMAIL };

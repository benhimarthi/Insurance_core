'use strict';

const { AppError } = require('../../../../shared/errors');
const { validateSettings, validateCredentials, settingsView, E164 } = require('../../domain/settings');

const PERMISSION = 'tenants:manage'; // the platform team connects insurers' numbers
const TEST = 'channel:manage';        // a test message: the insurer's admin too

/** Reading and changing an insurer's WhatsApp settings; every change needs a reason (audit). */
function makeSettings({ authorizer, tenants, settingsStore, providers, webhookBaseUrl, view = null, logger }) {
  const show = (tenantId) => (view ? view(tenantId) : settingsStore.get(tenantId).then((stored) => settingsView({ tenantId, stored, webhookBaseUrl })));
  async function guard({ caller, tenantId, reason, permission = PERMISSION }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission, reason });
    if (!(await tenants.load(tenantId))) throw new AppError('not-found', 'TENANT_NOT_FOUND');
    return ctx;
  }
  const actorOf = (caller) => ({ uid: caller.uid, email: (caller.token && caller.token.email) || null });

  async function getWhatsAppSettings({ caller, tenantId, reason }) {
    await guard({ caller, tenantId, reason });
    return show(tenantId);
  }

  async function configureWhatsApp({ caller, tenantId, reason, settings, credentials }) {
    const ctx = await guard({ caller, tenantId, reason });
    if (!(typeof reason === 'string' && reason.trim().length >= 5)) throw new AppError('invalid-argument', 'REASON_REQUIRED');
    const s = validateSettings(settings);
    const current = await settingsStore.get(tenantId);
    const sameProvider = current && current.provider === s.value.provider;
    const c = validateCredentials(s.value.provider, credentials, { required: !sameProvider });
    const errors = [...s.errors, ...c.errors];
    if (errors.length) throw new AppError('invalid-argument', 'WHATSAPP_INVALID', { errors });
    const keep = sameProvider && current.sessionId ? { sessionId: current.sessionId, connection: current.connection || null } : {}; // a number linked by QR stays linked
    await settingsStore.save(tenantId, { settings: { ...s.value, ...keep }, credentials: c.value, replaceCredentials: !sameProvider, actor: actorOf(caller), role: ctx.role, reason: reason.trim() });
    return show(tenantId);
  }

  async function setWhatsAppEnabled({ caller, tenantId, reason, enabled }) {
    const ctx = await guard({ caller, tenantId, reason });
    if (!(typeof reason === 'string' && reason.trim().length >= 5)) throw new AppError('invalid-argument', 'REASON_REQUIRED');
    const current = await settingsStore.get(tenantId);
    if (!current) throw new AppError('failed-precondition', 'WHATSAPP_NOT_CONFIGURED');
    const { credentials: _keys, hints: _h, updatedAt: _u, updatedBy: _b, updatedByEmail: _e, connectionAt: _c, ...settings } = current;
    await settingsStore.save(tenantId, { settings: { ...settings, enabled: enabled === true }, credentials: {}, replaceCredentials: false, actor: actorOf(caller), role: ctx.role, reason: reason.trim() });
    return show(tenantId);
  }

  /** Sends one message to a number of the staff's choice, to check the connection end to end. */
  async function sendWhatsAppTest({ caller, tenantId, reason, to }) {
    await guard({ caller, tenantId, reason, permission: TEST });
    if (!E164.test(String(to || ''))) throw new AppError('invalid-argument', 'WHATSAPP_BAD_NUMBER');
    const stored = await settingsStore.get(tenantId);
    if (!stored) throw new AppError('failed-precondition', 'WHATSAPP_NOT_CONFIGURED');
    const { tenant } = await tenants.load(tenantId);
    try {
      await providers.create(stored).sendText(String(to), `Test WhatsApp · ${tenant.name || tenantId} : la connexion fonctionne.`);
    } catch (err) {
      logger.error(`whatsapp test for ${tenantId} failed: ${err.message}`);
      throw new AppError('failed-precondition', 'WHATSAPP_SEND_FAILED', { providerError: String(err.message).slice(0, 200), windowClosed: !!err.windowClosed });
    }
    return { ok: true };
  }

  return { getWhatsAppSettings, configureWhatsApp, setWhatsAppEnabled, sendWhatsAppTest };
}

module.exports = { makeSettings };

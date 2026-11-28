'use strict';

const { AppError } = require('../../../../shared/errors');
const { E164, settingsView, LINKABLE } = require('../../domain/settings');

const SESSION_OPTIONS = Object.freeze({
  account_protection: true,      // WaSender's anti-ban pacing (one message every 5 s)
  log_messages: false,           // customers' messages are not kept at WaSender
  read_incoming_messages: false,
  ignore_groups: true, ignore_channels: true, ignore_broadcasts: true,
  webhook_enabled: true,
  webhook_events: ['messages.received', 'session.status'],
});

/**
 * Linking an insurer's number from the staff app (WaSender): the platform's account token creates the
 * session with our webhook, the QR code is shown in the panel, and once WhatsApp is linked the
 * session's own keys are stored (encrypted) and the channel turns on. Platform team, with a reason.
 */
function makeLinking({ authorizer, tenants, settingsStore, providers, webhookBaseUrl, logger }) {
  const PERMISSION = 'tenants:manage';
  async function guard({ caller, tenantId, reason, write }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: PERMISSION, reason });
    if (write && !(typeof reason === 'string' && reason.trim().length >= 5)) throw new AppError('invalid-argument', 'REASON_REQUIRED');
    const loaded = await tenants.load(tenantId);
    if (!loaded) throw new AppError('not-found', 'TENANT_NOT_FOUND');
    return { ctx, tenant: loaded.tenant };
  }
  const actorOf = (caller) => ({ uid: caller.uid, email: (caller.token && caller.token.email) || null });
  const providerFailure = (err) => new AppError('failed-precondition', 'WHATSAPP_PROVIDER_ERROR', { providerError: String(err.providerError || err.message).slice(0, 200) });

  async function accounts() {
    const out = {};
    for (const p of LINKABLE) out[p] = await settingsStore.getAccount(p);
    return out;
  }
  async function view(tenantId) {
    return settingsView({ tenantId, stored: await settingsStore.get(tenantId), webhookBaseUrl, accounts: await accounts() });
  }
  async function accountApi(provider) {
    const a = await settingsStore.getAccount(provider);
    if (!a || !a.token) throw new AppError('failed-precondition', 'WHATSAPP_ACCOUNT_MISSING');
    return providers.account(provider, a.token);
  }
  const hookUrl = (tenantId) => `${String(webhookBaseUrl || '').replace(/\/+$/, '')}/${encodeURIComponent(tenantId)}`;

  /** The platform's WaSender account token (Settings > Personal Access Token at WaSender). */
  async function saveAccountToken({ caller, tenantId, reason, provider = 'wasender', token }) {
    await guard({ caller, tenantId, reason, write: true });
    if (!LINKABLE.includes(provider)) throw new AppError('invalid-argument', 'WHATSAPP_INVALID', { errors: [{ path: 'provider', message: 'This provider cannot link numbers from here.' }] });
    if (!/^\S{16,512}$/.test(String(token || ''))) throw new AppError('invalid-argument', 'WHATSAPP_INVALID', { errors: [{ path: 'accountToken', message: '16 to 512 characters, no spaces.' }] });
    await settingsStore.saveAccount(provider, { token: String(token), actor: actorOf(caller), reason: reason.trim(), tenantId });
    return view(tenantId);
  }

  async function saveLinked(tenantId, { stored, session, displayNumber, enabled, ctx, caller, reason }) {
    await settingsStore.save(tenantId, {
      settings: { provider: 'wasender', enabled, displayNumber, sessionId: session.id, connection: session.status || (stored && stored.connection) || null },
      credentials: session.apiKey && session.webhookSecret ? { apiKey: session.apiKey, webhookSecret: session.webhookSecret } : {},
      replaceCredentials: !(stored && stored.provider === 'wasender'),
      actor: actorOf(caller), role: ctx.role, reason,
    });
  }

  /** Creates (or reuses) the insurer's session and starts linking: returns the QR code to scan. */
  async function startLink({ caller, tenantId, reason, displayNumber }) {
    const { ctx, tenant } = await guard({ caller, tenantId, reason, write: true });
    if (!E164.test(String(displayNumber || ''))) throw new AppError('invalid-argument', 'WHATSAPP_BAD_NUMBER');
    if (!webhookBaseUrl) throw new AppError('failed-precondition', 'WHATSAPP_NO_WEBHOOK_URL');
    const account = await accountApi('wasender');
    const stored = await settingsStore.get(tenantId);
    const options = { ...SESSION_OPTIONS, name: `${tenant.name || tenantId} (${tenantId})`.slice(0, 100), phone_number: String(displayNumber), webhook_url: hookUrl(tenantId) };
    try {
      let session;
      if (stored && stored.provider === 'wasender' && stored.sessionId) session = await account.updateSession(stored.sessionId, options);
      else session = await account.createSession(options);
      await saveLinked(tenantId, { stored, session, displayNumber: String(displayNumber), enabled: session.status === 'connected', ctx, caller, reason: reason.trim() });
      const c = await account.connect(session.id);
      if (c.status === 'connected') return finishIfConnected({ tenantId, account, caller, ctx, reason: reason.trim() });
      await settingsStore.saveConnection(tenantId, c.status || 'need_scan');
      return { status: c.status || 'need_scan', qrCode: c.qrCode || await account.getQrCode(session.id), view: await view(tenantId) };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(`whatsapp link ${tenantId} failed: ${err.message}`);
      throw providerFailure(err);
    }
  }

  async function finishIfConnected({ tenantId, account, caller, ctx, reason }) {
    const stored = await settingsStore.get(tenantId);
    const session = await account.getSession(stored.sessionId);
    if (session.status !== 'connected') return null;
    await saveLinked(tenantId, { stored, session, displayNumber: stored.displayNumber, enabled: true, ctx, caller, reason });
    await settingsStore.saveConnection(tenantId, 'connected');
    return { status: 'connected', qrCode: null, view: await view(tenantId) };
  }

  /** Polled by the panel while the QR code is shown: the state, a fresh QR code, or "connected". */
  async function linkStatus({ caller, tenantId, reason }) {
    const { ctx } = await guard({ caller, tenantId, reason, write: false });
    const stored = await settingsStore.get(tenantId);
    if (!stored || !stored.sessionId) throw new AppError('failed-precondition', 'WHATSAPP_NOT_LINKED');
    const account = await accountApi('wasender');
    try {
      const done = await finishIfConnected({ tenantId, account, caller, ctx, reason: (reason && reason.trim()) || 'numéro WhatsApp connecté par QR code' });
      if (done) return done;
      const session = await account.getSession(stored.sessionId);
      if (session.status !== stored.connection) await settingsStore.saveConnection(tenantId, session.status);
      const qrCode = session.status === 'need_scan' ? await account.getQrCode(stored.sessionId).catch(() => null) : null;
      return { status: session.status, qrCode, view: await view(tenantId) };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw providerFailure(err);
    }
  }

  /** Logs the number out of WaSender; the channel turns off (link again with a new QR code). */
  async function unlink({ caller, tenantId, reason }) {
    const { ctx } = await guard({ caller, tenantId, reason, write: true });
    const stored = await settingsStore.get(tenantId);
    if (!stored || !stored.sessionId) throw new AppError('failed-precondition', 'WHATSAPP_NOT_LINKED');
    const account = await accountApi('wasender');
    try { await account.disconnect(stored.sessionId); } catch (err) { throw providerFailure(err); }
    const { credentials: _k, hints: _h, updatedAt: _u, updatedBy: _b, updatedByEmail: _e, connectionAt: _c, ...settings } = stored;
    await settingsStore.save(tenantId, { settings: { ...settings, enabled: false, connection: 'disconnected' }, credentials: {}, replaceCredentials: false, actor: actorOf(caller), role: ctx.role, reason: reason.trim() });
    return view(tenantId);
  }

  return { saveAccountToken, startLink, linkStatus, unlink, view };
}

module.exports = { makeLinking };

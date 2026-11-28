'use strict';

/**
 * An insurer's WhatsApp settings: which provider carries its number, and the provider keys.
 * Keys are write-only: they are validated here, stored encrypted (infrastructure), and only a hint
 * (last 4 characters) is ever shown again.
 */

const PROVIDERS = Object.freeze({
  wasender: { label: 'WaSender', credentials: ['apiKey', 'webhookSecret'] },
  cloud_api: { label: 'WhatsApp Cloud API (Meta)', credentials: ['accessToken', 'appSecret', 'verifyToken'] },
});

const E164 = /^\+[1-9]\d{7,14}$/;
const PHONE_NUMBER_ID = /^\d{5,30}$/;
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;
const TEMPLATE_LANGUAGE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const CREDENTIAL = /^\S{8,1024}$/;

const isProvider = (p) => typeof p === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, p);

/**
 * input: { provider, enabled?, displayNumber?, phoneNumberId?, template?: { name, language } }
 * Returns { ok, errors: [{ path, message }], value }.
 */
function validateSettings(input) {
  const errors = [];
  const err = (path, message) => errors.push({ path, message });
  const i = input && typeof input === 'object' ? input : {};
  if (!isProvider(i.provider)) err('provider', `Choose one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  if (i.enabled !== undefined && typeof i.enabled !== 'boolean') err('enabled', 'Must be true or false.');
  if (i.displayNumber !== undefined && i.displayNumber !== null && i.displayNumber !== '' && !E164.test(String(i.displayNumber))) {
    err('displayNumber', 'International format, e.g. +212600000000.');
  }
  const value = {
    provider: i.provider,
    enabled: i.enabled === true,
    displayNumber: i.displayNumber ? String(i.displayNumber) : null,
  };
  if (i.provider === 'cloud_api') {
    if (!PHONE_NUMBER_ID.test(String(i.phoneNumberId || ''))) err('phoneNumberId', 'The phone number ID from the Meta app (digits).');
    value.phoneNumberId = String(i.phoneNumberId || '');
    const t = i.template;
    if (t && (t.name || t.language)) {
      if (!TEMPLATE_NAME.test(String(t.name || ''))) err('template.name', 'Lowercase letters, digits and underscores, as approved in Meta.');
      if (!TEMPLATE_LANGUAGE.test(String(t.language || ''))) err('template.language', 'A language code such as fr or en_US.');
      value.template = { name: String(t.name || ''), language: String(t.language || '') };
    } else {
      value.template = null;
    }
  }
  return { ok: errors.length === 0, errors, value };
}

/**
 * credentials: the provider's keys. `required` when there are none stored yet for this provider;
 * otherwise missing keys keep their stored value. Returns { ok, errors, value } (value: only given keys).
 */
function validateCredentials(provider, credentials, { required }) {
  const errors = [];
  const value = {};
  if (!isProvider(provider)) return { ok: false, errors: [{ path: 'provider', message: 'Unknown provider.' }], value };
  const c = credentials && typeof credentials === 'object' ? credentials : {};
  for (const name of PROVIDERS[provider].credentials) {
    const v = c[name];
    if (v === undefined || v === null || v === '') {
      if (required) errors.push({ path: `credentials.${name}`, message: 'Required.' });
      continue;
    }
    if (!CREDENTIAL.test(String(v))) { errors.push({ path: `credentials.${name}`, message: '8 to 1024 characters, no spaces.' }); continue; }
    value[name] = String(v);
  }
  for (const name of Object.keys(c)) {
    if (!PROVIDERS[provider].credentials.includes(name)) errors.push({ path: `credentials.${name}`, message: 'Not a key of this provider.' });
  }
  return { ok: errors.length === 0, errors, value };
}

/** What may be shown about a key: its last 4 characters. */
const hintOf = (secret) => (typeof secret === 'string' && secret.length >= 8 ? `…${secret.slice(-4)}` : null);
const hintsOf = (credentials) => Object.fromEntries(Object.entries(credentials || {}).map(([k, v]) => [k, hintOf(v)]));

/** The settings as staff see them: never a key, only hints, plus the URL to give the provider. */
function settingsView({ tenantId, stored, webhookBaseUrl, accounts = {} }) {
  const linking = Object.fromEntries(Object.entries(accounts).map(([p, a]) => [p, { accountConfigured: !!(a && a.token), accountHint: (a && a.hint) || null }]));
  if (!stored) return { tenantId, configured: false, providers: providerList(), webhookUrl: webhookUrl(webhookBaseUrl, tenantId), linking };
  return {
    tenantId,
    configured: true,
    provider: stored.provider,
    enabled: !!stored.enabled,
    displayNumber: stored.displayNumber || null,
    phoneNumberId: stored.phoneNumberId || null,
    template: stored.template || null,
    credentialHints: stored.hints || {},
    linked: !!stored.sessionId,              // created from the staff app (QR code)
    connection: stored.connection || null,   // the provider's live state: connected, need_scan, logged_out...
    connectionAt: stored.connectionAt || null,
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedByEmail || stored.updatedBy || null,
    webhookUrl: webhookUrl(webhookBaseUrl, tenantId),
    providers: providerList(),
    linking,
  };
}

const providerList = () => Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, credentials: p.credentials }));
const LINKABLE = Object.freeze(['wasender']); // providers whose numbers can be linked from the staff app (QR code)
const webhookUrl = (base, tenantId) => (base ? `${String(base).replace(/\/+$/, '')}/${encodeURIComponent(tenantId)}` : null);

module.exports = { LINKABLE, PROVIDERS, E164, isProvider, validateSettings, validateCredentials, hintOf, hintsOf, settingsView };

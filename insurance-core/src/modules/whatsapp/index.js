'use strict';

/**
 * WhatsApp module: the WhatsApp channel of every insurer.
 *   - settings per insurer: provider (WaSender or Meta Cloud API), number, keys (write-only, encrypted)
 *   - linking a WaSender number from the staff app: the session is created for us, the QR code is shown
 *   - the provider webhook: authenticity, messages to the conversation module, replies out
 *   - delivery of the outbox: in order per case, retries, Meta's 24 h window (held messages + template)
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (settings validation, delivery rules), application/ (ports, receive, deliver,
 * settings), infrastructure/ (WaSender, Cloud API, memory provider, encrypted Firestore settings),
 * interface/ (the webhook and the `whatsapp` callable).
 */

const { makeReceive } = require('./application/useCases/receive');
const { makeDeliver } = require('./application/useCases/deliver');
const { makeSettings } = require('./application/useCases/settings');
const { makeLinking } = require('./application/useCases/linking');
const { createWhatsAppController, createWebhookController } = require('./interface/whatsappController');
const { createProviders } = require('./infrastructure/providers');
const { createCipher } = require('./infrastructure/cipher');
const { createFirestoreSettingsStore, createMemorySettingsStore } = require('./infrastructure/firestoreSettingsStore');
const { createMemoryProvider, createMemoryWaSenderAccount } = require('./infrastructure/memoryProvider');
const { createWaSenderAccount } = require('./infrastructure/wasenderAccount');
const { createWaSenderAdapter } = require('./infrastructure/wasender');
const { createCloudApiAdapter } = require('./infrastructure/cloudApi');
const { PROVIDERS, validateSettings, validateCredentials } = require('./domain/settings');
const { MAX_ATTEMPTS, SERVICE_WINDOW_MS } = require('./domain/delivery');

/**
 * @param settingsStore  createFirestoreSettingsStore({ db, cipher }) in production
 * @param providers      createProviders({ graphVersion })
 * @param outbox         { listDue, mark, takeWaiting, hasHeld, getCustomer } (src/server/repository.js)
 * @param conversation   { receive } = the conversation module's handleInbound; optional for the
 *                       retry job and the settings callable
 * @param authorize      the auth module's authorize ({ caller, ...rest }); optional for webhook/retry
 */
function createWhatsAppModule({
  settingsStore, providers, outbox, files, tenants, conversation = null, authorize = null,
  webhookBaseUrl = null, now = () => new Date(), logger = console,
}) {
  for (const [name, port] of Object.entries({ settingsStore, providers, outbox, tenants })) {
    if (!port) throw new Error(`createWhatsAppModule needs ${name}.`);
  }
  const clock = { now };
  const deliver = makeDeliver({ settingsStore, providers, outbox, files, clock, logger });
  const api = { deliver, retryDue: async (limit = 50) => deliver(await outbox.listDue(limit)) };
  /** Every insurer's connection state, for the alerts module (no keys). */
  api.listConnections = async () => (await settingsStore.listAll()).map((s) => ({
    tenantId: s.tenantId, provider: s.provider, enabled: !!s.enabled, linked: !!s.sessionId,
    connection: s.connection || null, connectionAt: s.connectionAt || null, displayNumber: s.displayNumber || null,
  }));

  if (conversation) {
    const { receive, verifySubscription } = makeReceive({ tenants, settingsStore, providers, conversation, outbox, deliver, logger });
    api.handleWebhook = createWebhookController({ receive, verifySubscription });
  }
  if (authorize) {
    const linking = makeLinking({ authorizer: { authorize }, tenants, settingsStore, providers, webhookBaseUrl, logger });
    const settings = makeSettings({ authorizer: { authorize }, tenants, settingsStore, providers, webhookBaseUrl, view: linking.view, logger });
    const { view: _v, ...linkActions } = linking;
    Object.assign(api, settings, linkActions);
    api.handle = createWhatsAppController({ ...settings, ...linkActions });
  }
  return api;
}

module.exports = {
  createWhatsAppModule, createProviders, createCipher, createFirestoreSettingsStore, createMemorySettingsStore,
  createMemoryProvider, createMemoryWaSenderAccount, createWaSenderAdapter, createWaSenderAccount, createCloudApiAdapter,
  PROVIDERS, validateSettings, validateCredentials, MAX_ATTEMPTS, SERVICE_WINDOW_MS,
};

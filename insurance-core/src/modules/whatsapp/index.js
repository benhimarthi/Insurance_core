'use strict';

/**
 * WhatsApp module: the WhatsApp channel of every insurer.
 *   - settings per insurer: provider (WaSender or Meta Cloud API), number, keys (write-only, encrypted)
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
const { createWhatsAppController, createWebhookController } = require('./interface/whatsappController');
const { createProviders } = require('./infrastructure/providers');
const { createCipher } = require('./infrastructure/cipher');
const { createFirestoreSettingsStore, createMemorySettingsStore } = require('./infrastructure/firestoreSettingsStore');
const { createMemoryProvider } = require('./infrastructure/memoryProvider');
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

  if (conversation) {
    const { receive, verifySubscription } = makeReceive({ tenants, settingsStore, providers, conversation, outbox, deliver, logger });
    api.handleWebhook = createWebhookController({ receive, verifySubscription });
  }
  if (authorize) {
    const settings = makeSettings({ authorizer: { authorize }, tenants, settingsStore, providers, webhookBaseUrl, logger });
    Object.assign(api, settings);
    api.handle = createWhatsAppController(settings);
  }
  return api;
}

module.exports = {
  createWhatsAppModule, createProviders, createCipher, createFirestoreSettingsStore, createMemorySettingsStore,
  createMemoryProvider, createWaSenderAdapter, createCloudApiAdapter,
  PROVIDERS, validateSettings, validateCredentials, MAX_ATTEMPTS, SERVICE_WINDOW_MS,
};

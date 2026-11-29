'use strict';

const { createConversationModule, announceDecision, policyResentMessage, PAY } = require('../modules/conversation');
const { createUnderwritingModule, evaluateCase } = require('../modules/underwriting');
const { createPolicyModule, isApprovedForIssuance } = require('../modules/policy');
const { createPaymentModule } = require('../modules/payment');
const { createDocumentsModule } = require('../modules/documents');
const { createWhatsAppModule, createProviders } = require('../modules/whatsapp');
const { createVerificationModule } = require('../modules/verification');
const { createAlertsModule, createMemoryAlertStore, createMemoryErrorCounter } = require('../modules/alerts');
const { createProfileModule, createMemoryProfileStore } = require('../modules/profile');

/**
 * Every module wired together, in memory or over the given stores: what the tests (and local demos)
 * run. Production wires the same modules in index.js, one Cloud Function per module.
 * Every handler returns { status, body | html, headers? } or throws AppError.
 *
 * Reliability rules:
 *   - every inbound message and payment event is deduplicated (providers redeliver)
 *   - state is committed before anything is sent; replies go through a retried outbox
 *   - external calls never run inside a Firestore transaction (see repository.js)
 *   - a policy is only issued by the payment path, and only for approved cases (payment and policy modules)
 *
 * The modules do the work; this file wires them for the deployment that runs everything (WhatsApp
 * included) and for the tests. paymentAdapter: the provider used for every insurer here.
 * documentReader reads every document; demoDocumentReader (optional) takes the demo scenarios.
 */

function buildApp({
  repo, loadTenant, whatsappSettings, whatsappProvider = null, waSenderAccount = null, extractor, assistant = null, documentReader, demoDocumentReader = null,
  paymentAdapter, policyAdmin, storage, paymentSecret, pepper, authService, demoPay = null, verifier = null,
  alertStore = createMemoryAlertStore(), mailer = null, errorCounter = createMemoryErrorCounter(),
  profileStore = createMemoryProfileStore(), nameSync = null,
  now = () => new Date(), logger = console,
}) {
  // WhatsApp: settings per insurer; whatsappProvider (tests) stands in for every real provider.
  const providers = createProviders({
    ...(whatsappProvider ? { factories: { wasender: () => whatsappProvider, cloud_api: () => whatsappProvider } } : {}),
    ...(waSenderAccount ? { accounts: { wasender: () => waSenderAccount } } : {}),
  });
  let conversation = null; // set below: the WhatsApp module hands messages to it
  const whatsapp = createWhatsAppModule({
    settingsStore: whatsappSettings, providers, outbox: repo.whatsappOutbox(), files: storage,
    tenants: { load: loadTenant }, conversation: { receive: (args) => conversation.handleInbound(args) },
    authorize: ({ caller, ...rest }) => authService.authorize({ auth: caller, ...rest }),
    webhookBaseUrl: 'https://example.test/api/whatsapp', now, logger,
  });
  async function deliver(outbox) {
    try {
      await whatsapp.deliver(outbox);
    } catch (err) {
      logger.error(`inline outbox delivery failed: ${err.message}`); // the retry job will pick them up
    }
  }

  // Policy and payment modules: links, provider notifications, issuance.
  const policy = createPolicyModule({ registry: policyAdmin, files: storage, verifier });
  const payment = createPaymentModule({
    store: repo,
    tenants: { load: loadTenant },
    gateways: { forTenant: async () => paymentAdapter || null },
    demoGateway: demoPay,
    webhookSecret: paymentSecret,
    policies: { issue: policy.issue, isApprovedForIssuance },
    messages: PAY,
    delivery: { send: deliver },
    now,
    logger,
  });

  // Conversation module: receiving messages from any channel, and the web chat.
  conversation = createConversationModule({
    extractor,
    assistant,
    underwriting: { evaluate: evaluateCase },
    documents: createDocumentsModule({ reader: documentReader, demoReader: demoDocumentReader, logger }),
    payments: payment,
    store: repo,
    uploads: storage,
    tenants: { load: loadTenant },
    pepper,
    now,
    logger,
  });

  // ---------- WhatsApp ----------

  const handleWhatsAppWebhook = ({ tenantId, headers, body, rawBody = null, method = 'POST', query = {} }) => whatsapp.handleWebhook({ method, tenantId, headers, rawBody, body, query });

  // ---------- Web chat: the conversation module ----------

  const handleWebChat = conversation.handleWebChat;

  // ---------- Payment: the payment module (provider notifications, demo checkout) ----------

  const handlePaymentWebhook = payment.handlePaymentWebhook;
  const handleDemoPay = payment.handleDemoPay;

  // ---------- Underwriter decision (called by the dashboard) ----------

  // ---------- Underwriting: the underwriting module (decisions, the review queue) ----------

  const underwriting = createUnderwritingModule({
    authorize: ({ caller, ...rest }) => authService.authorize({ auth: caller, ...rest }),
    store: repo,
    tenants: { load: loadTenant },
    notifier: { announce: announceDecision, policyResent: policyResentMessage },
    delivery: { send: deliver },
    files: storage,
    now,
    logger,
  });

  /** data: { caseId, decision: 'approve' | 'adjust' | 'reject', adjustedPremium?, note? } */
  const handleUnderwriterDecision = ({ tenantId, auth, data }) => {
    const d = data || {};
    return underwriting.decide({ auth, tenantId, caseId: d.caseId, decision: d.decision, adjustedPremium: d.adjustedPremium, note: d.note });
  };

  // ---------- Public policy verification (the QR code on the PDF) ----------

  /**
   * Public, unauthenticated, read-only. Shows only what publicView() allows. A wrong code,
   * an unknown policy and a malformed link all give the same "not found" answer, and the code
   * is checked before any database read, so the endpoint cannot be used to probe policies.
   */
  const verification = createVerificationModule({ verifier, tenants: { load: loadTenant }, policies: policy, now });
  const handleVerify = verification.handleVerify;

  // ---------- Scheduled retry ----------

  const retryOutbox = () => whatsapp.retryDue(50);

  // ---------- Profiles ----------

  const profile = createProfileModule({
    store: profileStore, nameSync, now, logger,
    identity: {
      authenticate: ({ auth }) => authService.authenticate({ auth }),
      authorize: ({ caller, ...rest }) => authService.authorize({ auth: caller, ...rest }),
      memberUids: (t) => authService.memberUids(t),
    },
  });

  // ---------- Alerts ----------

  const alerts = createAlertsModule({
    store: alertStore, errors: errorCounter, mailer, tenants: { load: loadTenant },
    signals: {
      whatsappConnections: () => whatsapp.listConnections(),
      failedMessages: () => repo.listAlertPendingOutbox(),
      ackFailedMessages: (ids) => repo.ackOutboxAlerts(ids),
    },
    recipients: { tenantAdmins: (t) => authService.tenantAdminEmails(t) },
    guard: ({ caller }) => authService.authorizePlatform({ auth: caller }),
    from: 'Insurance Core <alertes@example.test>', appUrl: 'https://example.test', now, logger,
  });

  return { handleWhatsAppWebhook, handleWebChat, handlePaymentWebhook, handleUnderwriterDecision, handleUnderwriting: underwriting.handle, handleMembers: (args) => authService.handle(args), handleDemoPay, handleVerify, retryOutbox, handleWhatsApp: whatsapp.handle, handleAlerts: alerts.handle, runAlertChecks: alerts.runChecks, handleProfile: profile.handle };
}

module.exports = { buildApp };

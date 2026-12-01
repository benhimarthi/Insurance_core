'use strict';

/**
 * Firebase Cloud Functions (2nd gen) entry point and composition root: it builds each module with its
 * Firebase adapters and adapts HTTP and callables to them. One function (or a few) per module.
 *
 * Deploy:  firebase deploy --only functions,firestore
 * Params:  FIRESTORE_DATABASE_ID, GEMINI_MODEL, DEMO_PAYMENTS, DEMO_PAY_BASE_URL, VERIFY_BASE_URL, REQUIRE_MFA, WHATSAPP_GRAPH_VERSION, ...
 * Modules: ENABLED_MODULES selects which functions are defined, see below
 * Secrets: GEMINI_API_KEY, PHONE_PEPPER, PAYMENT_WEBHOOK_SECRET, VERIFY_SECRET, WHATSAPP_SECRETS_KEY
 *          (firebase functions:secrets:set NAME)
 *
 * URLs after deploy (each demo tenant gets its own path):
 *   WhatsApp webhook   {whatsappWebhook URL}/{tenantId}          the URL given to WaSender / Meta (per insurer)
 *   Web chat           {webchat URL}/{tenantId}          POST JSON, see handleWebChat
 *   Payment webhook    {paymentWebhook URL}/{tenantId}
 *   Demo checkout      {demoPay URL}/{tenantId}/{paymentId}   (demo tenants only)
 *   Verification (QR)  {verify URL}/{tenantId}/{policyNumber}/{code}   public, read-only
 */

const { setGlobalOptions } = require('firebase-functions/v2');
const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret, defineString } = require('firebase-functions/params');
const { initializeApp, getApps, getApp: getAdminApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { getAppCheck } = require('firebase-admin/app-check');

const { resolveEnabledModules } = require('./src/server/enabledModules');
const { createAuthModule } = require('./src/modules/auth');
const { createTenantsModule, createTenantLoader, validateRuleConfig, SUPPORTED_LINES } = require('./src/modules/tenants');
const { createConversationModule, createConversationCleanup, createFirestoreRateLimiter, createLlmExtractor, createLlmAssistant } = require('./src/modules/conversation');
const { createDocumentsModule, createVisionDocumentReader, createDemoDocumentReader } = require('./src/modules/documents');
const { createUnderwritingModule, evaluateCase } = require('./src/modules/underwriting');
const { createPaymentModule, createDemoGateway, demoCheckoutForDemoInsurers } = require('./src/modules/payment');
const { createPolicyModule, createFirestorePolicyRegistry, isApprovedForIssuance } = require('./src/modules/policy');
const { createVerificationModule, createVerifier } = require('./src/modules/verification');
const { createWhatsAppModule, createProviders, createCipher, createFirestoreSettingsStore } = require('./src/modules/whatsapp');
const { createAlertsModule, createResendMailer, createFirestoreAlertStore, createFirestoreErrorCounter, withErrorCounting } = require('./src/modules/alerts');
const { createProfileModule, createFirestoreProfileStore, createFirebaseNameSync } = require('./src/modules/profile');
const { createProductImportModule, createFirestoreDraftStore, createPdfExtractor } = require('./src/modules/productImport');
const { createDiscussionModule, createFirestoreDiscussionStore } = require('./src/modules/discussion');
const { announceDecision, policyResentMessage, PAY } = require('./src/modules/conversation');
const { createRepository } = require('./src/server/repository');
const { createGemini } = require('./src/adapters/gemini');
const { createFirebaseStorage } = require('./src/adapters/storage');
const { AppError } = require('./src/server/util');

// europe-west1: closest region to Morocco with Gen2 support. maxInstances is a ceiling per function, and the
// project's regional CPU quota counts the sum of the ceilings (maxInstances x CPU) across functions: keep it
// low by default (staff callables, payments), raise it only for the customer-facing endpoints (web chat,
// WhatsApp webhook) and keep the scheduled jobs at 1. Raise the quota in Google Cloud before raising these.
// A deploy also needs headroom: each updated function briefly runs its new version next to the old one, so
// with 17 functions the ceilings must stay well under the quota (about 35 CPUs here). Each instance serves up
// to 80 requests at once, so 2 instances per staff function and 5 per chat entry point leave plenty of room.
setGlobalOptions({ region: 'europe-west1', maxInstances: 2 });
const CUSTOMER_FACING = 5; // web chat and WhatsApp webhook
const SCHEDULED = 1;        // one run at a time

const FIRESTORE_DATABASE_ID = defineString('FIRESTORE_DATABASE_ID', { default: '(default)' });
const REQUIRE_MFA = defineString('REQUIRE_MFA', { default: 'true' }); // needs Identity Platform; keep true in production

/**
 * Which modules this deployment defines functions for, from ENABLED_MODULES (comma separated, in
 * .env.<project>): `auth`, `tenants`, `conversation` (web chat), `underwriting` (review queue, decisions),
 * `payment` (provider webhook, demo checkout; issues policies through the policy module),
 * `verification` (the public page behind each policy's QR code), `whatsapp` (the WhatsApp channel of
 * every insurer: webhook, delivery job, settings callable), `alerts` (e-mails when a number is down,
 * messages are undeliverable or errors spike), `profile` (each staff member's own profile), `productImport`
 * (an insurer's PDF read into a draft of its rules, approved by someone else), `discussion` (each case's
 * internal thread: mentions by e-mail, files), or `all` (the default).
 * See src/server/enabledModules.js for why it also reads the .env file itself.
 * The Firebase CLI checks every secret index.js declares, even with `--only functions:<name>`, so a
 * module whose secrets do not exist yet must not be defined at all.
 */
const ENABLED_MODULES = resolveEnabledModules({ dir: __dirname });
const moduleEnabled = (name) => ENABLED_MODULES.includes('all') || ENABLED_MODULES.includes(name);

// Secrets are declared only when a module that uses them is enabled: the CLI resolves every
// declared secret before a deploy, and refuses it if one does not exist in Secret Manager.
const SECRETS_OF = {
  conversation: ['GEMINI_API_KEY', 'PHONE_PEPPER'],
  payment: ['PAYMENT_WEBHOOK_SECRET'],
  verification: ['VERIFY_SECRET'],
  // the webhook runs the conversation (Gemini, phone pepper); the key decrypts each insurer's provider keys
  whatsapp: ['WHATSAPP_SECRETS_KEY', 'GEMINI_API_KEY', 'PHONE_PEPPER'],
  alerts: ['RESEND_API_KEY'], // Resend (resend.com): the e-mails
  productImport: ['GEMINI_API_KEY'], // reads the insurer's PDF
  discussion: ['RESEND_API_KEY'], // mention e-mails (the alerts' sender)
};
const SECRET = {};
for (const [mod, names] of Object.entries(SECRETS_OF)) {
  if (!moduleEnabled(mod)) continue;
  for (const name of names) if (!SECRET[name]) SECRET[name] = defineSecret(name);
}
const secretsOf = (mod) => SECRETS_OF[mod].map((name) => SECRET[name]);
/** Functions that send WhatsApp messages right away (decisions, payment confirmations) decrypt the insurer's keys. */
const whatsappKey = () => (moduleEnabled('whatsapp') ? [SECRET.WHATSAPP_SECRETS_KEY] : []);

// Params, declared only when a module that uses them is enabled, like secrets (in a non-interactive
// deploy the CLI wants a value in .env.<project> for every declared param).
const CONVERSATION_RUNS = ['conversation', 'whatsapp'].some(moduleEnabled); // the WhatsApp webhook runs the conversation too
const GEMINI_MODEL = CONVERSATION_RUNS || moduleEnabled('productImport') ? defineString('GEMINI_MODEL', { default: 'gemini-2.5-flash' }) : null;
// Cloud Storage bucket for customer documents and policies. Named explicitly: the "default bucket" the
// runtime guesses can be the legacy <project>.appspot.com while new projects use <project>.firebasestorage.app.
const STORAGE_BUCKET = ['conversation', 'underwriting', 'payment', 'whatsapp', 'productImport', 'discussion'].some(moduleEnabled) ? defineString('STORAGE_BUCKET', { default: '' }) : null;
const bucket = () => getStorage(firebaseApp()).bucket(STORAGE_BUCKET.value() || undefined);
// App Check on the web chat: off | monitor | enforce (see src/modules/conversation/interface/webChatHttp.js)
const WEBCHAT_APP_CHECK = CONVERSATION_RUNS ? defineString('WEBCHAT_APP_CHECK', { default: 'off' }) : null;
// The demo checkout (demo insurers only): on, and where its pages are served (Hosting /pay, same site).
const PAYMENTS_PARAMS = ['conversation', 'payment', 'whatsapp'].some(moduleEnabled);
const DEMO_PAYMENTS = PAYMENTS_PARAMS ? defineString('DEMO_PAYMENTS', { default: 'false' }) : null;
const DEMO_PAY_BASE_URL = PAYMENTS_PARAMS ? defineString('DEMO_PAY_BASE_URL', { default: '' }) : null;
// Where verification links point (Hosting /v, same site): printed as the QR code on each policy.
const VERIFY_BASE_URL = ['verification', 'payment'].some(moduleEnabled) ? defineString('VERIFY_BASE_URL', { default: '' }) : null;
// Meta retires Graph API versions: the Cloud API adapter uses this one.
const WHATSAPP_GRAPH_VERSION = moduleEnabled('whatsapp') ? defineString('WHATSAPP_GRAPH_VERSION', { default: 'v21.0' }) : null;
// Alerts: the sender (a domain verified in Resend) and the staff app link in the e-mails.
const MAIL_PARAMS = ['alerts', 'discussion'].some(moduleEnabled);
const ALERTS_FROM = MAIL_PARAMS ? defineString('ALERTS_FROM', { default: '' }) : null;
const STAFF_APP_URL = MAIL_PARAMS ? defineString('STAFF_APP_URL', { default: '' }) : null;

/** The functions that issue policies print the QR code: they need VERIFY_SECRET when verification is on. */
const issuingSecrets = () => [...secretsOf('payment'), ...(moduleEnabled('verification') ? secretsOf('verification') : [])];

/** Verification links, built on first use only (the web chat creates payment links but never issues). */
let verifierInstance;
function verifier() {
  if (!verifierInstance) verifierInstance = createVerifier({ secret: SECRET.VERIFY_SECRET.value(), baseUrl: VERIFY_BASE_URL.value() });
  return verifierInstance;
}

// firebase-admin 14 has only the modular API (no admin.apps / admin.auth()). Look for the DEFAULT app
// by name: firebase-functions creates its own named app ("__FIREBASE_FUNCTIONS_SDK__") when it verifies
// a signed-in caller, so "some app exists" does not mean the default one does.
const DEFAULT_APP = '[DEFAULT]';
const firebaseApp = () => (getApps().some((a) => a.name === DEFAULT_APP) ? getAdminApp() : initializeApp());
// Named database pattern: always pass the database id explicitly.
const firestore = () => getFirestore(firebaseApp(), FIRESTORE_DATABASE_ID.value());

// Every module logs through `log`. With alerts on, each error is also counted (alertCounters) for the
// "error spike" e-mail; the counter is built on first use, and counting never breaks the caller.
let errorCounterInstance;
const errorCounter = { record: () => { try { if (!errorCounterInstance) errorCounterInstance = createFirestoreErrorCounter({ db: firestore() }); errorCounterInstance.record(); } catch { /* never */ } } };
const log = moduleEnabled('alerts') ? withErrorCounting(console, errorCounter) : console;

// Auth module: needs only Firestore and Firebase Auth (no secrets), so `members` deploys on its own.
let authModule;
function getAuthModule() {
  if (!authModule) {
    authModule = createAuthModule({ db: firestore(), authAdmin: getAuth(firebaseApp()), requireMfa: REQUIRE_MFA.value() !== 'false', logger: log });
  }
  return authModule;
}

// Tenants module: insurers and their rules. No secrets either; permissions come from the auth module.
let tenantsModule;
function getTenantsModule() {
  if (!tenantsModule) {
    const auth = getAuthModule();
    tenantsModule = createTenantsModule({
      logger: log,
      db: firestore(),
      authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
      // starting rules of a new insurer, with its own copy of the product's questions (to adapt in Assureur et règles)
      configTemplates: {
        motor: { ...require('./config/tenants/demo-insurer/motor.json'), product: require('./config/products/motor.json') },
        home: { ...require('./config/tenants/demo-insurer/home.json'), product: require('./config/products/home.json') },
      },
    });
  }
  return tenantsModule;
}

// Payment and policy modules. The webhook secret is read only when a webhook or the demo checkout
// runs (those functions declare it); the web chat only creates links, which needs no secret.
let paymentModule;
function getPaymentModule() {
  if (!paymentModule) {
    const db = firestore();
    const tenants = { load: createTenantLoader({ db, localDir: null }) };
    const demoGateway = DEMO_PAYMENTS.value() === 'true' ? createDemoGateway({ db, baseUrl: DEMO_PAY_BASE_URL.value() }) : null;
    const policy = createPolicyModule({
      registry: createFirestorePolicyRegistry(db),
      files: createFirebaseStorage(bucket()),
      verifier: moduleEnabled('verification') ? { url: (p) => verifier().url(p) } : null, // the QR code on the PDF
    });
    paymentModule = createPaymentModule({
      logger: log,
      store: createRepository(db),
      tenants,
      gateways: demoCheckoutForDemoInsurers({ tenants, demoGateway }),
      demoGateway,
      webhookSecret: () => SECRET.PAYMENT_WEBHOOK_SECRET.value(),
      policies: { issue: policy.issue, isApprovedForIssuance },
      messages: PAY,
      // WhatsApp customers get the confirmation and the policy at once (web chat customers poll)
      delivery: moduleEnabled('whatsapp') ? { send: deliverWhatsApp } : null,
    });
  }
  return paymentModule;
}

// Conversation module (web chat): Gemini reads the answers and the documents. Only its two secrets.
let conversationModule;
function getConversationModule() {
  if (!conversationModule) {
    const db = firestore();
    const gemini = createGemini({ apiKey: SECRET.GEMINI_API_KEY.value(), model: GEMINI_MODEL.value() });
    conversationModule = createConversationModule({
      logger: log,
      extractor: createLlmExtractor({ callModel: gemini.callText, logger: log }), // falls back to the rule-based reader
      assistant: createLlmAssistant({ callModel: gemini.callText }), // answers questions, redirects off-topic messages
      underwriting: { evaluate: evaluateCase }, // the rules engine
      documents: createDocumentsModule({
        logger: log,
        reader: createVisionDocumentReader({ callModel: gemini.callVision }),
        demoReader: createDemoDocumentReader(), // the chat page's sample documents; demo insurers only (the conversation drops demoFixture otherwise)
      }),
      payments: moduleEnabled('payment') ? getPaymentModule() : null, // links; null for insurers without a provider
      store: createRepository(db),
      uploads: createFirebaseStorage(bucket()),
      tenants: { load: createTenantLoader({ db, localDir: null }) },
      rateLimiter: createFirestoreRateLimiter(db),
      appCheck: {
        mode: WEBCHAT_APP_CHECK.value(),
        verify: async (token) => !!(await getAppCheck(firebaseApp()).verifyToken(token)),
      },
      pepper: SECRET.PHONE_PEPPER.value(),
    });
  }
  return conversationModule;
}

// Underwriting module: the review queue, cases, document links, decisions. No secrets of its own;
// with WhatsApp on, decisions reach WhatsApp customers at once (web chat customers poll).
let underwritingModule;
function getUnderwritingModule() {
  if (!underwritingModule) {
    const auth = getAuthModule();
    const db = firestore();
    underwritingModule = createUnderwritingModule({
      logger: log,
      authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
      store: createRepository(db),
      tenants: { load: createTenantLoader({ db, localDir: null }) },
      notifier: { announce: announceDecision, policyResent: policyResentMessage },
      files: createFirebaseStorage(bucket()),
      delivery: moduleEnabled('whatsapp') ? { send: deliverWhatsApp } : null,
    });
  }
  return underwritingModule;
}

// Verification module: answers the QR code scans. Only VERIFY_SECRET.
let verificationModule;
function getVerificationModule() {
  if (!verificationModule) {
    const db = firestore();
    verificationModule = createVerificationModule({
      verifier: verifier(),
      tenants: { load: createTenantLoader({ db, localDir: null }) },
      policies: { getPolicy: (t, n) => createFirestorePolicyRegistry(db).getPolicy(t, n) },
    });
  }
  return verificationModule;
}

/**
 * The visitor's IP, for the per-IP limits (pseudonymized before use). Best effort: the first
 * x-forwarded-for entry can be forged by a script, which is why session and per-insurer limits and
 * App Check exist too.
 */
const clientIpOf = (req) => String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.ip || '').trim() || null;

/** Browsers may call the web chat only from the project's own Hosting sites (the chat page). */
function hostingOrigins() {
  let project = process.env.GCLOUD_PROJECT;
  try { project = project || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId; } catch { /* none */ }
  return project ? [`https://${project}.web.app`, `https://${project}.firebaseapp.com`] : false;
}

// WhatsApp module: every insurer's number. Provider keys are stored encrypted with WHATSAPP_SECRETS_KEY.
// The conversation module is built only when a message arrives (the delivery job never needs Gemini).
let whatsappModule;
function getWhatsAppModule() {
  if (!whatsappModule) {
    const db = firestore();
    const auth = getAuthModule();
    whatsappModule = createWhatsAppModule({
      logger: log,
      settingsStore: createFirestoreSettingsStore({ db, cipher: createCipher(SECRET.WHATSAPP_SECRETS_KEY.value()) }),
      providers: createProviders({ graphVersion: WHATSAPP_GRAPH_VERSION.value() }),
      outbox: createRepository(db).whatsappOutbox(),
      files: createFirebaseStorage(bucket()),
      tenants: { load: createTenantLoader({ db, localDir: null }) },
      conversation: { receive: (args) => getConversationModule().handleInbound(args) },
      authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
      webhookBaseUrl: whatsappWebhookBaseUrl(),
    });
  }
  return whatsappModule;
}
/** Sends right away; anything that fails stays in the outbox for the delivery job. */
async function deliverWhatsApp(entries) {
  try { await getWhatsAppModule().deliver(entries); } catch (err) { log.error(`whatsapp delivery failed: ${err.message}`); }
}
// Profile module: each staff member's profile. No secrets (Firestore and Firebase Auth only).
let profileModule;
let productImportModule;
function getProductImportModule() {
  if (!productImportModule) {
    const tenants = getTenantsModule();
    const gemini = createGemini({ apiKey: SECRET.GEMINI_API_KEY.value(), model: GEMINI_MODEL.value() });
    productImportModule = createProductImportModule({
      authorize: ({ caller, ...rest }) => getAuthModule().authorize({ auth: caller, ...rest }),
      // the tenants module reads and publishes the rules, as the caller: its own permission checks apply
      rules: {
        get: ({ caller, ...rest }) => tenants.getRuleConfig({ auth: caller, ...rest }),
        publish: ({ caller, ...rest }) => tenants.updateRuleConfig({ auth: caller, ...rest }),
        validate: (config, line) => validateRuleConfig(config, { line }),
        lines: SUPPORTED_LINES,
      },
      files: createFirebaseStorage(bucket()),
      extractor: createPdfExtractor({ callModel: gemini.callVision }),
      store: createFirestoreDraftStore(firestore()),
      logger: log,
    });
  }
  return productImportModule;
}

let discussionModule;
function getDiscussionModule() {
  if (!discussionModule) {
    const db = firestore();
    const auth = getAuthModule();
    const repo = createRepository(db);
    const profiles = createFirestoreProfileStore(db);
    let mailer = null;
    try { mailer = createResendMailer({ apiKey: SECRET.RESEND_API_KEY.value(), from: ALERTS_FROM.value() }); } catch (err) { log.error(`discussion: no mention e-mails (${err.message})`); }
    const appUrl = (STAFF_APP_URL.value() || '').replace(/\/+$/, '');
    discussionModule = createDiscussionModule({
      authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
      cases: { exists: async (t, c) => !!(await repo.getCase(t, c)) },
      history: { append: (t, c, event) => repo.appendEvent(t, c, event) },
      store: createFirestoreDiscussionStore(db),
      files: createFirebaseStorage(bucket()),
      directory: {
        // colleagues who can read cases, with the name and photo of their profile
        people: async (t) => {
          const readers = await auth.caseReaders(t);
          const prof = await profiles.getMany(readers.map((r) => r.uid));
          return readers.map((r) => ({ ...r, name: (prof[r.uid] && prof[r.uid].displayName) || null, photo: (prof[r.uid] && prof[r.uid].photo) || null }));
        },
      },
      mailer,
      links: {
        caseUrl: (t, c) => `${appUrl}/#case=${encodeURIComponent(t)}/${encodeURIComponent(c)}`,
        insurerName: async (t) => { const s = await db.doc(`tenants/${t}`).get(); return s.exists ? s.data().name : t; },
      },
      logger: log,
    });
  }
  return discussionModule;
}

function getProfileModule() {
  if (!profileModule) {
    const auth = getAuthModule();
    profileModule = createProfileModule({
      store: createFirestoreProfileStore(firestore()),
      nameSync: createFirebaseNameSync(getAuth(firebaseApp())),
      identity: {
        authenticate: ({ auth: a }) => auth.authenticate({ auth: a }),
        authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
        memberUids: (t) => auth.memberUids(t),
      },
      logger: log,
    });
  }
  return profileModule;
}

// Alerts module: the scheduled checks and the platform team's settings. Only RESEND_API_KEY.
let alertsModule;
function getAlertsModule() {
  if (!alertsModule) {
    const db = firestore();
    const auth = getAuthModule();
    const repo = createRepository(db);
    let mailer = null;
    try { mailer = createResendMailer({ apiKey: SECRET.RESEND_API_KEY.value(), from: ALERTS_FROM.value() }); } catch (err) { log.error(`alerts: no e-mails (${err.message})`); }
    alertsModule = createAlertsModule({
      store: createFirestoreAlertStore({ db }),
      errors: createFirestoreErrorCounter({ db }),
      mailer,
      tenants: { load: createTenantLoader({ db, localDir: null }) },
      signals: {
        whatsappConnections: async () => (moduleEnabled('whatsapp') ? getWhatsAppModule().listConnections() : []),
        failedMessages: () => repo.listAlertPendingOutbox(),
        ackFailedMessages: (ids) => repo.ackOutboxAlerts(ids),
      },
      recipients: { tenantAdmins: (t) => auth.tenantAdminEmails(t) },
      guard: ({ caller }) => auth.authorizePlatform({ auth: caller }),
      from: ALERTS_FROM.value() || null,
      appUrl: STAFF_APP_URL.value() || null,
      logger: console, // the checks' own errors are not counted (no feedback loop)
    });
  }
  return alertsModule;
}

/** The webhook URL to give each provider: the function's own URL (no Hosting rewrite needed). */
function whatsappWebhookBaseUrl() {
  let project = process.env.GCLOUD_PROJECT;
  try { project = project || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId; } catch { /* none */ }
  return project ? `https://europe-west1-${project}.cloudfunctions.net/whatsappWebhook` : null;
}

const segments = (req) => req.path.split('/').filter(Boolean);
const rawBodyOf = (req) => (req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {}));

/** Runs a handler and writes its { status, body | html, headers } result. Never leaks internals. */
function respond(handler) {
  return async (req, res) => {
    try {
      const out = await handler(req);
      for (const [k, v] of Object.entries(out.headers || {})) res.set(k, v);
      if (out.html !== undefined) res.status(out.status).type('html').send(out.html);
      else if (out.text !== undefined) res.status(out.status).type('text/plain').send(out.text);
      else res.status(out.status).json(out.body);
    } catch (err) {
      log.error(err);
      res.status(500).json({ error: 'internal_error' });
    }
  };
}

const postOnly = (fn) => (req) => (req.method === 'POST' ? fn(req) : { status: 405, body: { error: 'method_not_allowed' } });

// Callables for the dashboard (Firebase SDK: httpsCallable(functions, name)(data)).
const authOf = (request) => request.auth && { uid: request.auth.uid, token: request.auth.token };

function callable(handler, { secrets = [], ...options } = {}) {
  return onCall({ ...options, secrets, enforceAppCheck: false /* set true once App Check is configured */ }, async (request) => {
    try {
      return await handler(request);
    } catch (err) {
      if (err instanceof AppError) throw new HttpsError(err.code, err.message, err.details);
      log.error(err);
      throw new HttpsError('internal', 'Internal error.');
    }
  });
}

// ---------- auth module: needs no secrets ----------
// { action: 'myTenants' | 'allTenants' (platform only) | 'list' | 'invite' | 'accept' | 'revokeInvitation' | 'changeRole' | 'setStatus' | 'remove', tenantId, ... }
// Platform staff must add `reason` on every action that targets an insurer.
if (moduleEnabled('auth')) {
  exports.members = callable((request) => getAuthModule().handle({ auth: authOf(request), data: request.data }), { secrets: [] });
}

// ---------- tenants module: needs no secrets ----------
// { action: 'get' | 'getRules' | 'checkRules' | 'listVersions' | 'getVersion' | 'updateRules' | 'restoreVersion'
//           | 'create' | 'update' | 'setStatus' | 'rotateWebchatKey', tenantId, reason, ... }
if (moduleEnabled('tenants')) {
  exports.tenants = callable((request) => getTenantsModule().handle({ auth: authOf(request), data: request.data }), { secrets: [] });
}

// ---------- conversation module (web chat): needs GEMINI_API_KEY and PHONE_PEPPER ----------
// POST {webchat URL}/{tenantId}, or /api/webchat/{tenantId} through Firebase Hosting (same origin as the chat page)
if (moduleEnabled('conversation')) {
  const tenantOf = (req) => { const s = segments(req); return s[0] === 'api' && s[1] === 'webchat' ? s[2] : s[0]; };
  exports.webchat = onRequest({ secrets: secretsOf('conversation'), timeoutSeconds: 120, memory: '512MiB', maxInstances: CUSTOMER_FACING, cors: hostingOrigins() },
    respond(postOnly((req) => getConversationModule().handleWebChat({ tenantId: tenantOf(req), headers: req.headers, body: req.body, clientIp: clientIpOf(req) }))));

  // Data retention, every night: old customer documents and abandoned conversations. No secret needed.
  exports.conversationCleanup = onSchedule({ schedule: 'every day 03:17', timeZone: 'Africa/Casablanca', timeoutSeconds: 540, maxInstances: SCHEDULED }, async () => {
    const db = firestore();
    await createConversationCleanup({ store: createRepository(db), uploads: createFirebaseStorage(bucket()), logger: log })();
  });
}

// ---------- underwriting module: needs no secrets ----------
// { action: 'list' | 'get' | 'documentLink' | 'decide' | 'message', tenantId, ... }
if (moduleEnabled('underwriting')) {
  exports.underwriting = callable((request) => getUnderwritingModule().handle({ auth: authOf(request), data: request.data }), { secrets: whatsappKey() });
}

// ---------- payment module: needs PAYMENT_WEBHOOK_SECRET ----------
// POST {paymentWebhook URL}/{tenantId}: provider notifications (signed). GET/POST /pay/{tenantId}/{paymentId}
// through Hosting: the demo checkout (demo insurers only).
if (moduleEnabled('payment')) {
  const afterPrefix = (req, prefix) => { const s = segments(req); return s[0] === prefix ? s.slice(1) : s; };
  exports.paymentWebhook = onRequest({ secrets: [...issuingSecrets(), ...whatsappKey()], timeoutSeconds: 120, memory: '512MiB' },
    respond(postOnly((req) => getPaymentModule().handlePaymentWebhook({ tenantId: segments(req)[0], rawBody: rawBodyOf(req), headers: req.headers }))));
  exports.demoPay = onRequest({ secrets: [...issuingSecrets(), ...whatsappKey()], timeoutSeconds: 120, memory: '512MiB' },
    respond((req) => {
      if (!['GET', 'POST'].includes(req.method)) return { status: 405, body: { error: 'method_not_allowed' } };
      const [tenantId, paymentId] = afterPrefix(req, 'pay');
      return getPaymentModule().handleDemoPay({ tenantId, paymentId, method: req.method });
    }));
}

// ---------- verification module: needs VERIFY_SECRET ----------
// GET /v/{tenantId}/{policyNumber}/{code}[?lang=en][&format=json] through Hosting (or the function URL directly).
// Public: Hosting caches nothing (no-store) and maxInstances stays low; add a rate limit for production.
if (moduleEnabled('verification')) {
  exports.verify = onRequest({ secrets: secretsOf('verification'), timeoutSeconds: 30, memory: '256MiB', maxInstances: 2 }, respond((req) => {
    if (req.method !== 'GET') return { status: 405, body: { error: 'method_not_allowed' } };
    const s = segments(req);
    const [tenantId, policyNumber, code] = s[0] === 'v' ? s.slice(1) : s;
    return getVerificationModule().handleVerify({ tenantId, policyNumber, code, format: req.query.format === 'json' ? 'json' : 'html', lang: req.query.lang === 'en' ? 'en' : 'fr' });
  }));
}

// ---------- whatsapp module: needs WHATSAPP_SECRETS_KEY (+ the conversation's secrets for the webhook) ----------
// {whatsappWebhook URL}/{tenantId}: POST messages from WaSender or Meta; GET Meta's subscription check.
// whatsappDelivery: every minute, sends what could not be sent at once (in order per case, Meta's 24 h window).
// whatsapp callable (platform team): { action: 'get' | 'configure' | 'setEnabled' | 'sendTest', tenantId, reason, ... }
if (moduleEnabled('whatsapp')) {
  exports.whatsappWebhook = onRequest({ secrets: secretsOf('whatsapp'), timeoutSeconds: 120, memory: '512MiB', maxInstances: CUSTOMER_FACING }, respond((req) => getWhatsAppModule().handleWebhook({
    method: req.method, tenantId: segments(req)[0], headers: req.headers, rawBody: req.rawBody || null, body: req.body, query: req.query || {},
  })));
  exports.whatsappDelivery = onSchedule({ schedule: 'every 1 minutes', secrets: [SECRET.WHATSAPP_SECRETS_KEY], timeoutSeconds: 120, maxInstances: SCHEDULED }, async () => {
    await getWhatsAppModule().retryDue(50);
  });
  exports.whatsapp = callable((request) => getWhatsAppModule().handle({ auth: authOf(request), data: request.data }), { secrets: [SECRET.WHATSAPP_SECRETS_KEY] });
}

// ---------- alerts module: needs RESEND_API_KEY (and WHATSAPP_SECRETS_KEY to read connection states) ----------
// alertsCheck: every 10 minutes. alerts callable (platform team): { action: 'get' | 'setRecipients' | 'sendTest', ... }
if (moduleEnabled('alerts')) {
  exports.alertsCheck = onSchedule({ schedule: 'every 10 minutes', secrets: [...secretsOf('alerts'), ...whatsappKey()], timeoutSeconds: 120, maxInstances: SCHEDULED }, async () => {
    console.log(JSON.stringify({ alerts: await getAlertsModule().runChecks() }));
  });
  exports.alerts = callable((request) => getAlertsModule().handle({ auth: authOf(request), data: request.data }), { secrets: secretsOf('alerts') });
}

// ---------- productImport module: needs GEMINI_API_KEY (reads the PDF) ----------
// productImport callable: import a PDF into a draft, edit, submit, approve (someone else) or send back
if (moduleEnabled('productImport')) {
  exports.productImport = callable((request) => getProductImportModule().handle({ auth: authOf(request), data: request.data }),
    { secrets: secretsOf('productImport'), timeoutSeconds: 300, memory: '1GiB', maxInstances: 2 }); // a long document takes a while to read
}

// ---------- discussion module: needs RESEND_API_KEY (mention e-mails, sent from ALERTS_FROM) ----------
// discussion callable: { action: 'list' | 'people' | 'post' | 'fileLink', tenantId, caseId, ... }
if (moduleEnabled('discussion')) {
  exports.discussion = callable((request) => getDiscussionModule().handle({ auth: authOf(request), data: request.data }),
    { secrets: secretsOf('discussion'), timeoutSeconds: 120, memory: '512MiB' }); // files up to 7 MB per message
}

// ---------- profile module: needs no secrets ----------
// { action: 'me' | 'update' | 'setPhoto' | 'colleagues', ... }: one's own profile; colleagues' photo, name, job title
if (moduleEnabled('profile')) {
  exports.profile = callable((request) => getProfileModule().handle({ auth: authOf(request), data: request.data }), { secrets: [] });
}

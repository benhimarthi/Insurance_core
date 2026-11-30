# Architecture

The backend is organised as **feature modules** following clean architecture. Each feature
(authentication, conversation, underwriting, payment, policies...) is a module under
`src/modules/<name>/`, and can be developed, tested and deployed on its own.

## Inside a module

```
src/modules/<name>/
  index.js          composition root + the module's ONLY public entry point
  domain/           business rules: entities, value objects, policies. Pure functions, no I/O
  application/      use cases (one per action) and ports.js (the interfaces they need)
  infrastructure/   implementations of the ports: Firestore, Firebase Auth, HTTP APIs, crypto
  interface/        delivery: translating requests (callables, webhooks) to use cases
```

**Dependency rule:** dependencies point inwards only.

| Layer | May depend on |
|---|---|
| `domain` | `domain`, `src/shared` |
| `application` | `application`, `domain`, `src/shared` |
| `infrastructure`, `interface` | anything inside the module, npm packages |
| `index.js` | everything in the module (it wires the layers) |

`domain` and `application` use no npm package and no Node built-in (`crypto`, `fs`...): anything
with side effects goes behind a port. Code outside a module imports it only through its `index.js`.
`test/architecture.test.js` enforces all of this, so `npm test` fails on a violation.

## SOLID, concretely
- **S**: one use case per file (`inviteMember`, `acceptInvitation`...), one adapter per port.
- **O**: a new action (`members` callable) is one entry in the controller's table; a new role is one entry in `domain/roles.js`.
- **L**: any implementation of a port can replace another (Firestore store in production, in-memory in tests).
- **I**: small ports: the auth module needs a `TenantDirectory` with two methods, not the whole tenants repository.
- **D**: use cases receive their ports as arguments; only `index.js` knows the concrete classes.

## Shared kernel
`src/shared/` holds what every module may use: `AppError`, identifier formats, hashing helpers,
`stripUndefined` for Firestore, `cases.js`, the case record every module shares (statuses, audit
events, the human-decision rule, the final premium), and `product.js`, the product-definition contract
(questions as data: validated by the tenants module, asked by the conversation module). Keep it small.

## Products are data
The code knows question TYPES (number, yes/no, choice, text), not insurance products. What the assistant
asks for a line (car today; home, life later), the accepted answers, their wording in each language and the
fields derived through a table of the rules (city -> risk zone), the documents it may ask for (their names,
the fields read from each, rules on their dates) and the checks between documents and answers ("years since
a document date vs an answer", "two names match", thresholds from the rules) are a product definition:
the insurer's own (`product` in its rules, validated on save; each section may be left out) or the
platform's template (`config/products/<line>.json`). The documents module, the conversation and the
underwriter's case view all read it; none of them knows a car.
The definition also names the pricing roles (which answer is the plan, which amount the rate applies to),
the limits that refer a case to a person (an answer above an amount from the rules), and what the policy
shows: the holder's name and the lines of "what is insured", each taken from accepted document fields, with
only the lines marked `public` shown on the QR verification page. The engine, the policy draft, the PDF and
the verification page read these; policies issued before keep their stored `vehicle` and still render.
A second product, home insurance (`config/products/home.json`), runs on the same code: an insurer can sell
several products, each with its own rules (`tenants/{t}/configs/{line}`). The tenant loader returns them all
(`configs`); the chat picks the product from the customer's words, or asks, with the products' own names and
keywords; a case records its `line`, and `configFor(loaded, case.line)` gives the rules every later step uses.
*Assureur et règles* edits the definition without JSON (view *Questions et documents*: the product's name and
first message, each question's wording in each language, answer type, limits and choices, each document's
name and the information read on it). The rules' conditions are checked against it on save: a question or a
choice a rule still uses cannot be renamed or removed. Checks, limits and policy lines stay in the JSON view.
An insurer's own document can start a change: the `productImport` module has the AI read a PDF (questionnaire,
underwriting rules, tariff) into a DRAFT of one product's rules, starting from the rules in force and keeping
their ids. People review what changes and the AI's notes, edit the draft, and submit it; someone with
`config:write` who did not import, edit or submit it approves it (four eyes), which publishes it through the
tenants module as a normal revision. A draft based on older rules must be moved onto the new ones first.

## Case discussion
The `discussion` module keeps each case's internal thread (`tenants/{t}/cases/{c}/discussion`), and appends a
`staff_comment` event to the case's history for each message. It reaches cases, the history, the people who can
be mentioned (auth module, with profile names) and the mailer through ports wired in `index.js`.

## Ports between modules
The conversation module asks for `underwriting` (the rules engine), `documents` (document checks) and
`payments` through ports. Each is provided by its module's `index.js` (`evaluateCase`,
`createDocumentsModule`, the payment module) and wired in `index.js` and `src/server/app.js`.

## Modules

| Module | Status | Contents |
|---|---|---|
| `auth` | **done** | roles, permissions, authorization, invitations, member management, access audit trail. Deployable alone (`members` function, no secrets) |
| `tenants` | **done** | insurers (create, rename, demo flag, suspend, web chat key), rules JSON validated, versioned and restorable, tenant loader. Function `tenants`, no secrets |
| `conversation` | **done** (web chat) | the chat flow, questions, NLU, messages, AI extractor, receiving messages from any channel, web chat. Function `webchat` (secrets: `GEMINI_API_KEY`, `PHONE_PEPPER`); the WhatsApp module hands it WhatsApp messages |
| `underwriting` | **done** | rules engine, review queue, case view, document links, decisions within the premium limit, messages to the customer. Function `underwriting`, no secrets |
| `documents` | **done** | which documents an insurer asks for and their names, reading a photo through a `DocumentReader` port (Gemini vision; demo fixtures, demo insurers only), acceptance (type, legibility, dates, expiry), cross-checks with the answers (flags for review). No function of its own: used by the conversation |
| `payment` | **done** | payment links per insurer (demo checkout for demo insurers), signed provider webhooks, exact amount, idempotent; asks the policy module to issue. Functions `paymentWebhook`, `demoPay` (secret: `PAYMENT_WEBHOOK_SECRET`) |
| `policy` | **done** | who may be issued, policy draft from verified data, numbering (registry), PDF, storage. No function of its own: used by payment |
| `whatsapp` | **done** | each insurer's WhatsApp number (WaSender or Meta Cloud API behind one port, keys encrypted and write-only), the webhook, delivery (order, retries, Meta's 24 h window with held messages and a template), settings callable. Functions `whatsappWebhook`, `whatsappDelivery`, `whatsapp` (secret: `WHATSAPP_SECRETS_KEY`; the webhook also the conversation's) |
| `profile` | **done** | each staff member's own profile (photo, name, job title, phone, address, language), every field optional; colleagues at the same insurer see photo, name, job title only; the name becomes the sign-in account's display name. Function `profile`, no secrets |
| `alerts` | **done** | e-mails when something needs people: an insurer's WhatsApp number down (its admins + platform, daily reminder, "back"), undeliverable WhatsApp messages, error spikes (a counting logger). Resend behind a Mailer port. Functions `alertsCheck` (every 10 min), `alerts` (secret: `RESEND_API_KEY`) |
| `verification` | **done** | the public page behind each policy's QR code: HMAC links checked before any read, initials only. Function `verify` (secret: `VERIFY_SECRET`); the issuing functions print the QR code |

Every feature is now a module. `src/server/app.js` wires them all together for the tests; `index.js` wires
them with the Firebase adapters, one Cloud Function (or a few) per module.

## The auth module

```
src/modules/auth/
  index.js                          createAuthModule({ db, authAdmin, requireMfa, ... })
  domain/
    permissions.js, roles.js        the role matrix (firestore.rules mirrors it)
    identity.js                     who is calling, independent of Firebase
    member.js, invitation.js        entities and their rules
    accessPolicy.js                 authorization rules and guards (no escalation, last admin, MFA, reasons)
    auditEvent.js                   shape of an access-change audit record
  application/
    ports.js                        AuthStore, AuthUnitOfWork, TenantDirectory, SessionRevoker, TokenService, Clock
    useCases/                       authorize, inviteMember, revokeInvitation, acceptInvitation,
                                    manageMember (changeRole, setStatus, removeMember), queries, bootstrapMember
  infrastructure/
    firestoreAuthStore.js           members, invitations, audit events, transactions
    firestoreTenantDirectory.js     insurer names
    firebaseSessionRevoker.js       revokes refresh tokens
    cryptoTokenService.js           invitation tokens and hashes
  interface/
    firebaseIdentity.js             Firebase { uid, token } -> Identity (only place that knows Firebase claims)
    membersController.js            the `members` callable: { action, ... } -> use case
```

Public API (`require('./src/modules/auth')`): `createAuthModule`, `ROLES`, `PERMISSIONS`, `TENANT_ROLES`,
`can`, `isTenantRole`, `isPlatformRole`, `INVITE_TTL_MS`. Other modules use `authModule.authorize()`
(for example the underwriter decision checks `case:decide`).

## The conversation module

```
src/modules/conversation/
  index.js                          createConversationModule({ extractor, underwriting, documents, payments?, store, uploads, tenants, pepper })
  domain/
    questions.js                    the question catalogue (fr / en / darija) and value validation
    messages.js                     customer-facing texts (payment and policy use PAY through index.js)
    nlu.js                          language detection, numbers, yes/no, choices, "I want a human"
    inbound.js                      upload limits and content check, web session format, when a case is finished
    limits.js                       abuse limits of the web chat (per session, IP, insurer)
    retention.js                    how long uploads and abandoned conversations are kept
    detour.js                       questions and off-topic messages: insurer knowledge (no prices), answer checks, cap
  application/
    ports.js                        Extractor, Assistant, Underwriting, Documents, Payments, CaseStore, Uploads, TenantLoader, CustomerIds, Delivery
    flow.js                         makeFlow(ports): the conversation state machine
    useCases/handleInbound.js       one message from any channel: dedupe, uploads, flow, one atomic commit, then delivery
    useCases/webChat.js             the web chat: key, session, abuse limits, collect queued replies
    useCases/cleanup.js             nightly data retention
  infrastructure/
    extractors.js                   LLM extractor (Gemini) and the offline rule-based one
    llmAssistant.js                 classifies a non-answer and answers questions from the insurer information
    hmacCustomerIds.js              pseudonymous customer ids (HMAC with PHONE_PEPPER)
    firestoreRateLimiter.js         fixed-window counters shared by all instances
  interface/
    webChatHttp.js                  App Check gate (off / monitor / enforce), error codes -> HTTP answers
```

The customer page is `web/chat.html` (`/chat/{tenantId}` on Firebase Hosting). It calls `/api/webchat/{tenantId}`,
which Hosting forwards to the `webchat` function (same origin, no CORS).

## The underwriting module

```
src/modules/underwriting/
  index.js                          createUnderwritingModule({ authorize, store, tenants, notifier, delivery?, files }), evaluateCase
  domain/
    engine.js                       the rules engine: eligibility, risk score, premium, referral (pure)
    decision.js                     decision input, premium limit (case:decide_high above it), unfinished conversations
    caseView.js                     what underwriters see: queue item, case detail, contact; never file paths
  application/
    ports.js                        Authorizer, CaseStore, TenantLoader, DecisionNotifier, Delivery, Files
    useCases/cases.js               listCases (waiting / recent), getCase, documentLink (5-minute link, audited)
    useCases/decide.js              decide, messageCustomer (one transaction with the audit event and the outbox)
  interface/
    underwritingController.js       the `underwriting` callable
```

## The documents module

```
src/modules/documents/
  index.js                          createDocumentsModule({ reader, demoReader? }): the conversation's `documents` port
  domain/
    documentTypes.js                the readable documents, their fields and names (fr / en / darija); required / missing per insurer
    acceptance.js                   one reading accepted or not: WRONG_TYPE, ILLEGIBLE, EXPIRED (customer-fixable)
    crossCheck.js                   documents vs answers and vs each other: AGE_, VEHICLE_AGE_, OWNER_MISMATCH flags
    names.js, dates.js              order-insensitive name similarity; YYYY-MM-DD dates, full years
  application/
    ports.js                        DocumentReader: read({ attachment, expectedTypes, language })
    useCases/readDocument.js        picks the reader (demo scenarios to the demo reader), never fails: an error = unreadable
  infrastructure/
    visionReader.js                 multimodal model (Gemini callVision), asked only for the fields above
    demoReader.js                   demo fixtures (demo_id_ok, demo_registration_other_owner, ...)
```
Files are received, stored and deleted (90-day retention) by the conversation module; underwriters
open them through the underwriting module's documentLink. This module only reads and checks.

## The payment and policy modules

```
src/modules/payment/
  index.js                          createPaymentModule({ store, tenants, gateways, demoGateway?, webhookSecret, policies, messages, delivery? })
  domain/payment.js                 payable statuses, exact amount, link reuse and expiry
  application/useCases/
    requestPayment.js               the conversation's Payments port: create or reuse the link (null: no provider)
    applyPaymentEvent.js            failed / wrong amount / succeeded -> policies.issue, confirmation + PDF
    webhook.js                      signature first, one transaction deduplicated on the event id, then delivery
    demoCheckout.js                 the demo page: GET shows the amount, POST signs the event and takes the same path
  infrastructure/                   webhookSignature (HMAC), demoGateway (Firestore), mockGateway, gatewaySelection
  interface/                        http.js (webhook and page answers), demoPayPage.js

src/modules/policy/
  index.js                          createPolicyModule({ registry, files, verifier? }) -> { issue, getPolicy }
  domain/policy.js                  isApprovedForIssuance, buildPolicyDraft, dates, premium parts
  application/useCases/issuePolicy.js   number (idempotent on the case), render the PDF, store it
  infrastructure/                   pdfRenderer (pdf-lib, QR code), firestorePolicyRegistry, memoryPolicyRegistry
```

Customer texts (PAY) and the decision notice (`announceDecision`) belong to the conversation module; the payment
module receives them as ports. Policies are stored under `tenants/{t}/policies/`, outside the `uploads/` retention.

## The WhatsApp module

```
src/modules/whatsapp/
  index.js                          createWhatsAppModule({ settingsStore, providers, outbox, files, tenants, conversation?, authorize? })
  domain/
    settings.js                     providers and their keys, validation, hints (…1234), the staff view
    delivery.js                     retries and backoff, Meta's 24 h customer service window
  application/
    ports.js                        SettingsStore, Providers / ProviderAdapter, Conversation, Outbox, Files, Authorizer
    useCases/receive.js             webhook: authenticity, messages to the conversation, waiting messages first, then replies
    useCases/deliver.js             sends outbox entries: in order per case, held outside the window (one template)
    useCases/settings.js            get / configure / enable / test (platform team, tenants:manage, with a reason)
    useCases/linking.js             WaSender by QR code: account token, create the session with our webhook, poll, unlink;
                                    status + reconnect for the insurer's admin (channel:manage)
  infrastructure/
    wasender.js, cloudApi.js        the two providers (same ProviderAdapter shape); memoryProvider.js for tests
    wasenderAccount.js              WaSender's account API (Personal Access Token): sessions, connect, QR code
    providers.js                    picks the adapter from an insurer's stored settings
    cipher.js                       AES-256-GCM with WHATSAPP_SECRETS_KEY, insurer id as authenticated data
    firestoreSettingsStore.js       tenants/{t}/channels/whatsapp (no client access) + audit in adminEvents
  interface/
    whatsappController.js           the webhook (GET Meta check, POST messages) and the `whatsapp` callable
```
The conversation module stays channel-independent: WhatsApp messages reach it as `inbound` with
attachments it downloads lazily (`download()`), and the WhatsApp module sends the replies itself.

## The alerts module

```
src/modules/alerts/
  index.js                          createAlertsModule({ store, errors, mailer, signals, recipients, tenants, guard? }), withErrorCounting
  domain/
    rules.js                        what is an incident (number down after 10 min, 30 errors/hour), open / remind (24 h) / resolve
    messages.js                     the e-mails (French), text + HTML
  application/
    ports.js                        Mailer, AlertStore, ErrorCounter, Signals, Recipients, PlatformGuard
    useCases/runChecks.js           one pass: lasting incidents (open, remind, resolve) and events (undeliverable messages)
    useCases/settings.js            the platform's recipients, test e-mail (platform staff only)
  infrastructure/
    resendMailer.js                 Resend: POST /emails with an Idempotency-Key
    firestoreAlertStore.js          alerts/{key}, platformSettings/alerts, alertCounters (sharded, TTL)
  interface/
    alertsController.js             the `alerts` callable
```
The other modules know nothing about alerts: `index.js` wires their facts in as `signals` (the WhatsApp
module's `listConnections`, the outbox entries marked `alertPending` when they fail) and gives every
module the counting logger.

## The verification module

```
src/modules/verification/
  index.js                          createVerificationModule({ verifier, tenants, policies }), createVerifier
  domain/view.js                    what a link reveals (publicView, initials), policy state from dates, formats
  application/useCases/verifyPolicy.js   code first, then insurer and policy; every failure is the same "not found"
  infrastructure/hmacVerifier.js    unguessable codes (HMAC, 80 bits), constant-time check
  interface/                        verifyPage.js (the page), http.js (page or JSON)
```

## The tenants module

```
src/modules/tenants/
  index.js                          createTenantsModule({ db, authorize, configTemplate }), createTenantLoader
  domain/
    tenant.js                       insurer identity, statuses, policy-number prefix
    ruleConfig.js                   validateRuleConfig: what the engine, questions, documents, policy and PDF read
    conditions.js                   the engine's condition grammar (keep OPERATORS in sync with the engine)
    adminEvent.js                   audit record of changes to an insurer or its rules
  application/
    ports.js                        Authorizer (from the auth module), TenantStore, TenantUnitOfWork, KeyService, Clock
    useCases/tenants.js             getTenant, createTenant, updateTenant, setTenantStatus, rotateWebchatKey
    useCases/ruleConfig.js          getRuleConfig, checkRuleConfig, updateRuleConfig, list/get/restore versions
  infrastructure/
    firestoreTenantStore.js         tenants, configs, configMeta, configVersions, adminEvents, tenantSecrets
    tenantLoader.js                 what the chat, payment and policy code use (60 s cache)
    cryptoKeyService.js             web chat keys
  interface/
    tenantsController.js            the `tenants` callable: { action, tenantId, reason, ... }
```

Modules depend on each other through ports wired in the app's composition root (`index.js`): the tenants
module receives `authorize` from the auth module and never imports it. The auth module owns permissions
(`config:read`, `config:write`, `tenants:manage`).

# insurance-core

Generic AI underwriting assistant for insurers: rules engine, multilingual chat flow, document
verification, payment and policy PDF, plus the Firebase Cloud Functions layer that runs it on
WhatsApp and web chat. Demo-ready, with adapters to swap in an insurer's own systems.

The code is being organised as feature modules following clean architecture: see [ARCHITECTURE.md](ARCHITECTURE.md).

For building the user interfaces, see the [frontend blueprint](docs/frontend-blueprint.pdf): every screen, its states, the calls it makes, the roles and the error codes, with diagrams and screenshots.

## Layout
| Path | Role |
|---|---|
| `config/tenants/*` | The demo insurer's rules JSON (the template for new insurers); all insurer logic is in it |
| `src/modules/auth` | Auth module (clean architecture): roles, permissions, invitations, member management, audit of access changes |
| `src/modules/conversation` | Conversation module: chat flow, questions, AI extractor, receiving messages, web chat (`webchat` function) |
| `src/modules/underwriting` | Underwriting module: rules engine, review queue, cases, decisions, messages to customers (`underwriting` function) |
| `src/modules/documents` | Documents module: which documents an insurer asks for, reading them (Gemini vision; demo fixtures for demo insurers), acceptance, cross-checks with the answers |
| `src/modules/payment`, `src/modules/policy` | Payment links, provider webhooks, demo checkout; policy issuance, numbering, PDF |
| `src/modules/verification` | QR verification links: unguessable codes, public read-only view (`verify` function) |
| `src/modules/tenants` | Tenants module: insurers (create, rename, suspend), their rules JSON (validated, versioned, restorable), the tenant loader |
| `src/shared` | Shared kernel: errors, identifier formats, hashing helpers |
| `src/server` | Firestore repository (cases, outbox), `app.js`: every module wired together for the tests |
| `src/modules/profile` | Profile module: each staff member's own profile and photo (all optional), colleagues' photo/name/job title (`profile` function) |
| `src/modules/whatsapp` | WhatsApp module: each insurer's number (WaSender or Meta Cloud API, keys encrypted), the webhook, delivery with retries and Meta's 24 h window (`whatsappWebhook`, `whatsappDelivery`, `whatsapp` functions) |
| `src/adapters` | Gemini over REST, Cloud Storage |
| `index.js` | Cloud Functions entry (thin HTTP adapter) |
| `dashboard/` | Dashboard login and tenant switcher (own `package.json` and tests, see its README) |
| `web/` | On Firebase Hosting: the staff web app (`/`) and the customer chat page (`/chat/{tenantId}`) |

## Deploy module by module
Firebase project: `my-super-manager-app` (`.firebaserc`). `ENABLED_MODULES` in `.env.my-super-manager-app`
selects which modules' functions exist: today `auth` (`members`) and `tenants` (`tenants`), neither needs
secrets. The GitHub Actions workflow `.github/workflows/deploy.yml` runs all tests, then deploys those
functions, the Firestore rules and indexes, and the staff web app (`web/`) to Firebase Hosting. It runs on
every push to `main` that touches `insurance-core/`, or by hand (Actions tab > Deploy > Run workflow).
If a deploy stopped halfway (for example a schedule was not created), run it by hand and put the function names in
"Functions to redeploy" (e.g. `conversationCleanup`): the CLI skips unchanged functions unless they are named.

MFA is **off** for this first deploy (`REQUIRE_MFA=false` in `.env.my-super-manager-app`,
`VITE_REQUIRE_MFA=false` in `web/.env`, `mfaOk()` returns true in `firestore.rules`). Turn it back on in
all three places, after enabling Identity Platform and TOTP, before any real customer data.

One-time setup:
1. Firebase console: Blaze plan; **Firestore** database `(default)` (region `eur3` or `europe-west1`);
   **Authentication** > Sign-in method > **Email/Password** enabled.
2. As project owner, enable these APIs once (Google Cloud console > APIs & Services > Library): Cloud Functions,
   Cloud Build, Artifact Registry, Cloud Run Admin, Eventarc, Pub/Sub, Firebase Hosting, Firebase Extensions,
   Secret Manager, Cloud Resource Manager, Cloud Billing. The deploy account
   cannot enable APIs itself (unless you also give it Service Usage Admin).
3. Google Cloud console > IAM > Service accounts: create `github-deployer` with the roles
   **Firebase Admin**, **Cloud Functions Admin**, **Service Account User**, **Service Usage Consumer** and
   **Artifact Registry Administrator** (the deploy keeps only a day of old function images: without this role
   that step fails, the deploy still succeeds, and old images pile up as a small monthly bill),
   then Keys > Add key > JSON.
4. GitHub repo > Settings > Secrets and variables > Actions: add `FIREBASE_SERVICE_ACCOUNT` with the whole JSON
   file as value, then delete the file from your computer.
5. Run the workflow. The web app is then at `https://my-super-manager-app.web.app`.

First people:
1. Firebase console > Authentication > Add user (your email). Sign in on the web app and verify your email.
2. Make yourself the first admin of an insurer (needs a key with Firestore access, for example the one above,
   kept locally only for this):
   `GOOGLE_APPLICATION_CREDENTIALS=key.json node scripts/add-member.js demo-insurer <your uid> tenant_admin <email>`
   (and/or `node scripts/grant-platform-role.js <uid> platform_admin` for your team).
3. Everyone else: invite them from the web app; they open the link, create their account and join.

## Case discussion (discussion module)
Each case has an internal thread, behind the round chat button in the bottom-right corner of its page (a badge
counts new messages, `@` when you are mentioned). It opens next to the button and closes by itself after 3 minutes
without activity, keeping a message being written; the link of a mention e-mail opens the case with it open.
Staff write to each other there, never to the customer. Typing `@` lists the colleagues who can read cases; each one mentioned gets an e-mail
(sent through Resend, from `ALERTS_FROM`) saying who mentioned them on which case, with a link that opens it
(`STAFF_APP_URL/#case=<insurer>/<case>`); the message itself is never in the e-mail. Messages can carry up to
3 files (PDF, JPEG, PNG, WebP, Word, Excel; 5 MB each, 7 MB per message), checked on their content. Messages
are never edited or deleted, and each one is an entry of the case's history (who, when, how many mentions and
files). Underwriters, managers and admins write (`case:comment`); auditors read; the platform team has no
access, as for cases. Files are kept apart from customer uploads (`discussion/...` in Storage), so the
90-day photo retention never removes them, and a case with a discussion is never deleted as abandoned.
Resend's test sender (`onboarding@resend.dev`) only delivers to the Resend account's own address: mention
e-mails to colleagues need a verified domain. A failed e-mail never loses the message (the sender is told).

## Insurers and their rules (tenants module)
Each insurer has a rules JSON per product it sells (`motor` for car, `home` for home insurance): questions,
eligibility, risk, tariff, documents, policy, payment, branding. **Insurer and rules** has a tab per product the
platform offers; a product the insurer does not sell yet opens on the platform's starting rules
(`config/tenants/demo-insurer/<line>.json` with `config/products/<line>.json`), and saving them starts selling it.
When an insurer sells several products, the chat finds the one the customer names ("je veux assurer ma maison"),
or asks; each case keeps its product, and its payment, decision and policy use that product's rules.
Each editor shows the rules two ways, editing the same draft:
- **Form**: the values changed day to day (prices, fees, multipliers, risk points and thresholds, eligibility
  outcomes and messages, city zones, documents, policy, payment, limits, branding); conditions are shown in plain
  language, and errors appear under their field.
- **Questions et documents**: what the chat asks (wording in French, English and Darija, answer type, limits,
  choices and the words that pick them, order) and the documents it can ask for (name, information read on
  each). A product starts on the platform's questions; *Personnaliser* gives the insurer its own copy, and a
  question or choice still used by a rule cannot be renamed or removed.
- **JSON**: everything, including adding rules and changing conditions.
- **Importer depuis un document PDF** (each product tab): an insurer admin (`config:draft`) uploads its
  questionnaire, underwriting rules or tariff (PDF, 7 MB max); Gemini reads it into a draft starting from the
  rules in force. The draft shows what changes (question by question, section by section), the AI's points to
  check and any validation error; it can be edited, then submitted. A Responsable souscription (`config:write`)
  who did not prepare it approves (published as a new revision, in their name, with the file name in the note)
  or sends it back with a remark. Needs the `productImport` module (GEMINI_API_KEY, the chat's key).
Then:
- **Check** runs the same validator as a save; errors are listed by path (`risk.referAt`, ...).
- **Save** needs a reason and creates a new revision; a save based on an outdated revision is refused, so two
  people cannot overwrite each other. New conversations use the new rules within a minute (60 s cache).
- **History** lists every revision (who, when, why); any revision can be viewed and restored (as a new revision).
- Who: everyone with `config:read` can read; `underwriting_manager` and the platform team can change.
- The **Platform** page (platform team only) creates insurers from a starting template; the settings page also
  lets them rename, flag as demo, suspend/reactivate and issue a new web chat key (shown once).
Insurers created before versioning (for example with `npm run seed`) start at revision 0.

## Web chat (conversation module)
Customers chat at `https://my-super-manager-app.web.app/chat/{tenantId}` (for example `/chat/demo-insurer`):
questions, documents, then a quote or a referral to an underwriter. Real insurers need their web chat key
(`?key=...`, from "Insurer and rules" > Management); demo insurers are open. On a demo insurer, `?demo=1`
adds a "Demo documents" button (sample ID and registration, no real files needed).
Without the payment module, an accepted quote ends with "we are preparing your contract": the insurer follows up.

A customer can correct an earlier answer at any question ("I meant SUV", "je me suis trompé, c'est un SUV",
"en fait j'habite à Casablanca"): Gemini reports it as a correction (the rule-based reader catches correction words
with a choice of a question already answered). The answer is updated with its derived fields (the city's risk zone),
confirmed ("C'est corrigé : SUV / 4x4."), recorded in the case's history, and the pending question comes back. An
answer is never overwritten without an explicit correction. Corrections also work after the questions: while the
documents are awaited (they are asked again), and at the quote, where the documents are checked against the new
answer and the case is priced again: a new quote, or a referral when the documents now disagree ("en fait j'ai
52 ans" against an ID card that says 38). At the quote, "Non, je me suis trompé…" is a correction, not a refusal.
Once the payment link is sent, a change goes through an advisor.

When a message is not an answer, the assistant (Gemini) steps in before the flow asks its step again:
- **a question** about the insurance (coverages, documents, process): answered from the insurer's own information
  only (`insurerKnowledge` in `domain/detour.js`: name, coverages and guarantees, documents, duration, process; never
  prices). Answers containing an amount with a currency are refused, links are removed, length is capped;
- **off topic**: a polite redirect;
- **unclear**: re-asked as before; after 3 tries an advisor takes over;
- **human**: the customer asks to talk to a person: handed to an advisor. Decided on the intent, not on words
  ("can another person drive?" is a question). Always honoured, even past the detour cap. If the assistant fails,
  the words decide again (fallback), so a request for an advisor is never lost.
At most 5 detours in a row. Works during the questions, the documents and the quote. The audit trail records
`customer_question` with the kind and the step, never the text.

One-time setup before deploying it (`ENABLED_MODULES` contains `conversation`):
1. Gemini API key: https://aistudio.google.com/apikey (same Google account), then in Cloud Shell:
   `firebase functions:secrets:set GEMINI_API_KEY --project my-super-manager-app`
2. Pepper for pseudonymous customer ids (never change it later):
   `openssl rand -hex 32 | firebase functions:secrets:set PHONE_PEPPER --data-file=- --project my-super-manager-app`
3. Firebase console > Storage > Get started (the bucket that keeps customer documents).
4. IAM: give the `github-deployer` service account the **Secret Manager Admin** role (the deploy lets the
   function read its two secrets).
5. `GEMINI_MODEL` in `.env.my-super-manager-app` picks the model; change it there if Google retires it.
6. Google Cloud console > APIs & Services: enable **Cloud Scheduler** (the nightly data-retention job), and
   give `github-deployer` the **Cloud Scheduler Admin** role if the deploy asks for it.
7. Firestore > TTL: add a policy on field `expireAt` for collection group `rateLimits` (as for `outbox` and `dedupe`).

### Web chat security
- **Abuse limits** (`src/modules/conversation/domain/limits.js`), counted in Firestore across all instances:
  per session 20 messages/minute and 300/day, per IP 60/minute and 1,500/day, per insurer 5,000/day (the hard
  cost ceiling); polls 40/minute per session. Over the limit: HTTP 429 with `Retry-After`, before any AI call.
  IPs and sessions are pseudonymized (HMAC with `PHONE_PEPPER`) before they are counted.
- **App Check**: Firebase console > App Check > register the web app with **reCAPTCHA Enterprise**, put the site key
  in `web/.env` (`VITE_RECAPTCHA_SITE_KEY`), deploy with `WEBCHAT_APP_CHECK=monitor`, check the logs for
  "App Check token" warnings, then switch to `enforce`.
- **Origins**: browsers may call the web chat only from `https://<project>.web.app` and `.firebaseapp.com`.
- **Uploads**: at most 3 files of 5 MB, JPEG/PNG/WebP/PDF, checked by their content (not the declared type), kept only
  while documents are expected, under `uploads/`.
- **Retention** (`domain/retention.js`, job `conversationCleanup` every night): uploads deleted after 90 days;
  conversations abandoned before a quote or a referral deleted after 30 days with their events and customer record.
  Cases that reached a quote, a human or a policy are kept.
- **Duplicates** are detected per customer and message id.
- **The chat page** forgets a conversation untouched for 24 hours (shared computers); Hosting sends a
  Content-Security-Policy, `X-Frame-Options: DENY` and a Permissions-Policy.
- **Gemini and personal data**: use a **paid** Gemini API key (or Vertex AI) before real customers: on the free tier,
  Google may use the content (ID cards included) to improve its products. Check your CNDP (law 09-08) obligations.

## Underwriting (review queue)
In the web app, **Dossiers** lists the cases waiting for a person (referred by the rules, an advisor asked, a stuck
conversation) and recent cases. A case shows the customer's validated answers, the rules' recommendation with score,
reasons and premium breakdown, the documents with their checks, the contact and the audit trail.
- **Read** (`case:read`): every insurer role except the platform team. Opening a document photo gives a 5-minute link
  and writes `document_viewed` to the case's audit trail; photos are gone after the 90-day retention.
- **Decide** (`case:decide`): approve the proposed premium, approve another premium (above the insurer's
  `underwriterPremiumLimit`, only `underwriting_manager`), or reject. The customer is told in their chat. A
  conversation that stopped before the rules ran can only be rejected, or answered with a message.
- **Write to the customer** (`case:decide`): the message appears in their conversation (audit: length only).
- Opening photos needs the functions' service account (`<project-number>-compute@developer.gserviceaccount.com`) to
  hold **Service Account Token Creator** on itself (signed links).
- `tenant_admin` sees cases but does not decide (separation of duties): decisions need an underwriter role.

## Payment and policy
After "oui", demo insurers get a link to the **demo checkout** (`https://<project>.web.app/pay/...`, no money moves):
"Payer" signs the event a real provider would send and goes through the same webhook path. The amount must be exactly
the one asked; the policy is then numbered (`POL-<prefix>-<year>-<seq>`), its PDF stored under `tenants/{t}/policies/`
and sent in the chat (a 15-minute link). A redelivered or repeated payment never issues a second policy. Real insurers
have no provider yet: their customers get "we are preparing your contract".

One-time setup (`ENABLED_MODULES` contains `payment`):
1. The webhook secret, in Cloud Shell:
   `openssl rand -hex 32 | firebase functions:secrets:set PAYMENT_WEBHOOK_SECRET --data-file=- --project my-super-manager-app`
2. The policy PDF link (and "Voir la photo") need **Service Account Token Creator** for
   `<project-number>-compute@developer.gserviceaccount.com`.
3. `DEMO_PAYMENTS=true` and `DEMO_PAY_BASE_URL=https://<project>.web.app/pay` are in `.env.<project>`.
A real provider (CMI, Stripe...) is a PaymentGateway adapter in `src/modules/payment/infrastructure`, selected per
insurer in `gatewaySelection.js`, with its webhook pointed at the `paymentWebhook` function.

## Run the tests
`npm install && npm test` (no Firebase project or emulator needed: a strict Firestore double is used).

## Deploy
1. `firebase use <project>`; enable Firestore, Storage, Cloud Functions (Blaze plan).
2. Secrets (only those of the modules in `ENABLED_MODULES`): `GEMINI_API_KEY`, `PHONE_PEPPER`, `PAYMENT_WEBHOOK_SECRET`, `VERIFY_SECRET`, `WHATSAPP_SECRETS_KEY`
   (`PHONE_PEPPER` and `VERIFY_SECRET` are long random strings. Never change `PHONE_PEPPER` later or customers lose their active case. Changing `VERIFY_SECRET` invalidates every QR code already printed.)
3. Params (`.env.<project>` file): `FIRESTORE_DATABASE_ID`, `GEMINI_MODEL`, `DEMO_PAYMENTS=true`, `DEMO_PAY_BASE_URL=<demoPay URL>` and `VERIFY_BASE_URL=<verify URL>` (second deploy, once the URLs are known; without `VERIFY_BASE_URL` the PDF simply has no QR code).
4. `firebase deploy --only functions,firestore`
5. Seed a demo tenant: `npm run seed -- demo-insurer` (prints the web chat key).
6. WhatsApp: see "WhatsApp (whatsapp module)" below (one number per insurer, set from the staff app).
7. People and roles (see "Authentication and roles" below): make yourself platform admin with
   `node scripts/grant-platform-role.js <uid> platform_admin`, create the insurer's first admin with
   `node scripts/add-member.js demo-insurer <uid> tenant_admin <email>`, then invite everyone else from the dashboard.
8. Firestore TTL: the policies are in `firestore.indexes.json` (deployed with `--only firestore`): `expireAt` on
   `outbox` (7 days), `dedupe` (30 days), `rateLimits` (1 day), `demoPayments` and `demoPaymentKeys` (90 days),
   `alertCounters` (3 days). Firestore deletes expired documents within about a day.
9. Cloud Storage: the runtime service account needs "Service Account Token Creator" to sign URLs.

## Before real customer data
- Replace the demo payment adapter with the provider's (CMI, Stripe...) and per-tenant webhook secrets.
- Replace the Firestore policy admin with the insurer's system; keep idempotency on the case id.
- Set a retention policy for uploaded documents; turn on App Check for `underwriterDecision`.
- Test WhatsApp live with each provider. The WaSender adapters follow WaSender's API docs; the Cloud API adapter
  follows Meta's API as documented when it was written (not re-checked against Meta's site: check `WHATSAPP_GRAPH_VERSION`).
- Have a native speaker proofread the darija messages.

## WhatsApp (whatsapp module)
One WhatsApp number per insurer, on **WaSender** (a WhatsApp Web session: quick for demos, unofficial) or the
official **Meta WhatsApp Cloud API**. The platform team connects it in the staff app: *Assureur et règles* → *WhatsApp*.
1. Once, in Cloud Shell, the key that encrypts every insurer's provider keys in Firestore:
   `openssl rand -base64 32 | tr -d '\n' | firebase functions:secrets:set WHATSAPP_SECRETS_KEY --data-file=- --project my-super-manager-app`
   (never change it later: the stored provider keys would have to be entered again).
2. Add `whatsapp` to `ENABLED_MODULES` in `.env.<project>` and deploy: functions `whatsappWebhook` (messages in),
   `whatsappDelivery` (every minute: retries, held messages) and the `whatsapp` callable (settings).
3. In the staff app, for the insurer:
   - **WaSender, by QR code (no WaSender dashboard needed):** once for the whole platform, paste the WaSender
     *Personal Access Token* (WaSender → Settings → Personal Access Token; stored encrypted). Then for each insurer:
     displayed number, reason, *Connecter par QR code*, and scan the code with that number's phone (WhatsApp →
     Linked devices → Link a device). The server creates the session with our webhook (`messages.received`,
     `session.status`; groups ignored, account protection on, messages not logged at WaSender), keeps the session's
     keys encrypted and turns the channel on when the phone is linked. *Déconnecter le numéro* logs it out.
   - **WaSender, manual:** a session made in WaSender: its API key and webhook secret, and in WaSender the webhook
     URL (`https://europe-west1-<project>.cloudfunctions.net/whatsappWebhook/{tenantId}`), same secret.
   - **Meta:** WhatsApp → Configuration: callback URL, the verify token, subscribe to `messages`. Use a permanent
     (system user) access token, and get a re-engagement template approved (e.g. `reprise_conversation`).
4. *Envoyer un message test* checks the connection end to end.
5. **Reconnecting is the insurer's job, not yours:** the insurer's administrator (`tenant_admin`, permission
   `channel:manage`) sees the connection in *Assureur et règles* → *WhatsApp*, and a banner on every page when the
   number dropped out (phone logged out, session expired). *Reconnecter par QR code* shows a new code for the same
   session; they scan it with the number's phone and the channel is back, audited under their name. Choosing the
   provider, keys, the WaSender account token, changing the number or disconnecting stays with the platform team.

How it behaves:
- Keys are write-only: stored AES-256-GCM encrypted (bound to the insurer), shown only as `…1234`, every change
  audited with its reason in `tenants/{t}/adminEvents`. Webhooks are checked (WaSender shared secret, Meta
  `X-Hub-Signature-256` over the raw body) before anything is read.
- Replies go out right after each message; anything that fails is retried in order (a later message of a case waits),
  then marked `failed` after 8 attempts. Decisions and payment confirmations reach WhatsApp customers at once.
- Consecutive texts of a case are sent as one WhatsApp message. WaSender allows one message every 5 s with account
  protection (one a minute on a trial): short waits are waited out, longer ones go back to the delivery job.
- WaSender's `session.status` events update the connection shown in the panel (e.g. `logged_out`: scan again).
- Meta allows free-form messages only within 24 h of the customer's last message. After that, messages are `held`,
  the approved template invites the customer to reply (once), and the held messages go out first when they do.
  WaSender has no such window.

## Profiles (profile module)
Each staff member opens *Mon profil* from their photo (or initials) in the header. Everything is optional:
photo, display name, job title, phone, address (street, postal code, city, country), preferred language.
- **Who sees what:** colleagues of the same insurer (those who can see *Membres*) see the photo, name and job
  title; phone and address are visible only to the person. Platform staff see colleagues' views with a reason.
- **Photo:** cropped to a square and reduced to 256 px in the browser (which also removes the photo's metadata,
  such as its location), sent as JPEG, checked on the server by its real content (JPEG, PNG or WebP, at most
  150 KB), stored in `profiles/{uid}` (no client access).
- **Name:** also set as the sign-in account's display name.

## Alerts (alerts module)
E-mails, sent with **Resend** (resend.com), checked every 10 minutes by `alertsCheck`:
- an insurer's **WhatsApp number disconnected** for 10 minutes: to its active administrators and the platform team,
  again every 24 hours while it lasts, and once more when it is back;
- **WhatsApp messages undeliverable** after every retry: to the platform team, one e-mail per insurer;
- an **error spike** (30 errors or more logged in the last hour): to the platform team, then "back to normal".

Setup:
1. In Resend: verify your sending domain (DNS records) and create an API key. Until the domain is verified,
   `onboarding@resend.dev` only delivers to the e-mail of the Resend account itself.
2. In Cloud Shell: `firebase functions:secrets:set RESEND_API_KEY --project my-super-manager-app` (paste the key).
3. In `.env.<project>`: `ALERTS_FROM="Insurance Core <alertes@your-domain>"` and `STAFF_APP_URL=https://<project>.web.app`,
   then add `alerts` to `ENABLED_MODULES` and deploy (`alertsCheck`, and the `alerts` callable).
4. Staff app → *Plateforme* → *Alertes par e-mail*: the platform team's addresses (with a reason), *Envoyer un e-mail test*.
The insurers' administrators are e-mailed at the address of their account; nothing to set up for them.

## QR verification (verification module)
Each policy PDF carries a QR code (top right) and the printed link `https://<project>.web.app/v/{tenantId}/{policyNumber}/{code}`
(`VERIFY_BASE_URL`; Hosting forwards `/v/**` to the `verify` function). One-time setup:
`openssl rand -hex 32 | firebase functions:secrets:set VERIFY_SECRET --data-file=- --project my-super-manager-app`
(never change it later: every printed QR code would stop working). Policies issued before verification was on have no QR code.
- The `code` is an HMAC of tenant and policy number, so links cannot be guessed from sequential policy numbers.
- The page is public and read-only. It shows the insurer, policy number, **initials** of the holder, the plate,
  the plan and the period, with a state: valid, expired, not yet in force or cancelled (set `status: 'cancelled'`
  on the policy document to cancel). Never the full name, premium, contact details or documents.
- A wrong code, an unknown policy and a malformed link return the same "not found" page, and the code is checked
  before any database read. `?format=json` returns the same data for other systems, `?lang=en` switches language.
- It is a public endpoint: put Cloud Armor or a rate limit in front of it for production, and keep `maxInstances` low.

## Authentication and roles
Firebase Auth proves who someone is; the auth module (`src/modules/auth`) decides what they may do. Customers never sign in
(they are identified by WhatsApp number or web session); accounts are for staff only.

| Role | Scope | Can |
|---|---|---|
| `tenant_admin` | one insurer | manage people, see cases, policies and settings, reconnect the WhatsApp number (QR code). Cannot decide cases |
| `underwriter` | one insurer | decide referred cases up to the insurer's premium limit |
| `underwriting_manager` | one insurer | underwriter + decisions above the limit + rules and tariff changes |
| `auditor` | one insurer | read-only, including the audit trail |
| `platform_admin` | all insurers (your team) | manage access and configuration. **No case access** |

- **One person, several insurers:** roles are per insurer, stored in `tenants/{t}/members/{uid}`, so a
  consultant can be underwriter at A and auditor at B. Platform roles are a custom claim set only by
  `scripts/grant-platform-role.js`.
- **Live checks:** every call reads the member document, so disabling or removing someone applies
  immediately (sessions are also revoked). Staff need a verified email and, by default, MFA
  (needs Identity Platform; for early demos set the `REQUIRE_MFA` param to `false` and relax `mfaOk()` in `firestore.rules`).
- **Invitations:** the only way to get a role. The token is returned once to the inviter, only its hash is
  stored, and only the signed-in owner of the invited, verified email can redeem it (7 days, single use).
  Sending the invitation email is up to you (for example the Firebase "Trigger Email" extension).
- **Guards:** nobody changes their own role, the last active `tenant_admin` cannot be removed, nobody can
  grant a role they may not grant, platform staff must give a `reason` on every action (stored in the audit trail).
- **Audit:** every access change is an append-only event in `tenants/{t}/authEvents`, and each case decision
  records the reviewer's role.
- **Callables:** `members` (`myTenants`, `list`, `invite`, `accept`, `revokeInvitation`, `changeRole`,
  `setStatus`, `remove`) and `underwriterDecision`.
- **Read access for the dashboard** comes from `firestore.rules`, which mirrors the role lists in `src/modules/auth/domain/roles.js`.
  The rules are not covered by the automated tests (they need the Firestore emulator): test them there before production.

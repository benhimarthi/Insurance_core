import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { createFirebasePort, createCallable } from 'insurance-dashboard-auth/firebase';
import { createAuthClient, createTenantStore, createMembersApi, createReasonAsker, createInviteKeeper } from 'insurance-dashboard-auth';
import { DashboardProvider, ReasonDialog } from 'insurance-dashboard-auth/react';
import { firebaseConfig } from './firebaseConfig.js';
import { AppShell } from './AppShell.jsx';
import { createTenantsApi } from './tenantsApi.js';
import { createCasesApi } from './casesApi.js';
import { createWhatsAppApi } from './whatsappApi.js';
import { createAlertsApi } from './alertsApi.js';
import { createProfileApi } from './profileApi.js';
import { createImportApi } from './importApi.js';
import { createDiscussionApi } from './discussionApi.js';
import { QrCode } from './QrCode.jsx';
import { createPlatformReads } from './platformReads.js';
import { PlatformReadsProvider } from './PlatformReadGate.jsx';
import './styles.css';

// Composition root of the web app: the only place that knows Firebase and wires the dashboard core.
const lang = import.meta.env.VITE_LANG === 'en' ? 'en' : 'fr';
const requireMfa = import.meta.env.VITE_REQUIRE_MFA !== 'false';

const app = initializeApp(firebaseConfig);
const client = createAuthClient({ port: createFirebasePort({ auth: getAuth(app) }), requireMfa });
const asker = createReasonAsker();
let store;
const call = createCallable({ app });
const getContext = () => { const c = store.getActive(); return c && { tenantId: c.tenantId, access: c.access, platformOnly: c.platformOnly || [] }; };
// Platform staff: one reason per insurer per session covers every READ (members list, rules, WhatsApp);
// each change still asks its own note. The pages ask only when the person clicks (PlatformReadGate).
const reads = createPlatformReads({
  ask: (action) => asker.ask(action),
  getUid: () => { const s = client.getState(); return s.user && s.user.uid; },
  storage: (() => { try { return window.sessionStorage; } catch { return null; } })(),
});
const readReason = () => { const c = getContext(); return c ? reads.reasonFor(c.tenantId) : asker.ask('read'); };
const MEMBER_READS = new Set(['list']);
const api = createMembersApi({
  call,
  askReason: (action) => (MEMBER_READS.has(action) ? readReason() : asker.ask(action)),
  getContext,
  lang,
});
const tenantsApi = createTenantsApi({ call, askReason: readReason, getContext }); // reads only: writes carry their note
const casesApi = createCasesApi({ call });
const whatsappApi = createWhatsAppApi({ call, askReason: readReason, getContext }); // idem
const alertsApi = createAlertsApi({ call });
const profileApi = createProfileApi({ call, readReason, getActive: () => store.getActive() });
const importApi = createImportApi({ call, readReason: () => readReason(), getContext });
const discussionApi = createDiscussionApi({ call });
store = createTenantStore({ api, storage: window.localStorage });
const keeper = createInviteKeeper({ win: window });
keeper.capture(); // reads an invitation link (#t=...&i=...&k=...) and removes the token from the address bar

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <DashboardProvider client={client} store={store} api={api} keeper={keeper}>
      <PlatformReadsProvider reads={reads}>
      <AppShell lang={lang} renderQr={(url) => <QrCode value={url} />} tenantsApi={tenantsApi} casesApi={casesApi} whatsappApi={whatsappApi} alertsApi={alertsApi} profileApi={profileApi} importApi={importApi} discussionApi={discussionApi} />
      </PlatformReadsProvider>
      <ReasonDialog asker={asker} lang={lang} />
    </DashboardProvider>
  </StrictMode>,
);

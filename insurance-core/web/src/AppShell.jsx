import { useEffect, useRef, useState } from 'react';
import { RequireAuth, TenantGate, TenantSwitcher, useAuth, useTenants } from 'insurance-dashboard-auth/react';
import { t as dashText } from 'insurance-dashboard-auth';
import { texts } from './texts.js';
import { MembersPage } from './MembersPage.jsx';
import { SettingsPage } from './SettingsPage.jsx';
import { PlatformPage } from './PlatformPage.jsx';
import { CasesPage } from './CasesPage.jsx';
import { HomePage } from './HomePage.jsx';
import { WhatsAppAlert } from './WhatsAppAdminCard.jsx';
import { PlatformReadGate } from './PlatformReadGate.jsx';
import { ProfilePage } from './ProfilePage.jsx';
import { Avatar } from './Avatar.jsx';
import { profileText } from './profileText.js';

/**
 * Login gate, header (insurer switcher, pages, sign-out) and the pages. The platform page sits
 * outside the insurer gate: the platform team must be able to create the very first insurer.
 */
export function AppShell({ lang, renderQr, tenantsApi, casesApi, whatsappApi = null, alertsApi = null, profileApi = null, importApi = null, discussionApi = null }) {
  return (
    <RequireAuth lang={lang} renderQr={renderQr}>
      <Pages lang={lang} tenantsApi={tenantsApi} casesApi={casesApi} whatsappApi={whatsappApi} alertsApi={alertsApi} profileApi={profileApi} importApi={importApi} discussionApi={discussionApi} />
    </RequireAuth>
  );
}

/** Line icons of the bottom navigation (decorative: the tab label is the accessible name). */
const ICONS = {
  home: <path d="M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10" />,
  cases: <path d="M4 5h16v11H9l-5 4z" />,
  members: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.6a3.5 3.5 0 010 6.8M18 14.8c1.8.7 3 2.5 3.5 5.2" /></>,
  settings: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
  platform: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
};

function TabIcon({ id }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[id]}
    </svg>
  );
}

function Pages({ lang, tenantsApi, casesApi, whatsappApi, alertsApi, profileApi, importApi, discussionApi }) {
  const x = texts(lang).nav;
  const short = texts(lang).navShort || {};
  const auth = useAuth();
  const { can, select, choices } = useTenants();
  // #case={tenantId}/{caseId}: the link of a mention e-mail. Read once, then removed from the address bar.
  const [openCase] = useState(() => {
    const m = /^#case=([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(window.location.hash || '');
    if (!m) return null;
    try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch { /* old browsers: the hash stays */ }
    return { tenantId: m[1], caseId: m[2] };
  });
  const [page, setPage] = useState(openCase ? 'cases' : null); // null: the first tab the person may use
  // the insurers load after sign-in: switch to the link's insurer as soon as it is in the list
  const linkDone = useRef(!openCase);
  useEffect(() => {
    if (linkDone.current || !(choices || []).some((c) => c.tenantId === openCase.tenantId)) return;
    linkDone.current = true;
    try { select(openCase.tenantId); } catch { /* not a member of that insurer */ }
  }, [choices]); // eslint-disable-line react-hooks/exhaustive-deps
  const [me, setMe] = useState(null);      // the signed-in person's profile (header avatar, profile page)
  const uid = auth.user && auth.user.uid;
  useEffect(() => {
    let live = true;
    setMe(null);
    if (profileApi && uid) profileApi.me().then((p) => { if (live) setMe(p); }, () => {}); // profiles not deployed: no avatar
    return () => { live = false; };
  }, [profileApi, uid]);
  const tabs = [
    { id: 'home', label: x.home, show: true }, // every role: it only shows what the role may already see
    { id: 'cases', label: x.cases, show: can('case:read') },
    { id: 'members', label: x.members, show: can('members:read') },
    { id: 'settings', label: x.settings, show: can('config:read') },
    { id: 'platform', label: x.platform, show: !!auth.platformRole },
  ].filter((tab) => tab.show);
  const current = page === 'profile' && profileApi ? 'profile' : tabs.some((tab) => tab.id === page) ? page : (tabs[0] && tabs[0].id) || 'members';
  const myName = (me && me.displayName) || (auth.user && auth.user.displayName) || null;

  return (
    <>
      <header className="dash-header">
        <span className="brand">ASSURER AUTO</span>
        {!profileApi && <TenantSwitcher lang={lang} />}{/* with profiles: in Mon profil */}
        <nav className="tabs" aria-label="Pages">
          {tabs.map((tab) => (
            <button key={tab.id} type="button" className={tab.id === current ? 'active' : ''} aria-current={tab.id === current ? 'page' : undefined} aria-label={tab.label} onClick={() => setPage(tab.id)}>
              <TabIcon id={tab.id} />
              <span className="tab-label" aria-hidden="true">{tab.label}</span>
              <span className="tab-label short" aria-hidden="true">{short[tab.id] || tab.label}</span>
            </button>
          ))}
        </nav>
        {profileApi && (
          <button type="button" className={`me${myName ? '' : ' photo-only'}${current === 'profile' ? ' active' : ''}`} onClick={() => setPage('profile')} aria-label={profileText(lang).open} title={profileText(lang).open}>
            <Avatar photo={me && me.photo} name={myName} email={auth.user && auth.user.email} size={36} />
            {myName && <span className="me-name">{myName}</span>}
          </button>
        )}
        {!profileApi && <button type="button" className="signout" onClick={() => auth.signOut()}>{dashText(lang).signOut}</button>}{/* with profiles: in Mon profil */}
      </header>
      <WhatsAppAlert api={whatsappApi} lang={lang} refreshKey={current} onOpen={() => setPage('settings')} />
      {current === 'profile'
        ? <ProfilePage api={profileApi} lang={lang} me={me} onChange={setMe} email={auth.user && auth.user.email} signOutLabel={dashText(lang).signOut} onSignOut={() => auth.signOut()} />
        : current === 'home'
        ? (auth.platformRole
          // the platform team may have no insurer yet: its home must not wait for one
          ? <HomePage api={casesApi} lang={lang} tabs={tabs} onOpen={setPage} />
          : <TenantGate lang={lang}><HomePage api={casesApi} lang={lang} tabs={tabs} onOpen={setPage} /></TenantGate>)
        : current === 'platform'
        ? <PlatformPage api={tenantsApi} alertsApi={alertsApi} lang={lang} onCreated={(id) => { try { select(id); } catch { /* not in the list yet */ } setPage('settings'); }} />
        : (
          <TenantGate lang={lang}>
            {current === 'settings' ? <PlatformReadGate permission="config:read" lang={lang}><SettingsPage api={tenantsApi} whatsappApi={whatsappApi} importApi={importApi} lang={lang} /></PlatformReadGate>
              : current === 'cases' ? <CasesPage api={casesApi} discussionApi={discussionApi} openCase={openCase} lang={lang} />
                : <PlatformReadGate permission="members:read" lang={lang}><MembersPage lang={lang} profileApi={profileApi} /></PlatformReadGate>}
          </TenantGate>
        )}
    </>
  );
}

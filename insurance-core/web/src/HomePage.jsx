import { useEffect, useState } from 'react';
import { useTenants } from 'insurance-dashboard-auth/react';
import { roleLabel } from 'insurance-dashboard-auth';
import { texts } from './texts.js';
import { casesText } from './casesText.js';
import { caseErrorText } from './casesApi.js';

const money = (n, cur, lang) => (n == null ? '' : `${new Intl.NumberFormat(lang === 'en' ? 'en' : 'fr-FR').format(n)} ${cur || ''}`.trim());
const shortId = (id) => (id ? id.slice(0, 8) : '');

/**
 * Home page, open to every role. It only shows what the person may already see elsewhere:
 * case figures need `case:read` (so never for the platform team), everything else is shortcuts
 * to the tabs this person has.
 */
export function HomePage({ api, lang, tabs, onOpen }) {
  const x = texts(lang).home;
  const cx = casesText(lang);
  const { active, can } = useTenants();
  const tenantId = active && active.tenantId;
  const seesCases = !!tenantId && can('case:read');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!seesCases) { setData(null); return undefined; }
    let alive = true;
    setData(null); setError(null);
    Promise.all([api.list(tenantId, 'waiting'), api.list(tenantId, 'recent')])
      .then(([w, r]) => { if (alive) setData({ waiting: w.cases || [], recent: r.cases || [] }); })
      .catch((err) => { if (alive) { setError(err); setData({ waiting: [], recent: [] }); } });
    return () => { alive = false; };
  }, [api, tenantId, seesCases]);

  const count = (statuses) => (data ? data.recent.filter((c) => statuses.includes(c.status)).length : '…');
  const stats = [
    { label: x.toDecide, value: data ? data.waiting.length : '…', wait: true },
    { label: x.inProgress, value: count(['collecting', 'needs_info', 'quoted']) },
    { label: x.awaitingPayment, value: count(['awaiting_payment', 'approved', 'adjusted']) },
    { label: x.issued, value: count(['issued']) },
  ];
  const shortcuts = tabs.filter((tab) => tab.id !== 'home');

  return (
    <main className="home">
      <div className="home-hello">
        <h1>{x.hello}</h1>
        <p className="muted">{active ? `${active.name} · ${roleLabel(lang, active.role)}` : x.noInsurer}</p>
      </div>

      {seesCases && (
        <>
          {error && <p role="alert" className="dash-error">{caseErrorText(error, lang)}</p>}
          <section className="home-stats" aria-label={x.figures}>
            {stats.map((s) => (
              <div key={s.label} className={`stat ${s.wait ? 'wait' : ''}`}>
                <span className="stat-label">{s.label}</span>
                <span className="stat-value">{s.value}</span>
              </div>
            ))}
          </section>
          <p className="muted small">{x.recentNote}</p>
        </>
      )}

      <div className="home-grid">
        {seesCases && (
          <section className="card decision-list" aria-labelledby="home-waiting">
            <h2 id="home-waiting">{x.waitingTitle}</h2>
            {data === null && <p className="muted">…</p>}
            {data && data.waiting.length === 0 && <p className="muted">{cx.emptyWaiting}</p>}
            {data && data.waiting.length > 0 && (
              <ul className="home-list">
                {data.waiting.slice(0, 4).map((c) => (
                  <li key={c.caseId}>
                    <span className="home-list-main">
                      <strong>{c.waitingBecause ? (cx.why[c.waitingBecause] || c.waitingBecause) : (cx.status[c.status] || c.status)}</strong>
                      <span className="muted small">{shortId(c.caseId)} · {cx.channel[c.channel] || c.channel}</span>
                    </span>
                    <span className="small">{money(c.proposedPremium, c.currency, lang)}</span>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="primary" onClick={() => onOpen('cases')}>{x.openCases}</button>
          </section>
        )}

        <section className="card" aria-labelledby="home-shortcuts">
          <h2 id="home-shortcuts">{x.shortcuts}</h2>
          {!seesCases && active && active.access === 'platform' && <p className="muted">{x.platformNote}</p>}
          <ul className="home-links">
            {shortcuts.map((tab) => (
              <li key={tab.id}>
                <button type="button" onClick={() => onOpen(tab.id)}>
                  <span className="home-link-title">{tab.label}</span>
                  <span className="muted small">{x.about[tab.id]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

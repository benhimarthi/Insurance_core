import { useCallback, useEffect, useState } from 'react';
import { useAuth, useTenants } from 'insurance-dashboard-auth/react';
import { texts } from './texts.js';
import { messageOf, reasonOf } from './tenantsApi.js';
import { RulesEditor } from './RulesEditor.jsx';
import { WhatsAppPanel } from './WhatsAppPanel.jsx';
import { WhatsAppAdminCard } from './WhatsAppAdminCard.jsx';
import { PlatformReadGate } from './PlatformReadGate.jsx';
import { ImportCard } from './ImportCard.jsx';

/** The active insurer: its identity (managed by the platform team) and its rules. */
export function SettingsPage({ api, whatsappApi = null, importApi = null, lang }) {
  const x = texts(lang).settings;
  const common = texts(lang).common;
  const { active, can } = useTenants();
  const { platformRole } = useAuth();
  const tenantId = active && active.tenantId;
  const [state, setState] = useState({ status: 'loading' });

  const load = useCallback(async () => {
    if (!tenantId) return;
    setState({ status: 'loading' });
    try { setState({ status: 'ready', ...(await api.get(tenantId)) }); } catch (err) {
      setState(reasonOf(err) === 'TENANT_NOT_FOUND' ? { status: 'missing' } : { status: 'error', error: err });
    }
  }, [api, tenantId]);
  useEffect(() => { load(); }, [load]);

  if (!tenantId) return null;
  if (state.status === 'loading') return <p className="muted">{common.loading}</p>;
  if (state.status === 'error') return <p role="alert" className="dash-error">{messageOf(state.error, lang)}</p>;
  if (state.status === 'missing') {
    return (
      <section className="card">
        <h1>{active.name}</h1>
        <p>{x.notFound}</p>
        <p className="muted">{platformRole ? x.notFoundPlatform : x.notFoundOther}</p>
      </section>
    );
  }

  const { tenant, rules, products } = state;
  return (
    <main className="settings">
      <section className="card">
        <h1>
          {tenant.name}{' '}
          <span className={`badge ${tenant.status === 'active' ? '' : 'warn'}`}>{x.status[tenant.status] || tenant.status}</span>
          {tenant.demo && <span className="badge">{x.demo}</span>}
        </h1>
        <p className="muted">{x.id}: <code>{tenant.tenantId}</code></p>
        {can('tenants:manage') && <ManageTenant api={api} tenant={tenant} lang={lang} onChanged={load} />}
      </section>
      {whatsappApi && can('tenants:manage') && <PlatformReadGate permission="tenants:manage" lang={lang}><WhatsAppPanel key={tenantId} api={whatsappApi} tenantId={tenantId} lang={lang} /></PlatformReadGate>}
      {whatsappApi && !can('tenants:manage') && can('channel:manage') && <WhatsAppAdminCard key={tenantId} api={whatsappApi} tenantId={tenantId} lang={lang} />}
      <ProductRules api={api} importApi={importApi} can={can} tenantId={tenantId} products={products || [{ line: 'motor', active: true, revision: rules.revision }]} canWrite={can('config:write')} lang={lang} onSaved={load} />
    </main>
  );
}

/**
 * The rules of each product the insurer sells (car, home), one tab per product the platform offers.
 * A product not sold yet opens on the platform's starting rules; saving them starts selling it.
 */
function ProductRules({ api, importApi, can, tenantId, products, canWrite, lang, onSaved }) {
  const x = texts(lang).rules;
  const common = texts(lang).common;
  const [line, setLine] = useState(() => {
    let saved = null;
    try { saved = window.localStorage.getItem('rules.line'); } catch { /* private mode */ }
    return products.some((p) => p.line === saved) ? saved : products[0].line;
  });
  const choose = (l) => { setLine(l); try { window.localStorage.setItem('rules.line', l); } catch { /* private mode */ } };
  const [rules, setRules] = useState(null);
  const [error, setError] = useState(null);
  const current = products.find((p) => p.line === line) || products[0];

  useEffect(() => {
    let live = true;
    setRules(null); setError(null);
    api.getRules(tenantId, line).then((r) => { if (live) setRules(r); }, (err) => { if (live) setError(err); });
    return () => { live = false; };
  }, [api, tenantId, line, current.revision]);

  const nameOf = (p) => (p.name ? p.name[lang] || p.name.fr : p.line);
  return (
    <>
      {products.length > 1 && (
        <div className="view-switch products" role="tablist" aria-label={x.products}>
          {products.map((p) => (
            <button key={p.line} type="button" role="tab" aria-selected={p.line === line} className={p.line === line ? 'active' : ''} onClick={() => choose(p.line)}>
              {nameOf(p)}{!p.active && <span className="badge">{x.notSoldBadge}</span>}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="dash-error">{messageOf(error, lang)}</p>}
      {!error && !rules && <p className="muted">{common.loading}</p>}
      {rules && importApi && <ImportCard key={`imp:${tenantId}:${line}`} api={importApi} tenantId={tenantId} line={line} live={rules} can={can} lang={lang} onPublished={onSaved} />}
      {rules && <RulesEditor key={`${tenantId}:${line}:${rules.revision}`} api={api} tenantId={tenantId} rules={rules} canWrite={canWrite} lang={lang} onSaved={onSaved} />}
    </>
  );
}

/** Platform team: rename, demo flag, suspend/reactivate, new web chat key. Every change carries a note. */
function ManageTenant({ api, tenant, lang, onChanged }) {
  const x = texts(lang).settings;
  const common = texts(lang).common;
  const [name, setName] = useState(tenant.name);
  const [demo, setDemo] = useState(tenant.demo);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [key, setKey] = useState(null);
  const ready = note.trim().length >= 5 && !busy;

  const run = (fn) => async () => {
    setBusy(true); setError(null);
    try { await fn(); setNote(''); await onChanged(); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const saveInfo = run(() => api.update(tenant.tenantId, {
    name: name !== tenant.name ? name : undefined, demo: demo !== tenant.demo ? demo : undefined, reason: note,
  }));
  const toggleStatus = run(async () => {
    if (tenant.status === 'active' && !window.confirm(x.suspendConfirm)) throw Object.assign(new Error('REASON_CANCELLED'), { silent: true });
    await api.setStatus(tenant.tenantId, { status: tenant.status === 'active' ? 'suspended' : 'active', reason: note });
  });
  const rotate = async () => {
    setBusy(true); setError(null);
    try { setKey((await api.rotateWebchatKey(tenant.tenantId, { reason: note })).webchatKey); setNote(''); } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <details className="manage">
      <summary>{x.manage}</summary>
      <label>{x.name}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
      <label className="check"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> {x.isDemo}</label>
      <label>{common.note}<input value={note} onChange={(e) => setNote(e.target.value)} placeholder={common.notePh} maxLength={500} /></label>
      <div className="toolbar">
        <button type="button" onClick={saveInfo} disabled={!ready || (name === tenant.name && demo === tenant.demo)}>{x.saveInfo}</button>
        <button type="button" onClick={toggleStatus} disabled={!ready}>{tenant.status === 'active' ? x.suspend : x.reactivate}</button>
        <button type="button" onClick={rotate} disabled={!ready}>{x.rotate}</button>
      </div>
      {error && !error.silent && <p role="alert" className="dash-error">{messageOf(error, lang)}</p>}
      {key && <p className="secret">{x.keyShown}<br /><code>{key}</code></p>}
    </details>
  );
}

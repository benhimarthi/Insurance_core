import { useCallback, useEffect, useRef, useState } from 'react';
import { QrCode } from './QrCode.jsx';
import { whatsappText } from './whatsappText.js';
import { messageOf, reasonOf } from './tenantsApi.js';

const blank = (view) => ({
  provider: (view && view.provider) || 'wasender',
  enabled: view ? !!view.enabled : true,
  displayNumber: (view && view.displayNumber) || '',
  phoneNumberId: (view && view.phoneNumberId) || '',
  templateName: (view && view.template && view.template.name) || '',
  templateLanguage: (view && view.template && view.template.language) || 'fr',
});

/** Platform team: connect the insurer's WhatsApp number (provider, keys, webhook URL, test). */
export function WhatsAppPanel({ api, tenantId, lang }) {
  const x = whatsappText(lang);
  const [view, setView] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | missing | error
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState(blank(null));
  const [keys, setKeys] = useState({});
  const [note, setNote] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null); // { kind: 'ok' | 'error', text, list? }
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const v = await api.get(tenantId);
      setView(v); setForm(blank(v.configured ? v : null)); setKeys({}); setState('ready');
    } catch (err) {
      const code = String((err && err.code) || '').replace(/^functions\//, '');
      const ours = /^[A-Z_]+$/.test(reasonOf(err)); // our own reasons (TENANT_NOT_FOUND...) mean the function answered
      if (!ours && (code === 'not-found' || code === 'internal')) { setState('missing'); return; } // the function is not deployed
      setLoadError(err); setState('error');
    }
  }, [api, tenantId]);
  useEffect(() => { load(); }, [load]);

  if (state === 'loading') return <section className="card"><h2>{x.title}</h2><p className="muted">{x.loading}</p></section>;
  if (state === 'missing') return <section className="card"><h2>{x.title}</h2><p className="muted">{x.notDeployed}</p></section>;
  if (state === 'error') return <section className="card"><h2>{x.title}</h2><p role="alert" className="dash-error">{messageOf(loadError, lang)}</p></section>;

  const provider = view.providers.find((p) => p.id === form.provider) || view.providers[0];
  const sameProvider = view.configured && view.provider === form.provider;
  const hint = (k) => (sameProvider && view.credentialHints && view.credentialHints[k]) || null;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const ready = note.trim().length >= 5 && !busy;

  function showError(err) {
    const reason = reasonOf(err);
    const own = x.errors[reason];
    if (reason === 'WHATSAPP_INVALID' && err.details && err.details.errors) {
      setFeedback({ kind: 'error', text: own, list: err.details.errors.map((e) => `${x.paths[e.path] || x.keys[e.path.replace('credentials.', '')] || e.path} : ${e.message}`) });
    } else if (reason === 'WHATSAPP_PROVIDER_ERROR') {
      setFeedback({ kind: 'error', text: `${own} ${(err.details && err.details.providerError) || ''}` });
    } else if (reason === 'WHATSAPP_SEND_FAILED') {
      setFeedback({ kind: 'error', text: err.details && err.details.windowClosed ? x.testWindow : `${own} ${(err.details && err.details.providerError) || ''}` });
    } else {
      setFeedback({ kind: 'error', text: own || messageOf(err, lang) });
    }
  }
  const run = (fn) => async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setBusy(true); setFeedback(null);
    try { await fn(); } catch (err) { showError(err); } finally { setBusy(false); }
  };

  const save = run(async () => {
    const credentials = Object.fromEntries(Object.entries(keys).filter(([k, v]) => provider.credentials.includes(k) && v.trim() !== '').map(([k, v]) => [k, v.trim()]));
    const settings = { provider: form.provider, enabled: form.enabled, displayNumber: form.displayNumber.trim() || null };
    if (form.provider === 'cloud_api') {
      settings.phoneNumberId = form.phoneNumberId.trim();
      settings.template = form.templateName.trim() ? { name: form.templateName.trim(), language: form.templateLanguage.trim() } : null;
    }
    const v = await api.configure(tenantId, { settings, credentials, reason: note.trim() });
    setView(v); setForm(blank(v)); setKeys({}); setNote('');
    setFeedback({ kind: 'ok', text: x.saved });
  });
  const toggle = run(async () => {
    const v = await api.setEnabled(tenantId, { enabled: !view.enabled, reason: note.trim() });
    setView(v); setForm(blank(v)); setNote('');
  });
  const test = run(async () => {
    await api.sendTest(tenantId, { to: testTo.trim(), reason: note.trim() || 'message test WhatsApp' });
    setFeedback({ kind: 'ok', text: x.testOk });
  });
  const copy = async () => {
    try { await navigator.clipboard.writeText(view.webhookUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* the URL stays selectable */ }
  };

  const status = !view.configured ? x.state.none : view.enabled ? x.state.on : x.state.off;
  return (
    <section className="card whatsapp">
      <h2>
        {x.title}{' '}
        <span className={`badge ${view.configured && view.enabled ? '' : 'warn'}`}>{status}</span>
        {view.configured && <span className="muted small"> · {view.providers.find((p) => p.id === view.provider)?.label}{view.displayNumber ? ` · ${view.displayNumber}` : ''}{view.connection ? ` · ${x.qr.state[view.connection] || view.connection}` : ''}</span>}
      </h2>
      <p className="muted">{x.intro}</p>

      <form onSubmit={save}>
        <label>{x.provider}
          <select value={form.provider} onChange={set('provider')}>
            {view.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label>{x.displayNumber}<input value={form.displayNumber} onChange={set('displayNumber')} placeholder="+212600000000" inputMode="tel" autoComplete="off" /></label>
        {form.provider === 'cloud_api' && (
          <>
            <label>{x.phoneNumberId}<input value={form.phoneNumberId} onChange={set('phoneNumberId')} inputMode="numeric" autoComplete="off" /></label>
            <label>{x.templateName}<input value={form.templateName} onChange={set('templateName')} placeholder="reprise_conversation" autoComplete="off" /></label>
            <label>{x.templateLanguage}<input value={form.templateLanguage} onChange={set('templateLanguage')} autoComplete="off" /></label>
            <p className="muted small">{x.templateHelp}</p>
          </>
        )}
        {form.provider === 'wasender' && (
          <WaSenderLink api={api} tenantId={tenantId} view={view} displayNumber={form.displayNumber.trim()} note={note} lang={lang}
            onView={setView} onError={showError} onOk={(text) => setFeedback({ kind: 'ok', text })} onFail={(text) => setFeedback({ kind: 'error', text })} />
        )}
        <Keys open={form.provider !== 'wasender'} summary={x.qr.manual}>
          {provider.credentials.map((k) => (
            <label key={`${form.provider}:${k}`}>{x.keys[k] || k}
              <input type="password" value={keys[k] || ''} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })}
                placeholder={hint(k) ? x.kept(hint(k)) : ''} autoComplete="new-password" spellCheck={false} />
            </label>
          ))}
        </Keys>
        <label className="check"><input type="checkbox" checked={form.enabled} onChange={set('enabled')} /> {x.enabled}</label>
        <label>{x.note}<input value={note} onChange={(e) => setNote(e.target.value)} placeholder={x.notePh} maxLength={500} /></label>
        <div className="toolbar">
          <button type="submit" disabled={!ready}>{x.save}</button>
          {view.configured && <button type="button" onClick={toggle} disabled={!ready}>{view.enabled ? x.disable : x.enable}</button>}
        </div>
      </form>

      {feedback && (
        <div className={`feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          <p>{feedback.text}</p>
          {feedback.list && <ul>{feedback.list.map((t) => <li key={t}>{t}</li>)}</ul>}
        </div>
      )}

      {view.webhookUrl && (
        <div className="secret">
          <p className="muted">{x.webhook}</p>
          <code>{view.webhookUrl}</code> <button type="button" onClick={copy}>{copied ? x.copied : x.copy}</button>
          <p className="muted small">{x.howTo[form.provider]}</p>
        </div>
      )}

      {view.configured && (
        <form className="wa-test" onSubmit={test}>
          <h3>{x.test}</h3>
          <label>{x.testTo}<input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="+212600000000" inputMode="tel" autoComplete="off" /></label>
          <button type="submit" disabled={busy || testTo.trim().length < 8}>{x.testSend}</button>
        </form>
      )}
    </section>
  );
}

/** Manual keys: always open for the Cloud API, folded for WaSender (the QR code fills them). */
function Keys({ open, summary, children }) {
  if (open) return children;
  return <details className="wa-manual"><summary>{summary}</summary>{children}</details>;
}

const POLL_MS = 4000;
const POLL_LIMIT_MS = 3 * 60 * 1000;

/**
 * The QR linking loop shared by the platform panel and the insurer admin's card: start() returns the
 * first QR code, then poll() is called every few seconds until the phone is linked (or 3 minutes pass).
 */
export function useQrLink({ start, poll, onView, onDone, onFail, onError }) {
  const [qr, setQr] = useState(null); // { code, status } while linking
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const started = useRef(0);
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => stop, []);

  async function tick() {
    try {
      const r = await poll();
      onView(r.view);
      if (r.status === 'connected') { stop(); setQr(null); onDone(); return; }
      if (Date.now() - started.current > POLL_LIMIT_MS) { stop(); setQr(null); onFail(); return; }
      setQr((q) => ({ code: r.qrCode || (q && q.code), status: r.status }));
      timer.current = setTimeout(tick, POLL_MS);
    } catch (err) { stop(); setQr(null); onError(err); }
  }

  async function begin() {
    setBusy(true);
    try {
      const r = await start();
      onView(r.view);
      if (r.status === 'connected') { onDone(); return; }
      setQr({ code: r.qrCode, status: r.status });
      started.current = Date.now();
      stop(); timer.current = setTimeout(tick, POLL_MS);
    } catch (err) { onError(err); } finally { setBusy(false); }
  }
  return { qr, busy, begin, cancel: () => { stop(); setQr(null); } };
}

/** The QR code and the steps to follow while linking. */
export function QrBox({ qr, lang, onCancel }) {
  const x = whatsappText(lang).qr;
  return (
    <div className="wa-qr" aria-live="polite">
      {qr.code ? <QrCode value={qr.code} /> : null}
      <div>
        <p>{x.steps}</p>
        <p className="muted small">{qr.status === 'connecting' ? x.connecting : x.waiting}</p>
        <button type="button" onClick={onCancel}>{x.cancel}</button>
      </div>
    </div>
  );
}

/**
 * WaSender: the platform's account token (once), then "Connecter par QR code": the server creates the
 * session with our webhook, the QR code is drawn here, and the panel polls until the phone is linked.
 */
function WaSenderLink({ api, tenantId, view, displayNumber, note, lang, onView, onError, onOk, onFail }) {
  const x = whatsappText(lang).qr;
  const account = (view.linking && view.linking.wasender) || {};
  const [token, setToken] = useState('');
  const [editToken, setEditToken] = useState(!account.accountConfigured);
  const [saving, setSaving] = useState(false);
  const link = useQrLink({
    start: () => api.startLink(tenantId, { displayNumber, reason: note.trim() }),
    poll: () => api.linkStatus(tenantId),
    onView, onError, onDone: () => onOk(x.connected), onFail: () => onFail(x.timeout),
  });
  const busy = saving || link.busy;
  const ready = note.trim().length >= 5 && !busy;
  const connected = view.provider === 'wasender' && view.connection === 'connected' && view.enabled;

  async function saveToken() {
    setSaving(true);
    try { onView(await api.saveAccountToken(tenantId, { token: token.trim(), reason: note.trim() })); setToken(''); setEditToken(false); onOk(x.accountSaved); } catch (err) { onError(err); } finally { setSaving(false); }
  }

  async function unlink() {
    if (!window.confirm(x.unlinkConfirm)) return;
    setSaving(true);
    try { onView(await api.unlink(tenantId, { reason: note.trim() })); } catch (err) { onError(err); } finally { setSaving(false); }
  }

  return (
    <fieldset className="wa-link">
      <legend>{x.title}</legend>
      {account.accountConfigured && !editToken
        ? <p className="muted small">{x.accountSet(account.accountHint)} <button type="button" className="link" onClick={() => setEditToken(true)}>{x.accountChange}</button></p>
        : (
          <div className="wa-token">
            <label>{x.account}<input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" spellCheck={false} /></label>
            <button type="button" onClick={saveToken} disabled={!ready || token.trim().length < 16}>{x.accountSave}</button>
          </div>
        )}
      {account.accountConfigured && !link.qr && (
        <>
          {!connected && <p className="muted small">{x.needNumber}</p>}
          <div className="toolbar">
            <button type="button" onClick={link.begin} disabled={!ready || displayNumber.length < 8}>{view.linked ? x.again : x.start}</button>
            {view.linked && <button type="button" onClick={unlink} disabled={!ready}>{x.unlink}</button>}
          </div>
        </>
      )}
      {link.qr && <QrBox qr={link.qr} lang={lang} onCancel={link.cancel} />}
    </fieldset>
  );
}

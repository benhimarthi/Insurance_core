import { useCallback, useEffect, useState } from 'react';
import { useTenants } from 'insurance-dashboard-auth/react';
import { whatsappText } from './whatsappText.js';
import { messageOf, reasonOf } from './tenantsApi.js';
import { useQrLink, QrBox } from './WhatsAppPanel.jsx';

const notDeployed = (err) => {
  const code = String((err && err.code) || '').replace(/^functions\//, '');
  return !/^[A-Z_]+$/.test(reasonOf(err)) && (code === 'not-found' || code === 'internal');
};
const isDown = (s) => !!(s && s.linked && s.enabled && s.connection && !['connected', 'connecting'].includes(s.connection));

/**
 * The insurer's admin (channel:manage): is our WhatsApp number connected? If it dropped out, they
 * reconnect it themselves by scanning a QR code; everything else stays with the platform team.
 */
export function WhatsAppAdminCard({ api, tenantId, lang }) {
  const x = whatsappText(lang);
  const a = x.admin;
  const [s, setS] = useState(null);
  const [state, setState] = useState('loading');
  const [feedback, setFeedback] = useState(null);
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setS(await api.status(tenantId)); setState('ready'); } catch (err) { setState(notDeployed(err) ? 'missing' : 'error'); setFeedback({ kind: 'error', text: messageOf(err, lang) }); }
  }, [api, tenantId, lang]);
  useEffect(() => { load(); }, [load]);

  const errorText = (err) => {
    const r = reasonOf(err);
    if (r === 'WHATSAPP_PROVIDER_ERROR' || r === 'WHATSAPP_SEND_FAILED') return `${x.errors[r]} ${(err.details && err.details.providerError) || ''}`;
    return x.errors[r] || messageOf(err, lang);
  };
  const link = useQrLink({
    start: () => api.reconnect(tenantId),
    poll: () => api.linkStatus(tenantId),
    onView: (v) => v && setS(v),
    onDone: () => setFeedback({ kind: 'ok', text: x.qr.connected }),
    onFail: () => setFeedback({ kind: 'error', text: x.qr.timeout }),
    onError: (err) => setFeedback({ kind: 'error', text: errorText(err) }),
  });

  async function test(e) {
    e.preventDefault();
    setBusy(true); setFeedback(null);
    try { await api.sendTest(tenantId, { to: testTo.trim() }); setFeedback({ kind: 'ok', text: x.testOk }); } catch (err) { setFeedback({ kind: 'error', text: errorText(err) }); } finally { setBusy(false); }
  }

  if (state === 'missing') return null; // WhatsApp not deployed on this project
  if (state === 'loading') return <section className="card"><h2>{x.title}</h2><p className="muted">{x.loading}</p></section>;
  const down = isDown(s);
  return (
    <section className="card whatsapp">
      <h2>{x.title}{s && s.connection && <span className={`badge ${s.connection === 'connected' ? '' : 'warn'}`}> {x.qr.state[s.connection] || s.connection}</span>}</h2>
      {state === 'error' ? null
        : !s.configured ? <p className="muted">{a.notSet}</p>
          : !s.enabled && s.connection !== 'need_scan' ? <p className="muted">{a.off}</p>
            : <p role={down ? 'alert' : undefined} className={down ? 'dash-error' : 'muted'}>{down ? a.down(s.displayNumber) : a.ok(s.displayNumber)}</p>}
      {s && s.configured && s.connection !== 'connected' && (s.canReconnect
        ? !link.qr && (
          <>
            <p className="muted small">{a.reconnectHelp}</p>
            <button type="button" onClick={link.begin} disabled={link.busy}>{a.reconnect}</button>
          </>
        )
        : <p className="muted small">{a.manualOnly}</p>)}
      {link.qr && <QrBox qr={link.qr} lang={lang} onCancel={link.cancel} />}
      {feedback && <div className={`feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'}><p>{feedback.text}</p></div>}
      {s && s.configured && s.connection === 'connected' && (
        <form className="wa-test" onSubmit={test}>
          <h3>{x.test}</h3>
          <label>{x.testTo}<input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="+212600000000" inputMode="tel" autoComplete="off" /></label>
          <button type="submit" disabled={busy || testTo.trim().length < 8}>{x.testSend}</button>
        </form>
      )}
    </section>
  );
}

/**
 * A banner on every page for the insurer's admin when the number dropped out: customers are not
 * getting replies, so it should not wait until someone opens the settings. Members only: platform
 * staff would be asked for a reason on every insurer switch.
 */
export function WhatsAppAlert({ api, lang, onOpen, refreshKey = null }) {
  const a = whatsappText(lang).admin;
  const { active, can } = useTenants();
  const [down, setDown] = useState(false);
  const tenantId = active && active.tenantId;
  const eligible = !!(api && active && active.access === 'member' && can('channel:manage') && !(active.platformOnly || []).includes('channel:manage'));
  useEffect(() => {
    let live = true;
    setDown(false);
    if (!eligible) return undefined;
    api.status(tenantId).then((s) => { if (live) setDown(isDown(s)); }, () => {});
    return () => { live = false; };
  }, [api, tenantId, eligible, refreshKey]); // checked again on every page change
  if (!down) return null;
  return (
    <div className="wa-alert" role="alert">
      <span>{a.banner}</span> <button type="button" onClick={onOpen}>{a.bannerAction}</button>
    </div>
  );
}

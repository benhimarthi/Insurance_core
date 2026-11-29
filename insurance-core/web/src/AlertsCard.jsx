import { useCallback, useEffect, useState } from 'react';
import { messageOf, reasonOf } from './tenantsApi.js';

const TEXT = {
  fr: {
    title: 'Alertes par e-mail', loading: 'Chargement…',
    notDeployed: 'Les alertes ne sont pas encore déployées sur ce projet (ajoutez « alerts » à ENABLED_MODULES).',
    help: 'Vous recevez : numéro WhatsApp d’un assureur déconnecté depuis 10 min (aussi envoyé à ses administrateurs, puis chaque jour, puis « reconnecté »), messages WhatsApp non remis, pic d’erreurs. Vérification toutes les 10 minutes.',
    recipients: 'Destinataires de l’équipe plateforme (une adresse par ligne)', note: 'Motif du changement (journal d’audit)', save: 'Enregistrer',
    saved: 'Destinataires enregistrés.', from: (f) => `Expéditeur : ${f}`, noMailer: 'Aucun envoi possible : RESEND_API_KEY ou ALERTS_FROM manquant.',
    test: 'Envoyer un e-mail test', testOk: (to) => `E-mail test envoyé à ${to.join(', ')}.`,
    open: 'Alertes en cours', none: 'Aucune alerte en cours.', since: 'depuis le',
    kinds: { whatsapp_down: 'WhatsApp déconnecté', error_spike: 'Pic d’erreurs' },
    errors: { ALERTS_INVALID: 'Adresse invalide :', ALERTS_SEND_FAILED: 'Resend a refusé :', ALERTS_NO_MAILER: 'Aucun envoi possible : RESEND_API_KEY ou ALERTS_FROM manquant.' },
  },
  en: {
    title: 'E-mail alerts', loading: 'Loading…',
    notDeployed: 'Alerts are not deployed on this project yet (add “alerts” to ENABLED_MODULES).',
    help: 'You receive: an insurer’s WhatsApp number disconnected for 10 min (also sent to its admins, then daily, then “back”), undeliverable WhatsApp messages, error spikes. Checked every 10 minutes.',
    recipients: 'Platform team recipients (one address per line)', note: 'Reason for the change (audit log)', save: 'Save',
    saved: 'Recipients saved.', from: (f) => `Sender: ${f}`, noMailer: 'No e-mail can be sent: RESEND_API_KEY or ALERTS_FROM missing.',
    test: 'Send a test e-mail', testOk: (to) => `Test e-mail sent to ${to.join(', ')}.`,
    open: 'Open alerts', none: 'No open alert.', since: 'since',
    kinds: { whatsapp_down: 'WhatsApp disconnected', error_spike: 'Error spike' },
    errors: { ALERTS_INVALID: 'Invalid address:', ALERTS_SEND_FAILED: 'Resend refused:', ALERTS_NO_MAILER: 'No e-mail can be sent: RESEND_API_KEY or ALERTS_FROM missing.' },
  },
};

/** Platform team: who gets the platform alerts, a test e-mail, the alerts open now. */
export function AlertsCard({ api, lang }) {
  const x = TEXT[lang] || TEXT.fr;
  const [view, setView] = useState(null);
  const [state, setState] = useState('loading');
  const [emails, setEmails] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const load = useCallback(async () => {
    try { const v = await api.get(); setView(v); setEmails(v.emails.join('\n')); setState('ready'); } catch (err) {
      const code = String((err && err.code) || '').replace(/^functions\//, '');
      setState(!/^[A-Z_]+$/.test(reasonOf(err)) && (code === 'not-found' || code === 'internal') ? 'missing' : 'error');
      setFeedback({ kind: 'error', text: messageOf(err, lang) });
    }
  }, [api, lang]);
  useEffect(() => { load(); }, [load]);

  const fail = (err) => {
    const r = reasonOf(err);
    const detail = r === 'ALERTS_INVALID' ? (err.details && err.details.errors || []).map((e) => e.message).join(' · ') : (err.details && err.details.providerError) || '';
    setFeedback({ kind: 'error', text: x.errors[r] ? `${x.errors[r]} ${detail}` : messageOf(err, lang) });
  };
  const run = (fn) => async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setBusy(true); setFeedback(null);
    try { await fn(); } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const save = run(async () => {
    const v = await api.setRecipients({ emails: emails.split(/[\s,;]+/).filter(Boolean), reason: note.trim() });
    setView(v); setEmails(v.emails.join('\n')); setNote('');
    setFeedback({ kind: 'ok', text: x.saved });
  });
  const test = run(async () => { const r = await api.sendTest(); setFeedback({ kind: 'ok', text: x.testOk(r.to) }); });

  if (state === 'missing') return <section className="card"><h2>{x.title}</h2><p className="muted">{x.notDeployed}</p></section>;
  if (state === 'loading') return <section className="card"><h2>{x.title}</h2><p className="muted">{x.loading}</p></section>;
  return (
    <section className="card alerts">
      <h2>{x.title}</h2>
      <p className="muted small">{x.help}</p>
      {view && (
        <>
          <p className="muted small">{view.mailerConfigured ? x.from(view.from) : x.noMailer}</p>
          <form onSubmit={save}>
            <label>{x.recipients}<textarea rows={3} value={emails} onChange={(e) => setEmails(e.target.value)} spellCheck={false} autoCapitalize="off" /></label>
            <label>{x.note}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
            <div className="toolbar">
              <button type="submit" disabled={busy || note.trim().length < 5}>{x.save}</button>
              <button type="button" onClick={test} disabled={busy || !view.mailerConfigured || !view.emails.length}>{x.test}</button>
            </div>
          </form>
          <h3>{x.open}</h3>
          {view.open.length ? (
            <ul className="alerts-open">
              {view.open.map((a) => (
                <li key={a.key}>
                  <span className="badge warn">{x.kinds[a.kind] || a.kind}</span> {a.tenantId ? <code>{a.tenantId}</code> : null}
                  <span className="muted small"> {x.since} {new Date(a.openedAt).toLocaleString(lang === 'en' ? 'en-GB' : 'fr-FR')}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">{x.none}</p>}
        </>
      )}
      {feedback && <div className={`feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'}><p>{feedback.text}</p></div>}
    </section>
  );
}

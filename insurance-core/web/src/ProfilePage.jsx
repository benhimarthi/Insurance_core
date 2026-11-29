import { useEffect, useRef, useState } from 'react';
import { TenantSwitcher } from 'insurance-dashboard-auth/react';
import { profileText } from './profileText.js';
import { messageOf, reasonOf } from './tenantsApi.js';
import { photoToDataUrl } from './photoResize.js';
import { Avatar } from './Avatar.jsx';

const FIELDS = ['displayName', 'jobTitle', 'phone', 'addressLine', 'city', 'postalCode', 'country', 'language'];
const formOf = (p) => Object.fromEntries(FIELDS.map((f) => [f, (p && p[f]) || '']));

/** The signed-in person's own profile: photo and optional details. */
export function ProfilePage({ api, lang, me, onChange, email = null, signOutLabel = 'Se déconnecter', onSignOut = null }) {
  const x = profileText(lang);
  const [form, setForm] = useState(formOf(me));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const fileRef = useRef(null);
  useEffect(() => { setForm(formOf(me)); }, [me]);

  // the active insurer and role (switch here when you belong to several), always shown
  const insurer = (
    <section className="card insurer">
      <h2>{x.insurer}</h2>
      <p className="muted small">{x.insurerHelp}</p>
      <TenantSwitcher lang={lang} />
    </section>
  );
  // signing out is always reachable here, even while (or if) the profile does not load
  const session = onSignOut && (
    <section className="card session">
      <h2>{x.session}</h2>
      {email && <p className="muted">{x.signedInAs(email)}</p>}
      <button type="button" className="danger" onClick={onSignOut}>{signOutLabel}</button>
    </section>
  );
  if (!me) return <main className="profile"><section className="card"><h1>{x.title}</h1><p className="muted">{x.loading}</p></section>{insurer}{session}</main>;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const dirty = FIELDS.some((f) => (form[f] || '') !== ((me && me[f]) || ''));
  const fail = (err, where) => {
    const r = reasonOf(err) || (err && err.message);
    const list = r === 'PROFILE_INVALID' && err.details ? err.details.errors.map((e) => `${x[e.path] || e.path} : ${x.fieldError(e.path, e.message)}`) : null;
    setFeedback({ kind: 'error', text: x.errors[r] || messageOf(err, lang), list, where });
  };
  const run = (fn, where = 'form') => async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setBusy(true); setFeedback(null);
    try { await fn(); } catch (err) { fail(err, where); } finally { setBusy(false); }
  };
  const Feedback = ({ at }) => (feedback && (feedback.where || 'form') === at ? (
    <div className={`feedback ${feedback.kind}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
      <p>{feedback.text}</p>
      {feedback.list && <ul>{feedback.list.map((t) => <li key={t}>{t}</li>)}</ul>}
    </div>
  ) : null);

  const save = run(async () => {
    const changes = Object.fromEntries(FIELDS.filter((f) => (form[f] || '') !== ((me && me[f]) || '')).map((f) => [f, form[f]]));
    onChange(await api.update(changes));
    setFeedback({ kind: 'ok', text: x.saved, where: 'form' });
  });
  const pick = run(async () => {
    const file = fileRef.current && fileRef.current.files[0];
    if (!file) return;
    try { onChange(await api.setPhoto(await photoToDataUrl(file))); } finally { fileRef.current.value = ''; }
    setFeedback({ kind: 'ok', text: x.photoSaved, where: 'photo' });
  }, 'photo');
  const removePhoto = run(async () => { onChange(await api.setPhoto(null)); setFeedback({ kind: 'ok', text: x.photoRemoved, where: 'photo' }); }, 'photo');

  return (
    <main className="profile">
      <section className="card">
        <h1>{x.title}</h1>
        <p className="muted">{x.intro}</p>
        <div className="profile-photo">
          <Avatar photo={me.photo} name={me.displayName} email={me.email} size={96} />
          <div>
            <label className="file-button">
              <input ref={fileRef} type="file" accept="image/*" onChange={pick} disabled={busy} />
              <span>{me.photo ? x.changePhoto : x.addPhoto}</span>
            </label>
            {me.photo && <button type="button" onClick={removePhoto} disabled={busy}>{x.removePhoto}</button>}
            <p className="muted small">{x.photoHelp}</p>
          </div>
        </div>
        <Feedback at="photo" />
      </section>

      {insurer}

      <form className="card" onSubmit={save}>
        <h2>{x.identity}</h2>
        <label>{x.displayName}<input value={form.displayName} onChange={set('displayName')} maxLength={80} autoComplete="name" /></label>
        <label>{x.jobTitle}<input value={form.jobTitle} onChange={set('jobTitle')} maxLength={80} autoComplete="organization-title" /></label>
        <label>{x.email}<input value={me.email || ''} readOnly disabled /></label>

        <h2>{x.contact}</h2>
        <label>{x.phone}<input type="tel" value={form.phone} onChange={set('phone')} maxLength={24} autoComplete="tel" placeholder="+212 6 00 00 00 00" /></label>
        <label>{x.addressLine}<input value={form.addressLine} onChange={set('addressLine')} maxLength={120} autoComplete="street-address" /></label>
        <div className="profile-row">
          <label>{x.postalCode}<input value={form.postalCode} onChange={set('postalCode')} maxLength={16} autoComplete="postal-code" /></label>
          <label>{x.city}<input value={form.city} onChange={set('city')} maxLength={60} autoComplete="address-level2" /></label>
        </div>
        <label>{x.country}<input value={form.country} onChange={set('country')} maxLength={60} autoComplete="country-name" /></label>

        <h2>{x.preferences}</h2>
        <label>{x.language}
          <select value={form.language} onChange={set('language')}>
            {Object.entries(x.languages).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy || !dirty}>{x.save}</button>
        <Feedback at="form" />
      </form>
      {session}
    </main>
  );
}

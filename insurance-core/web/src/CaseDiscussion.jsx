import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { discussionText } from './discussionText.js';
import { readFile, FILE_ACCEPT, MAX_FILES } from './discussionApi.js';
import { Avatar } from './Avatar.jsx';

const when = (iso, lang) => (iso ? new Date(iso).toLocaleString(lang === 'en' ? 'en' : 'fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const labelOf = (p) => (p ? p.name || (p.email ? p.email.split('@')[0] : p.uid) : '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`);

/**
 * The internal discussion of a case: the team's messages (never shown to the customer), @mentions
 * (the person gets an e-mail with the link, not the text) and files. Messages are never edited or deleted.
 */
export function CaseDiscussion({ api, tenantId, caseId, canWrite, myUid, lang, onPosted = null }) {
  const x = discussionText(lang);
  const [comments, setComments] = useState(null);
  const [people, setPeople] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const errText = (err) => x.errors[err && err.message] || (err && err.message) || '';

  const load = useCallback(async () => {
    try { setComments((await api.list(tenantId, caseId)).comments); } catch (err) { setError(errText(err)); setComments([]); }
  }, [api, tenantId, caseId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  useEffect(() => { api.people(tenantId).then((r) => setPeople(r.people), () => setPeople([])); }, [api, tenantId]);
  const byUid = useMemo(() => new Map(people.map((p) => [p.uid, p])), [people]);

  const openFile = async (c, f) => {
    const w = window.open('', '_blank'); // opened on the click itself, or browsers block it
    try {
      const { url } = await api.fileLink(tenantId, caseId, c.id, f.index);
      if (w) { w.opener = null; w.location = url; } else window.location.assign(url);
    } catch (err) { if (w) w.close(); setError(errText(err)); }
  };

  /** The message's text, with the mentioned colleagues highlighted. */
  const body = (c) => {
    const names = c.mentions.map((uid) => labelOf(byUid.get(uid))).filter(Boolean);
    if (!names.length || !c.text) return c.text;
    const re = new RegExp(`(@(?:${names.map(escapeRe).join('|')}))`, 'g');
    return c.text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="mention">{part}</mark> : part));
  };

  return (
    <section className="discussion" aria-labelledby="disc-title">
      <h2 id="disc-title">{x.title}</h2>
      <p className="muted">{x.hint}</p>
      {comments === null && <p className="muted">…</p>}
      {comments && comments.length === 0 && <p className="muted">{x.empty}</p>}
      {comments && comments.length > 0 && (
        <ol className="thread">
          {comments.map((c) => {
            const p = byUid.get(c.author.uid);
            const mine = c.author.uid === myUid;
            const mentionsMe = c.mentions.includes(myUid) && !mine;
            return (
              <li key={c.id} className={`${mine ? 'mine' : ''} ${mentionsMe ? 'for-me' : ''}`}>
                <Avatar photo={p && p.photo} name={c.author.name || (p && p.name)} email={c.author.email} size={32} />
                <div className="bubble">
                  <div className="bubble-head">
                    <strong>{c.author.name || (p && p.name) || c.author.email}{mine ? ` (${x.you})` : ''}</strong>
                    <span className="muted">{when(c.at, lang)}</span>
                  </div>
                  {c.text && <p className="bubble-text">{body(c)}</p>}
                  {c.files.length > 0 && (
                    <ul className="files">
                      {c.files.map((f) => (
                        <li key={f.index}><button type="button" className="file" onClick={() => openFile(c, f)}>📎 {f.name} <span className="muted">{kb(f.size)}</span></button></li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {error && <p role="alert" className="dash-error">{error}</p>}
      {notice && <p role="status" className="muted">{notice}</p>}
      {canWrite
        ? <Composer api={api} tenantId={tenantId} caseId={caseId} people={people} myUid={myUid} lang={lang}
            onSent={async (out) => {
              setError(null);
              const missed = (out.notDelivered || []).map((uid) => labelOf(byUid.get(uid))).filter(Boolean);
              setNotice([out.notified ? x.notified(out.notified) : '', missed.length ? x.notDelivered(missed.join(', ')) : ''].filter(Boolean).join(' ') || null);
              await load();
              if (onPosted) onPosted(); // the case's history shows the new message
            }}
            onError={(err) => setError(errText(err))} />
        : <p className="muted">{x.readOnly}</p>}
    </section>
  );
}

function Composer({ api, tenantId, caseId, people, myUid, lang, onSent, onError }) {
  const x = discussionText(lang);
  const area = useRef(null);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(() => new Map()); // uid -> the label inserted after "@"
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(null); // the word typed after "@", or null
  const [active, setActive] = useState(0);

  const others = people.filter((p) => p.uid !== myUid);
  const matches = query === null ? [] : others.filter((p) => fold(labelOf(p)).includes(fold(query)) || fold(p.email).includes(fold(query))).slice(0, 6);

  const track = (value, caret) => {
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(value.slice(0, caret));
    setQuery(m ? m[2] : null);
    setActive(0);
  };
  const choose = (p) => {
    const el = area.current;
    const caret = el ? el.selectionStart : text.length;
    const before = text.slice(0, caret).replace(/@([^\s@]{0,30})$/, `@${labelOf(p)} `);
    const next = before + text.slice(caret);
    setText(next);
    setPicked((m) => new Map(m).set(p.uid, labelOf(p)));
    setQuery(null);
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(before.length, before.length); } });
  };
  const onKeyDown = (e) => {
    if (query !== null && matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[active]); return; }
    }
    if (e.key === 'Escape') setQuery(null);
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
  };

  const addFiles = async (list) => {
    try {
      const read = await Promise.all([...list].map(readFile));
      setFiles((f) => [...f, ...read].slice(0, MAX_FILES));
    } catch (err) { onError(err); }
  };

  const send = async () => {
    if (busy || (!text.trim() && !files.length)) return;
    setBusy(true);
    try {
      const mentions = [...picked].filter(([, label]) => text.includes(`@${label}`)).map(([uid]) => uid); // removed from the text: not mentioned
      const out = await api.post(tenantId, caseId, { text, mentions, files: files.map(({ name, type, data }) => ({ name, type, data })), lang });
      setText(''); setPicked(new Map()); setFiles([]);
      await onSent(out);
    } catch (err) { onError(err); } finally { setBusy(false); }
  };

  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="composer-box">
        <textarea
          ref={area} value={text} rows={3} maxLength={4000} placeholder={x.placeholder} aria-label={x.placeholder} disabled={busy}
          onChange={(e) => { setText(e.target.value); track(e.target.value, e.target.selectionStart); }}
          onKeyDown={onKeyDown} onBlur={() => setTimeout(() => setQuery(null), 150)}
          aria-autocomplete="list" aria-expanded={query !== null} aria-controls="mention-list"
        />
        {query !== null && (
          <ul id="mention-list" className="mentions" role="listbox" aria-label={x.suggestions}>
            {matches.length === 0 && <li className="muted">{x.noMatch}</li>}
            {matches.map((p, i) => (
              <li key={p.uid} role="option" aria-selected={i === active} className={i === active ? 'active' : ''}
                onMouseDown={(e) => { e.preventDefault(); choose(p); }}>
                <Avatar photo={p.photo} name={p.name} email={p.email} size={24} /> <span>{labelOf(p)}</span> <span className="muted">{p.email}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {files.length > 0 && (
        <ul className="files pending">
          {files.map((f, i) => (
            <li key={i}><span>📎 {f.name}</span> <button type="button" onClick={() => setFiles((l) => l.filter((_, j) => j !== i))} aria-label={`${x.remove} ${f.name}`}>✕</button></li>
          ))}
        </ul>
      )}
      <div className="toolbar">
        <label className={`attach ${files.length >= MAX_FILES || busy ? 'disabled' : ''}`}>
          📎 {x.attach}
          <input type="file" multiple accept={FILE_ACCEPT} disabled={files.length >= MAX_FILES || busy}
            onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </label>
        <button type="submit" className="primary" disabled={busy || (!text.trim() && !files.length)}>{busy ? x.sending : x.send}</button>
      </div>
    </form>
  );
}

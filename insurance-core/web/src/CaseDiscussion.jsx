import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { discussionText } from './discussionText.js';
import { readFile, FILE_ACCEPT, MAX_FILES } from './discussionApi.js';
import { Avatar } from './Avatar.jsx';

const when = (iso, lang) => (iso ? new Date(iso).toLocaleString(lang === 'en' ? 'en' : 'fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const labelOf = (p) => (p ? p.name || (p.email ? p.email.split('@')[0] : p.uid) : '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`);

const IDLE_MS = 3 * 60 * 1000; // the panel closes by itself after this long without activity in it
const seenKey = (tenantId, caseId) => `disc.seen.${tenantId}.${caseId}`;
const readSeen = (k) => { try { return window.localStorage.getItem(k) || ''; } catch { return ''; } };
const writeSeen = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };

/**
 * The internal discussion of a case, as a floating chat: a button in the corner (with the number of new
 * messages, and a mark when you are mentioned) opens the thread in a panel next to it. The panel closes
 * by itself after a few minutes without activity; a message being written is kept for the next opening.
 * The team's messages are never shown to the customer; @mentions e-mail a link (not the text); files;
 * messages are never edited or deleted.
 */
export function CaseDiscussion({ api, tenantId, caseId, canWrite, myUid, lang, onPosted = null, startOpen = false }) {
  const x = discussionText(lang);
  const [open, setOpen] = useState(startOpen);
  const [seen, setSeen] = useState(() => readSeen(seenKey(tenantId, caseId)));
  const fab = useRef(null);
  const panel = useRef(null);
  const threadRef = useRef(null);
  const idle = useRef(null);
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

  // new since the last time this person had the panel open (their own messages never count)
  const unseen = (comments || []).filter((c) => c.at > seen && c.author.uid !== myUid);
  const mentioned = unseen.some((c) => c.mentions.includes(myUid));
  const latest = comments && comments.length ? comments[comments.length - 1].at : '';
  useEffect(() => { // reading the open panel marks everything as seen
    if (!open || !latest || latest <= seen) return;
    writeSeen(seenKey(tenantId, caseId), latest);
    setSeen(latest);
  }, [open, latest]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // the newest message in view
    if (open && threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
  }, [open, comments && comments.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus && fab.current) fab.current.focus();
  }, []);
  // any activity in the panel restarts the countdown; none for IDLE_MS closes it
  const touch = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => close(false), IDLE_MS);
  }, [close]);
  useEffect(() => {
    if (!open) { clearTimeout(idle.current); return undefined; }
    touch();
    const first = panel.current && panel.current.querySelector('textarea');
    if (first && !startOpen) first.focus();
    // Escape closes it from anywhere on the page (focus may have left the panel, e.g. after sending);
    // the @ suggestions take it first (they call preventDefault)
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(idle.current); window.removeEventListener('keydown', onKey); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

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
    <div className="disc-float">
      <section
        id="disc-panel" ref={panel} className="discussion disc-panel" hidden={!open} role="dialog" aria-labelledby="disc-title"
        onPointerDown={touch} onKeyDown={touch}
        onInput={touch} onScrollCapture={touch} onFocusCapture={touch}
      >
        <div className="disc-head">
          <div>
            <h2 id="disc-title">{x.title}</h2>
            <p className="muted">{x.hint}</p>
          </div>
          <button type="button" className="disc-close" onClick={() => close()} aria-label={x.close} title={x.close}>✕</button>
        </div>
        <div className="disc-body" ref={threadRef}>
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
        </div>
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
        <p className="muted disc-idle">{x.autoClose}</p>
      </section>
      <button
        type="button" ref={fab} className={`disc-fab ${open ? 'open' : ''}`} onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open} aria-controls="disc-panel"
        aria-label={open ? x.close : x.openLabel(unseen.length, mentioned)} title={open ? x.close : x.title}
      >
        {open
          ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z" /><path d="M8 8.5h8M8 12h5" /></svg>}
        {!open && unseen.length > 0 && <span className={`disc-badge ${mentioned ? 'mention' : ''}`} aria-hidden="true">{mentioned ? '@' : unseen.length > 9 ? '9+' : unseen.length}</span>}
      </button>
    </div>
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
    if (e.key === 'Escape' && query !== null) { e.preventDefault(); setQuery(null); }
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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { importText } from './importText.js';
import { readPdf } from './importApi.js';
import { messageOf, reasonOf } from './tenantsApi.js';
import { ProductEditor } from './ProductEditor.jsx';

const pretty = (v) => JSON.stringify(v === undefined ? null : v, null, 2);
const when = (iso, lang) => (iso ? new Date(iso).toLocaleString(lang === 'en' ? 'en' : 'fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
/** 340 Ko, 2,4 Mo (French units and decimal comma; KB/MB in English). */
const sizeOf = (n, lang) => {
  const en = lang === 'en';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} ${en ? 'KB' : 'Ko'}`;
  const mb = (n / 1024 / 1024).toFixed(1);
  return `${en ? mb : mb.replace('.', ',')} ${en ? 'MB' : 'Mo'}`;
};
const person = (p) => (p ? p.email || p.uid : '');
const at = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/**
 * Importing an insurer's PDF into a draft of one product's rules, and its review: what changes, the AI's
 * notes, editing, submitting, and approval by someone else (four eyes, enforced by the server).
 * live: the rules in force for this product ({ config | template, revision }).
 */
export function ImportCard({ api, tenantId, line, live, can, lang, onPublished }) {
  const x = importText(lang);
  const errText = (err) => x.errorsText[reasonOf(err)] || x.errorsText[err && err.message] || messageOf(err, lang);
  const [drafts, setDrafts] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [file, setFile] = useState(null);
  const [over, setOver] = useState(false); // a file is dragged over the drop zone
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try { setDrafts((await api.list(tenantId, line)).drafts.filter((d) => d.status !== 'discarded')); } catch (err) { setError(err); setDrafts([]); }
  }, [api, tenantId, line]);
  useEffect(() => { setDrafts(null); setOpenId(null); load(); }, [load]);

  const importNow = async (e) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const pdf = await readPdf(file);
      const d = await api.importPdf(tenantId, { line, fileName: file.name, pdf });
      setFile(null); e.target.reset();
      await load();
      setOpenId(d.id);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const waiting = (drafts || []).filter((d) => d.status === 'submitted').length;
  return (
    <section className="card import">
      <h2>{x.title} {waiting > 0 && <span className="badge warn">{x.waiting(waiting)}</span>}</h2>
      <p className="muted">{x.intro}</p>
      {can('config:draft') && (
        <form className="import-form" onSubmit={importNow}>
          {/* the browser's own file picker (English, unstyled) is hidden: this zone is clicked or dropped on */}
          <label
            className={`dropzone${over ? ' over' : ''}${file ? ' has-file' : ''}${busy ? ' busy' : ''}`}
            onDragOver={(e) => { e.preventDefault(); if (!busy) setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault(); setOver(false);
              const f = e.dataTransfer.files && e.dataTransfer.files[0];
              if (f && !busy) { setError(null); setFile(f); }
            }}
          >
            <input type="file" accept="application/pdf,.pdf" disabled={busy} aria-label={x.choose}
              onChange={(e) => { setError(null); setFile(e.target.files && e.target.files[0]); }} />
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M12 18v-6M9.5 14.5 12 12l2.5 2.5" /></svg>
            <span className="dz-text">
              <strong>{file ? file.name : x.drop}</strong>
              <span className="muted">{file ? `${sizeOf(file.size, lang)} · ${x.change}` : x.dropHint}</span>
            </span>
          </label>
          <button type="submit" className="primary" disabled={busy || !file}>{busy ? x.reading : x.read}</button>
        </form>
      )}
      {busy && <p role="status" className="muted">{x.reading}</p>}
      {error && <p role="alert" className="dash-error">{errText(error)}</p>}

      {drafts && drafts.length === 0 && <p className="muted">{x.noDrafts}</p>}
      {drafts && drafts.length > 0 && (
        <ul className="drafts">
          {drafts.map((d) => (
            <li key={d.id}>
              <div className="draft-row">
                <span className={`badge ${d.status === 'submitted' ? 'warn' : ''}`}>{x.status[d.status] || d.status}</span>
                <strong>{d.fileName}</strong>
                <span className="muted">{x.by(person(d.createdBy), when(d.createdAt, lang))} · {x.changes(d.changed.length)}{d.errorCount ? ` · ${x.errorsCount(d.errorCount)}` : ''}</span>
                <button type="button" onClick={() => setOpenId(openId === d.id ? null : d.id)} aria-expanded={openId === d.id}>{openId === d.id ? x.close : x.open}</button>
              </div>
              {openId === d.id && (
                <DraftReview key={d.id} api={api} tenantId={tenantId} id={d.id} live={live} can={can} lang={lang}
                  onChanged={load} onPublished={async () => { await load(); if (onPublished) onPublished(); }} />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DraftReview({ api, tenantId, id, live, can, lang, onChanged, onPublished }) {
  const x = importText(lang);
  const errText = (err) => x.errorsText[reasonOf(err)] || messageOf(err, lang);
  const [d, setD] = useState(null);
  const [text, setText] = useState('');
  const [view, setView] = useState('product');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const show = (draft) => { setD(draft); setText(pretty(draft.config)); };
  useEffect(() => { api.get(tenantId, id).then(show, (err) => setFeedback({ kind: 'error', text: errText(err) })); }, [api, tenantId, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const parsed = useMemo(() => { try { return { value: JSON.parse(text) }; } catch (e) { return { error: e.message }; } }, [text]);
  if (!d) return feedback ? <p role="alert" className="dash-error">{feedback.text}</p> : <p className="muted">…</p>;

  const dirty = text !== pretty(d.config);
  const editable = d.status === 'draft' && can('config:draft');
  const mine = (d.authors || []).includes(d.you);
  // the rules in force, with the definition in use (the platform's template when the insurer has none of its own)
  const inForce = live.config || live.template || {};
  const current = inForce.product || !(live.product && live.product.definition) ? inForce : { ...inForce, product: live.product.definition };
  const outdated = (live.revision || 0) !== (d.baseRevision || 0) && d.status !== 'approved';

  const run = (fn, after) => async () => {
    setBusy(true); setFeedback(null);
    try {
      const out = await fn();
      if (out && out.config) show({ ...d, ...out });
      if (after) await after(out);
    } catch (err) {
      const errors = err && err.details && err.details.errors;
      setFeedback({ kind: 'error', text: errText(err), errors });
    } finally { setBusy(false); }
  };
  const refresh = async () => { show(await api.get(tenantId, id)); await onChanged(); };

  const save = run(() => api.update(tenantId, id, parsed.value), async () => { setFeedback({ kind: 'ok', text: x.saved }); await onChanged(); });
  const submit = run(() => api.submit(tenantId, id, note), async () => { setNote(''); await refresh(); });
  const withdraw = run(() => api.withdraw(tenantId, id), refresh);
  const rebase = run(() => api.rebase(tenantId, id), refresh);
  const approve = run(() => api.approve(tenantId, id, note), async () => { setNote(''); await onPublished(); });
  const sendBack = run(() => api.sendBack(tenantId, id, note), async () => { setNote(''); await refresh(); });
  const discard = async () => { if (window.confirm(x.discardConfirm)) await run(() => api.discard(tenantId, id), onChanged)(); };

  return (
    <div className="draft">
      <p className="muted">
        {d.pdfUrl && <a href={d.pdfUrl} target="_blank" rel="noopener noreferrer">{x.openPdf}</a>}
        {d.status === 'approved' && ` · ${x.published(d.publishedRevision)}`}
      </p>
      {d.decision && d.decision.kind === 'sent_back' && d.status === 'draft' && <p className="feedback conflict">{x.sentBack(person(d.decision.by), d.decision.note)}</p>}
      {outdated && (
        <div className="feedback conflict">
          <p>{x.outdated(live.revision || 0)}</p>
          {editable && <button type="button" onClick={rebase} disabled={busy}>{x.rebase}</button>}
        </div>
      )}

      {d.notes.length > 0 && (
        <div className="feedback ok">
          <p>{x.notes}</p>
          <ul>{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}
      {d.errors.length > 0 && (
        <div className="feedback error">
          <p>{x.errors}</p>
          <ul className="errors">{d.errors.map((e, i) => <li key={i}><code>{e.path || '(root)'}</code> {e.message}</li>)}</ul>
        </div>
      )}

      <h3>{x.changed}</h3>
      {d.changed.length === 0 && <p className="muted">{x.noChange}</p>}
      {d.changed.map((path) => <Change key={path} path={path} before={current} after={d.config} lang={lang} />)}

      {editable && (
        <>
          <div className="view-switch" role="tablist">
            {['product', 'json'].map((v) => <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'active' : ''} onClick={() => setView(v)}>{x.views[v]}</button>)}
          </div>
          {view === 'product' && (parsed.error
            ? <p className="feedback error">{parsed.error}</p>
            : <ProductEditor config={parsed.value} definition={null} onChange={(next) => setText(pretty(next))} readOnly={busy} errors={d.errors} lang={lang} />)}
          {view === 'json' && <textarea className="json" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" rows={20} aria-label={x.views.json} />}
          <div className="toolbar">
            <button type="button" onClick={save} disabled={busy || !dirty || !!parsed.error}>{x.saveDraft}</button>
            {dirty && <span className="badge warn">{x.unsaved}</span>}
          </div>
        </>
      )}

      {feedback && (
        <div role={feedback.kind === 'ok' ? 'status' : 'alert'} className={`feedback ${feedback.kind}`}>
          <p>{feedback.text}</p>
          {feedback.errors && <ul className="errors">{feedback.errors.map((e, i) => <li key={i}><code>{e.path || '(root)'}</code> {e.message}</li>)}</ul>}
        </div>
      )}

      {editable && (
        <div className="draft-actions">
          <label>{x.submitNote}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
          <div className="toolbar">
            <button type="button" className="primary" onClick={submit} disabled={busy || dirty || d.errors.length > 0 || d.changed.length === 0 || outdated}>{x.submit}</button>
            <button type="button" onClick={discard} disabled={busy}>{x.discard}</button>
          </div>
        </div>
      )}
      {d.status === 'submitted' && (
        <div className="draft-actions">
          {can('config:write') && !mine && (
            <>
              <label>{x.approveNote}<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
              <div className="toolbar">
                <button type="button" className="primary" onClick={approve} disabled={busy || outdated}>{x.approve}</button>
                <button type="button" onClick={sendBack} disabled={busy || note.trim().length < 5}>{x.sendBack}</button>
              </div>
            </>
          )}
          {can('config:write') && mine && <p className="muted">{x.ownDraft}</p>}
          {!can('config:write') && <p className="muted">{x.waitApproval}</p>}
          {can('config:draft') && mine && <button type="button" onClick={withdraw} disabled={busy}>{x.withdraw}</button>}
        </div>
      )}

      <h3>{x.history}</h3>
      <ol className="timeline">
        {d.history.map((h, i) => <li key={i}><strong>{x.actions[h.action] || h.action}</strong> <span className="muted">{x.by(h.email || h.uid, when(h.at, lang))}</span>{h.note ? ` · « ${h.note} »` : ''}</li>)}
      </ol>
    </div>
  );
}

/** One change: before and after. Questions are compared one by one (added, removed, changed). */
function Change({ path, before, after, lang }) {
  const x = importText(lang);
  const title = x.sections[path] || path;
  const get = (cfg) => (path.startsWith('product.') ? at(cfg.product || {}, path.slice(8)) : at(cfg, path));
  const b = get(before);
  const a = get(after);
  if (path === 'product.questions' && Array.isArray(a)) {
    const old = new Map((Array.isArray(b) ? b : []).map((q) => [q.id, q]));
    const ids = new Set(a.map((q) => q.id));
    const ask = (q) => (q.ask ? q.ask[lang] || q.ask.fr : q.id);
    return (
      <details className="change" open>
        <summary>{title}</summary>
        <ol className="q-diff">
          {a.map((q) => {
            const was = old.get(q.id);
            const tag = !was ? x.added : JSON.stringify(was) !== JSON.stringify(q) ? x.modified : null;
            return <li key={q.id} className={!was ? 'added' : tag ? 'modified' : ''}>{ask(q)} <code>{q.id}</code>{tag && <span className="badge">{tag}</span>}</li>;
          })}
          {[...old.values()].filter((q) => !ids.has(q.id)).map((q) => <li key={q.id} className="removed">{ask(q)} <code>{q.id}</code><span className="badge warn">{x.removed}</span></li>)}
        </ol>
      </details>
    );
  }
  return (
    <details className="change">
      <summary>{title}</summary>
      <div className="before-after">
        <div><h4>{x.before}</h4><pre className="json">{pretty(b)}</pre></div>
        <div><h4>{x.after}</h4><pre className="json">{pretty(a)}</pre></div>
      </div>
    </details>
  );
}

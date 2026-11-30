import { useState } from 'react';
import { productText } from './productEditorText.js';

/**
 * The product editor: the questions (wording in each language, answer type, limits, choices) and the
 * documents (name, information read) of one product, without writing JSON. It edits `product` in the
 * same draft as the other views; the server checks everything on save (a question the rules still use,
 * a choice a rule compares with, a document a check reads...), and its errors appear under the field.
 */

const LANGS = ['fr', 'en', 'darija'];
const TYPES = ['number', 'yesno', 'choice', 'text'];
const FIELD_TYPES = ['text', 'date', 'number'];
const DATE_RULES = ['', 'past', 'notFuture', 'notExpired'];

const pathOf = (parts) => parts.reduce((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${k}` : k), '');
function setIn(obj, parts, value) {
  const copy = structuredClone(obj);
  let cur = copy;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cur[parts[i]] == null) cur[parts[i]] = typeof parts[i + 1] === 'number' ? [] : {};
    cur = cur[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (value === undefined) { if (Array.isArray(cur)) cur.splice(last, 1); else delete cur[last]; } else cur[last] = value;
  return copy;
}
const toList = (s) => s.split(',').map((w) => w.trim()).filter(Boolean);
const uniqueId = (taken, base) => { let id = base; let i = 2; while (taken.includes(id)) { id = `${base}${i}`; i += 1; } return id; };

function NumInput({ value, onChange, readOnly, id, invalid }) {
  const show = (v) => (v === null || v === undefined ? '' : String(v));
  const [text, setText] = useState(show(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) { setSeen(value); setText(show(value)); } // changed from elsewhere (another view, a reorder)
  return (
    <input id={id} inputMode="decimal" value={text} readOnly={readOnly} aria-invalid={invalid || undefined}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim().replace(',', '.');
        if (t === '') onChange(undefined);
        else if (/^-?\d+(\.\d+)?$/.test(t)) { setSeen(Number(t)); onChange(Number(t)); }
      }} />
  );
}

export function ProductEditor({ config, definition, onChange, readOnly, errors = [], lang }) {
  const x = productText(lang);
  const [justAdded, setJustAdded] = useState(null); // opens the card just added
  const product = config.product;
  let n = 0;
  const nextId = () => `pe-${(n += 1)}`;

  const errorsAt = (parts) => errors.filter((e) => e.path === pathOf(['product', ...parts])).map((e) => e.message).join(' · ');
  const errorsUnder = (parts) => {
    const p = pathOf(['product', ...parts]);
    return errors.filter((e) => e.path === p || e.path.startsWith(`${p}.`) || e.path.startsWith(`${p}[`)).length;
  };
  const set = (parts, value) => onChange(setIn(config, ['product', ...parts], value));

  if (!product) {
    const qs = (definition && definition.questions) || [];
    return (
      <div className="product-editor">
        <p className="muted">{x.intro}</p>
        <div className="feedback ok">
          <p>{x.template}</p>
          {!readOnly && definition && <button type="button" onClick={() => onChange({ ...config, product: structuredClone(definition) })}>{x.customize}</button>}
        </div>
        <ol className="pe-preview">{qs.map((q) => <li key={q.id}>{(q.ask && (q.ask[lang] || q.ask.fr)) || q.id} <code>{q.id}</code></li>)}</ol>
      </div>
    );
  }

  // ---------- small inputs ----------
  const text = ({ label, parts, hint, long = false, dir }) => {
    const id = nextId();
    const err = errorsAt(parts);
    const value = parts.reduce((o, k) => (o == null ? undefined : o[k]), product);
    const Tag = long ? 'textarea' : 'input';
    return (
      <div className="rf-field" key={pathOf(parts)}>
        <label htmlFor={id}>{label}</label>
        <Tag id={id} value={value == null ? '' : value} readOnly={readOnly} dir={dir} rows={long ? 2 : undefined} aria-invalid={err ? true : undefined}
          onChange={(e) => set(parts, e.target.value)} />
        {hint && <small className="muted">{hint}</small>}
        {err && <span className="rf-error">{err}</span>}
      </div>
    );
  };
  // one input per language; an empty translation is removed (French is required)
  const labels = ({ label, parts, long = false, bare = false }) => {
    const inputs = LANGS.map((l) => {
        const id = nextId();
        const err = errorsAt([...parts, l]) || (l === 'fr' ? errorsAt(parts) : '');
        const obj = parts.reduce((o, k) => (o == null ? undefined : o[k]), product) || {};
        const Tag = long ? 'textarea' : 'input';
        return (
          <div className="rf-field" key={l}>
            <label htmlFor={id}>{label} · {x.langs[l]}</label>
            <Tag id={id} value={obj[l] || ''} readOnly={readOnly} dir={l === 'darija' ? 'rtl' : undefined} rows={long ? 2 : undefined} aria-invalid={err ? true : undefined}
              onChange={(e) => set(parts, { ...obj, [l]: e.target.value === '' && l !== 'fr' ? undefined : e.target.value })} />
            {err && <span className="rf-error">{err}</span>}
          </div>
        );
    });
    return bare ? inputs : <div className="pe-langs">{inputs}</div>; // bare: inside another grid
  };
  const num = ({ label, parts }) => {
    const id = nextId();
    const err = errorsAt(parts);
    return (
      <div className="rf-field" key={pathOf(parts)}>
        <label htmlFor={id}>{label}</label>
        <NumInput id={id} value={parts.reduce((o, k) => (o == null ? undefined : o[k]), product)} readOnly={readOnly} invalid={!!err} onChange={(v) => set(parts, v)} />
        {err && <span className="rf-error">{err}</span>}
      </div>
    );
  };
  const check = ({ label, parts }) => (
    <label className="check" key={pathOf(parts)}>
      <input type="checkbox" checked={!!parts.reduce((o, k) => (o == null ? undefined : o[k]), product)} disabled={readOnly}
        onChange={(e) => set(parts, e.target.checked ? true : undefined)} /> {label}
    </label>
  );
  const select = ({ label, parts, options, names, onPick }) => {
    const id = nextId();
    const err = errorsAt(parts);
    const value = parts.reduce((o, k) => (o == null ? undefined : o[k]), product);
    return (
      <div className="rf-field" key={pathOf(parts)}>
        <label htmlFor={id}>{label}</label>
        <select id={id} value={value == null ? '' : value} disabled={readOnly} onChange={(e) => (onPick ? onPick(e.target.value) : set(parts, e.target.value || undefined))}>
          {options.map((o) => <option key={o} value={o}>{names[o]}</option>)}
        </select>
        {err && <span className="rf-error">{err}</span>}
      </div>
    );
  };
  // labelled buttons for a question or a document; small ↑ ↓ ✕ for a line inside it (a choice, a field)
  const moveBtns = (list, i, listParts, { small = false, what = '' } = {}) => !readOnly && (
    <div className={`pe-actions ${small ? 'small' : ''}`}>
      <button type="button" aria-label={`${x.up} ${what}`} title={x.up} disabled={i === 0} onClick={() => { const l = [...list]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; set(listParts, l); }}>↑{small ? '' : ` ${x.up}`}</button>
      <button type="button" aria-label={`${x.down} ${what}`} title={x.down} disabled={i === list.length - 1} onClick={() => { const l = [...list]; [l[i + 1], l[i]] = [l[i], l[i + 1]]; set(listParts, l); }}>↓{small ? '' : ` ${x.down}`}</button>
      <button type="button" aria-label={`${x.remove} ${what}`} title={x.remove} onClick={() => set(listParts, list.filter((_, j) => j !== i))}>{small ? '✕' : x.remove}</button>
    </div>
  );
  const count = (parts) => { const c = errorsUnder(parts); return c ? <span className="badge warn">{x.errors(c)}</span> : null; };

  // ---------- the definition ----------
  const questions = product.questions || [];
  const documents = product.documents || [];
  const pick = (l) => (l ? l[lang] || l.fr : '');

  const changeType = (i, type) => {
    const q = questions[i];
    const next = { id: q.id, type, ask: q.ask };
    if (type === 'number') Object.assign(next, { min: 0, max: 100 });
    if (type === 'choice') next.choices = q.choices || [{ value: 'choix_1', labels: { fr: '' } }, { value: 'choix_2', labels: { fr: '' } }];
    set(['questions', i], next);
  };

  const shown = new Set(['questions', 'documents', 'name', 'intro', 'keywords'].map((k) => `product.${k}`));
  const other = errors.filter((e) => e.path.startsWith('product') && ![...shown].some((p) => e.path === p || e.path.startsWith(`${p}.`) || e.path.startsWith(`${p}[`)));

  return (
    <div className="product-editor">
      <p className="muted">{x.intro}</p>

      <details className="rf-section" open>
        <summary>{x.product} {count(['name'])}</summary>
        <div className="rf-body">
          {labels({ label: x.name, parts: ['name'] })}
          {labels({ label: x.introText, parts: ['intro'], long: true })}
          <div className="rf-field">
            <label htmlFor="pe-kw">{x.keywords}</label>
            <input id="pe-kw" defaultValue={(product.keywords || []).join(', ')} readOnly={readOnly} key={(product.keywords || []).join('|')}
              onBlur={(e) => set(['keywords'], toList(e.target.value).length ? toList(e.target.value) : undefined)} />
            <small className="muted">{x.keywordsHint}</small>
            {errorsAt(['keywords']) && <span className="rf-error">{errorsAt(['keywords'])}</span>}
          </div>
        </div>
      </details>

      <details className="rf-section" open>
        <summary>{x.questions} ({questions.length}) {count(['questions'])}</summary>
        <div className="rf-body">
          {errorsAt(['questions']) && <p className="rf-error">{errorsAt(['questions'])}</p>}
          <ol className="pe-list">
            {questions.map((q, i) => (
              <li key={i}>
                <details className="pe-item" open={errorsUnder(['questions', i]) > 0 || justAdded === `q${i}`}>
                  <summary>
                    <span>{pick(q.ask) || '…'}</span> <code>{q.id}</code> <span className="badge">{x.types[q.type] || q.type}</span> {count(['questions', i])}
                  </summary>
                  <div className="rf-grid">
                    {text({ label: x.id, parts: ['questions', i, 'id'] })}
                    {select({ label: x.type, parts: ['questions', i, 'type'], options: TYPES, names: x.types, onPick: (t) => changeType(i, t) })}
                  </div>
                  {labels({ label: x.ask, parts: ['questions', i, 'ask'], long: true })}
                  {q.type === 'number' && (
                    <div className="rf-grid">
                      {num({ label: x.min, parts: ['questions', i, 'min'] })}
                      {num({ label: x.max, parts: ['questions', i, 'max'] })}
                      <div className="rf-field">{check({ label: x.integer, parts: ['questions', i, 'integer'] })}</div>
                    </div>
                  )}
                  {q.type === 'text' && <div className="rf-grid">{num({ label: x.maxLength, parts: ['questions', i, 'maxLength'] })}</div>}
                  {q.type === 'choice' && (
                    <div className="pe-choices">
                      <h4>{x.choices} {count(['questions', i, 'choices'])}</h4>
                      {errorsAt(['questions', i, 'choices']) && <p className="rf-error">{errorsAt(['questions', i, 'choices'])}</p>}
                      {(q.choices || []).map((c, j) => (
                        <div className="pe-choice" key={j}>
                          <div className="pe-row">
                            {text({ label: x.value, parts: ['questions', i, 'choices', j, 'value'] })}
                            {labels({ label: x.label, parts: ['questions', i, 'choices', j, 'labels'], bare: true })}
                            <div className="rf-field">
                              <label htmlFor={`pe-ck-${i}-${j}`}>{x.choiceKeywords}</label>
                              <input id={`pe-ck-${i}-${j}`} defaultValue={(c.keywords || []).join(', ')} key={(c.keywords || []).join('|')} readOnly={readOnly}
                                onBlur={(e) => set(['questions', i, 'choices', j, 'keywords'], toList(e.target.value).length ? toList(e.target.value) : undefined)} />
                            </div>
                          </div>
                          {moveBtns(q.choices, j, ['questions', i, 'choices'], { small: true, what: c.value })}
                        </div>
                      ))}
                      {!readOnly && (
                        <button type="button" onClick={() => set(['questions', i, 'choices'], [...(q.choices || []), { value: uniqueId((q.choices || []).map((c) => c.value), 'choix'), labels: { fr: '' } }])}>{x.addChoice}</button>
                      )}
                    </div>
                  )}
                  <div className="pe-item-foot">{moveBtns(questions, i, ['questions'], { what: q.id })}</div>
                </details>
              </li>
            ))}
          </ol>
          {!readOnly && (
            <button type="button" onClick={() => {
              set(['questions'], [...questions, { id: uniqueId(questions.map((q) => q.id), 'nouvelle.question'), type: 'text', ask: { fr: '' } }]);
              setJustAdded(`q${questions.length}`);
            }}>{x.addQuestion}</button>
          )}
        </div>
      </details>

      <details className="rf-section" open>
        <summary>{x.documents} ({documents.length}) {count(['documents'])}</summary>
        <div className="rf-body">
          <p className="muted">{x.requiredHint}</p>
          {errorsAt(['documents']) && <p className="rf-error">{errorsAt(['documents'])}</p>}
          {documents.map((d, i) => (
            <details className="pe-item" key={i} open={errorsUnder(['documents', i]) > 0 || justAdded === `d${i}`}>
              <summary><span>{pick(d.label) || '…'}</span> <code>{d.type}</code> {count(['documents', i])}</summary>
              <div className="rf-grid">{text({ label: x.docType, parts: ['documents', i, 'type'] })}</div>
              {labels({ label: x.docLabel, parts: ['documents', i, 'label'] })}
              <h4>{x.fields} {count(['documents', i, 'fields'])}</h4>
              {(d.fields || []).map((f, j) => (
                <div className="pe-choice" key={j}>
                  <div className="pe-row">
                    {text({ label: x.fieldName, parts: ['documents', i, 'fields', j, 'name'] })}
                    {select({ label: x.fieldType, parts: ['documents', i, 'fields', j, 'type'], options: FIELD_TYPES, names: x.fieldTypes,
                      onPick: (t) => set(['documents', i, 'fields', j], { ...f, type: t, rule: t === 'date' ? f.rule : undefined }) })}
                    {f.type === 'date' && select({ label: x.fieldRule, parts: ['documents', i, 'fields', j, 'rule'], options: DATE_RULES, names: x.rules })}
                    <div className="rf-field pe-check">{check({ label: x.optional, parts: ['documents', i, 'fields', j, 'optional'] })}</div>
                    {labels({ label: x.fieldLabel, parts: ['documents', i, 'fields', j, 'label'], bare: true })}
                  </div>
                  {moveBtns(d.fields, j, ['documents', i, 'fields'], { small: true, what: f.name })}
                </div>
              ))}
              {!readOnly && (
                <button type="button" onClick={() => set(['documents', i, 'fields'], [...(d.fields || []), { name: uniqueId((d.fields || []).map((f) => f.name), 'info'), type: 'text' }])}>{x.addField}</button>
              )}
              <div className="pe-item-foot">{moveBtns(documents, i, ['documents'], { what: d.type })}</div>
            </details>
          ))}
          {!readOnly && (
            <button type="button" onClick={() => {
              set(['documents'], [...documents, { type: uniqueId(documents.map((d) => d.type), 'nouveau_document'), label: { fr: '' }, fields: [{ name: 'fullName', type: 'text' }] }]);
              setJustAdded(`d${documents.length}`);
            }}>{x.addDocument}</button>
          )}
        </div>
      </details>

      {other.length > 0 && (
        <div role="alert" className="feedback error">
          <p>{x.otherErrors}</p>
          <ul className="errors">{other.map((e, i) => <li key={i}><code>{e.path}</code> {e.message}</li>)}</ul>
        </div>
      )}
      <p className="muted">{x.jsonHint}</p>
      {!readOnly && definition && (
        <button type="button" onClick={() => { if (window.confirm(x.backConfirm)) { const c = structuredClone(config); delete c.product; onChange(c); } }}>{x.backToTemplate}</button>
      )}
    </div>
  );
}

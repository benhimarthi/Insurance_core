'use strict';

const { AppError } = require('../../../../shared/errors');
const { TENANT_ID_RE, ID_RE } = require('../../../../shared/ids');
const {
  STATUS, mergeExtraction, changedSections, rebase, cleanNotes, cleanFileName, refusal, summaryOf, detailOf,
} = require('../../domain/draft');
const { checkPdf } = require('../../domain/pdf');

const LIST_LIMIT = 50;
const MIN_NOTE = 5;

/**
 * Importing an insurer's document into a draft of one product's rules, and the review that follows.
 * The AI only proposes: nothing reaches customers until someone else than the draft's authors, allowed
 * to change the rules (config:write), approves it. Approving publishes it through the tenants module,
 * as a new revision with its history and audit event, like any other change.
 */
function makeDraftUseCases({ authorizer, rules, store, files, extractor, codec, clock, newId, logger = console }) {
  const at = () => clock.now().toISOString();
  const who = (ctx) => ({ uid: ctx.uid, email: ctx.email || null });
  const requireTenant = (t) => { if (!TENANT_ID_RE.test(t || '')) throw new AppError('invalid-argument', 'Invalid tenant.'); };
  const requireLine = (line) => { if (!rules.lines.includes(line)) throw new AppError('invalid-argument', 'UNSUPPORTED_LINE'); };
  const requireId = (id) => { if (!ID_RE.test(id || '')) throw new AppError('invalid-argument', 'Invalid draft id.'); };
  const optionalNote = (n) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 500) : null);
  const requiredNote = (n) => { if (!(typeof n === 'string' && n.trim().length >= MIN_NOTE)) throw new AppError('invalid-argument', 'REASON_REQUIRED'); return n.trim().slice(0, 500); };
  const entry = (action, ctx, note = null) => ({ action, uid: ctx.uid, email: ctx.email || null, at: at(), ...(note ? { note } : {}) });

  async function load(tenantId, id) {
    requireTenant(tenantId); requireId(id);
    const d = await store.get(tenantId, id);
    if (!d) throw new AppError('not-found', 'DRAFT_NOT_FOUND');
    return d;
  }

  /** Runs a change on the latest version of the draft, refused if its status does not allow it. */
  const change = (tenantId, id, action, uid, fn) => store.mutate(tenantId, id, (d) => {
    if (!d) throw new AppError('not-found', 'DRAFT_NOT_FOUND');
    const why = refusal(d, action, uid);
    if (why) throw new AppError(why === 'FOUR_EYES' ? 'permission-denied' : 'failed-precondition', why);
    return fn(d);
  });

  const live = (caller, tenantId, line, reason) => rules.get({ caller, tenantId, line, reason });

  async function importPdf({ caller, tenantId, line, fileName, pdf, reason }) {
    requireTenant(tenantId); requireLine(line);
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    const file = checkPdf(pdf, codec.decodeBase64);
    if (!file.ok) throw new AppError('invalid-argument', file.issue);

    const current = await live(caller, tenantId, line, reason);
    const base = current.config || current.template;
    if (!base) throw new AppError('failed-precondition', 'CONFIG_REQUIRED');

    let extraction;
    try { extraction = await extractor.extract({ pdf: file.bytes, line, current: base }); } catch (err) {
      logger.error(`product import: extraction failed (${String(err.message).slice(0, 160)})`); // never the document's content
      throw new AppError('unavailable', 'IMPORT_FAILED');
    }
    const { config, changed } = mergeExtraction(base, extraction, { line });
    const check = rules.validate(config, line);
    const id = newId();
    const sourcePath = `tenants/${tenantId}/productImports/${id}.pdf`;
    await files.save(sourcePath, file.bytes, 'application/pdf');
    const draft = {
      id, line, status: STATUS.DRAFT, fileName: cleanFileName(fileName), sourcePath,
      baseRevision: current.revision || 0, config, changed, notes: cleanNotes(extraction && extraction.notes),
      errors: check.errors.slice(0, 100), createdBy: who(ctx), createdAt: at(), updatedAt: at(), editors: [ctx.uid],
      history: [entry('imported', ctx)],
    };
    await store.create(tenantId, draft);
    return detailOf(draft);
  }

  async function listDrafts({ caller, tenantId, line, reason }) {
    requireTenant(tenantId);
    await authorizer.authorize({ caller, tenantId, permission: 'config:read', reason });
    const all = await store.list(tenantId, LIST_LIMIT);
    return { drafts: all.filter((d) => !line || d.line === line).map(summaryOf) };
  }

  async function getDraft({ caller, tenantId, id, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:read', reason });
    const d = await load(tenantId, id);
    let pdfUrl = null;
    try { pdfUrl = await files.getSignedUrl(d.sourcePath); } catch (err) { logger.error(`product import: no link to the PDF (${err.message})`); }
    return { ...detailOf(d), pdfUrl, you: ctx.uid };
  }

  async function updateDraft({ caller, tenantId, id, config, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    const d = await load(tenantId, id);
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new AppError('invalid-argument', 'Invalid config.');
    const current = await live(caller, tenantId, d.line, reason);
    const next = { ...config, line: d.line };
    const check = rules.validate(next, d.line);
    const out = await change(tenantId, id, 'edit', ctx.uid, (x) => ({
      ...x, config: next, changed: changedSections(current.config || current.template, next, d.line), errors: check.errors.slice(0, 100),
      updatedAt: at(), editors: [...new Set([...(x.editors || []), ctx.uid])], history: [...(x.history || []), entry('edited', ctx)],
    }));
    return detailOf(out);
  }

  /** The live rules changed since the import: start again from them, keeping the draft's own changes. */
  async function rebaseDraft({ caller, tenantId, id, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    const d = await load(tenantId, id);
    const current = await live(caller, tenantId, d.line, reason);
    const base = current.config || current.template;
    const next = rebase(d.config, d.changed || [], base, d.line);
    const check = rules.validate(next, d.line);
    const out = await change(tenantId, id, 'rebase', ctx.uid, (x) => ({
      ...x, config: next, baseRevision: current.revision || 0, changed: changedSections(base, next, d.line), errors: check.errors.slice(0, 100),
      updatedAt: at(), editors: [...new Set([...(x.editors || []), ctx.uid])], history: [...(x.history || []), entry('rebased', ctx)],
    }));
    return detailOf(out);
  }

  async function submitDraft({ caller, tenantId, id, note, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    const d = await load(tenantId, id);
    const check = rules.validate(d.config, d.line);
    if (!check.ok) throw new AppError('invalid-argument', 'CONFIG_INVALID', { errors: check.errors.slice(0, 100) });
    if (!(d.changed || []).length) throw new AppError('failed-precondition', 'NOTHING_TO_APPROVE');
    const out = await change(tenantId, id, 'submit', ctx.uid, (x) => ({
      ...x, status: STATUS.SUBMITTED, submittedBy: who(ctx), submittedAt: at(), updatedAt: at(), errors: [],
      history: [...(x.history || []), entry('submitted', ctx, optionalNote(note))],
    }));
    return detailOf(out);
  }

  async function withdrawDraft({ caller, tenantId, id, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    await load(tenantId, id);
    const out = await change(tenantId, id, 'withdraw', ctx.uid, (x) => ({
      ...x, status: STATUS.DRAFT, submittedBy: null, submittedAt: null, updatedAt: at(), history: [...(x.history || []), entry('withdrawn', ctx)],
    }));
    return detailOf(out);
  }

  async function sendBackDraft({ caller, tenantId, id, note, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:write', reason });
    const text = requiredNote(note);
    await load(tenantId, id);
    const out = await change(tenantId, id, 'sendBack', ctx.uid, (x) => ({
      ...x, status: STATUS.DRAFT, submittedBy: null, submittedAt: null, updatedAt: at(),
      decision: { kind: 'sent_back', by: who(ctx), at: at(), note: text }, history: [...(x.history || []), entry('sent_back', ctx, text)],
    }));
    return detailOf(out);
  }

  async function approveDraft({ caller, tenantId, id, note, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:write', reason });
    const d = await load(tenantId, id);
    const why = refusal(d, 'approve', ctx.uid);
    if (why) throw new AppError(why === 'FOUR_EYES' ? 'permission-denied' : 'failed-precondition', why);
    const current = await live(caller, tenantId, d.line, reason);
    if ((current.revision || 0) !== (d.baseRevision || 0)) throw new AppError('failed-precondition', 'DRAFT_OUTDATED', { currentRevision: current.revision || 0 });
    const text = optionalNote(note);
    const saveNote = `Import « ${d.fileName} » approuvé${text ? ` : ${text}` : ''}`.slice(0, 500);
    // published by the approver, through the tenants module: same validation, revision counter, history and audit trail
    const published = await rules.publish({ caller, tenantId, line: d.line, config: d.config, expectedRevision: d.baseRevision || 0, reason: saveNote });
    const out = await store.mutate(tenantId, id, (x) => ({
      ...x, status: STATUS.APPROVED, publishedRevision: published.revision, updatedAt: at(),
      decision: { kind: 'approved', by: who(ctx), at: at(), note: text }, history: [...(x.history || []), entry('approved', ctx, text)],
    }));
    return detailOf(out);
  }

  async function discardDraft({ caller, tenantId, id, reason }) {
    const ctx = await authorizer.authorize({ caller, tenantId, permission: 'config:draft', reason });
    await load(tenantId, id);
    const out = await change(tenantId, id, 'discard', ctx.uid, (x) => ({
      ...x, status: STATUS.DISCARDED, updatedAt: at(), history: [...(x.history || []), entry('discarded', ctx)],
    }));
    return summaryOf(out);
  }

  return { importPdf, listDrafts, getDraft, updateDraft, rebaseDraft, submitDraft, withdrawDraft, sendBackDraft, approveDraft, discardDraft };
}

module.exports = { makeDraftUseCases };

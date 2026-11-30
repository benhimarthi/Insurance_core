'use strict';

/**
 * productImport module: an insurer's own document (PDF: questionnaire, underwriting rules, tariff,
 * guarantees) read by the AI into a DRAFT of one product's rules; people review it, edit it, and someone
 * allowed to change the rules who did not write the draft approves it (four eyes). Approval publishes it
 * through the tenants module, as any other change: validated, numbered, in the history and the audit trail.
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (merge, what changed, statuses, four eyes; PDF checks), application/ (use cases, ports),
 * infrastructure/ (Firestore store, the PDF reader), interface/ (the `productImport` callable).
 */

const { makeDraftUseCases } = require('./application/useCases/drafts');
const { createProductImportController } = require('./interface/productImportController');
const { createFirestoreDraftStore, createMemoryDraftStore } = require('./infrastructure/firestoreDraftStore');
const { createPdfExtractor } = require('./infrastructure/pdfExtractor');
const { STATUS, mergeExtraction, changedSections, rebase, refusal } = require('./domain/draft');
const { MAX_PDF_BYTES, checkPdf } = require('./domain/pdf');
const { newId: defaultNewId } = require('../../shared/crypto');

const nodeCodec = { decodeBase64: (s) => Buffer.from(s, 'base64') };

/**
 * @param authorize  ({ caller, tenantId, permission, reason }) -> access context (auth module)
 * @param rules      { get, publish, validate, lines } (tenants module; see application/ports.js)
 * @param files      storage: save(path, bytes, type), getSignedUrl(path)
 * @param extractor  { extract({ pdf, line, current }) } (createPdfExtractor with Gemini)
 */
function createProductImportModule({ authorize, rules, files, extractor, store, codec = nodeCodec, now = () => new Date(), newId = defaultNewId, logger = console }) {
  if (typeof authorize !== 'function' || !rules || !files || !extractor || !store) throw new Error('createProductImportModule needs authorize, rules, files, extractor and store.');
  const api = makeDraftUseCases({ authorizer: { authorize }, rules, store, files, extractor, codec, clock: { now }, newId, logger });
  api.handle = createProductImportController(api);
  return api;
}

module.exports = {
  createProductImportModule, createFirestoreDraftStore, createMemoryDraftStore, createPdfExtractor,
  STATUS, MAX_PDF_BYTES, checkPdf, mergeExtraction, changedSections, rebase, refusal,
};

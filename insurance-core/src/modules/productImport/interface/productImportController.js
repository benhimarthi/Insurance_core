'use strict';

const { AppError } = require('../../../shared/errors');

/**
 * The `productImport` callable:
 *   import { tenantId, line, fileName, pdf (base64) }      list { tenantId, line? }      get { tenantId, id }
 *   update { tenantId, id, config }   rebase { tenantId, id }   submit { tenantId, id, note? }   withdraw { tenantId, id }
 *   approve { tenantId, id, note? }   sendBack { tenantId, id, note }   discard { tenantId, id }
 * Platform staff add `reason` (their access to an insurer is audited).
 */
function createProductImportController(api) {
  const actions = {
    import: ({ c, d }) => api.importPdf({ ...c, line: d.line, fileName: d.fileName, pdf: d.pdf }),
    list: ({ c, d }) => api.listDrafts({ ...c, line: d.line }),
    get: ({ c, d }) => api.getDraft({ ...c, id: d.id }),
    update: ({ c, d }) => api.updateDraft({ ...c, id: d.id, config: d.config }),
    rebase: ({ c, d }) => api.rebaseDraft({ ...c, id: d.id }),
    submit: ({ c, d }) => api.submitDraft({ ...c, id: d.id, note: d.note }),
    withdraw: ({ c, d }) => api.withdrawDraft({ ...c, id: d.id }),
    approve: ({ c, d }) => api.approveDraft({ ...c, id: d.id, note: d.note }),
    sendBack: ({ c, d }) => api.sendBackDraft({ ...c, id: d.id, note: d.note }),
    discard: ({ c, d }) => api.discardDraft({ ...c, id: d.id }),
  };
  return async function handle({ auth, data }) {
    const d = data || {};
    const action = Object.prototype.hasOwnProperty.call(actions, d.action) ? actions[d.action] : null;
    if (!action) throw new AppError('invalid-argument', 'Unknown action.');
    return action({ d, c: { caller: auth, tenantId: d.tenantId, reason: d.reason } });
  };
}

module.exports = { createProductImportController };

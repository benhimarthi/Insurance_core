'use strict';

const { AppError } = require('../../../shared/errors');

/**
 * The `discussion` callable:
 *   list { tenantId, caseId }   people { tenantId }   fileLink { tenantId, caseId, commentId, index }
 *   post { tenantId, caseId, text, mentions: [uid], files: [{ name, type, data (base64) }], lang? }
 */
function createDiscussionController(api) {
  const actions = {
    list: ({ c, d }) => api.listThread({ ...c, caseId: d.caseId }),
    people: ({ c }) => api.listPeople(c),
    post: ({ c, d }) => api.postComment({ ...c, caseId: d.caseId, text: d.text, mentions: d.mentions, files: d.files, lang: d.lang }),
    fileLink: ({ c, d }) => api.fileLink({ ...c, caseId: d.caseId, commentId: d.commentId, index: d.index }),
  };
  return async function handle({ auth, data }) {
    const d = data || {};
    const action = Object.prototype.hasOwnProperty.call(actions, d.action) ? actions[d.action] : null;
    if (!action) throw new AppError('invalid-argument', 'Unknown action.');
    return action({ d, c: { caller: auth, tenantId: d.tenantId, reason: d.reason } });
  };
}

module.exports = { createDiscussionController };

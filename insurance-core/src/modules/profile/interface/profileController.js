'use strict';

const { AppError } = require('../../../shared/errors');

/** The `profile` callable: me, update { changes }, setPhoto { photo (data URL) | null }, colleagues { tenantId, uids, reason? }. */
function createProfileController(api) {
  const actions = {
    me: ({ c }) => api.getMyProfile(c),
    update: ({ c, d }) => api.updateMyProfile({ ...c, changes: d.changes }),
    setPhoto: ({ c, d }) => api.setMyPhoto({ ...c, photo: d.photo }),
    colleagues: ({ c, d }) => api.getColleagues({ ...c, tenantId: d.tenantId, uids: d.uids, reason: d.reason }),
  };
  return async function handle({ auth, data }) {
    const d = data || {};
    const action = Object.prototype.hasOwnProperty.call(actions, d.action) ? actions[d.action] : null;
    if (!action) throw new AppError('invalid-argument', 'Unknown action.');
    return action({ d, c: { caller: auth } });
  };
}

module.exports = { createProfileController };

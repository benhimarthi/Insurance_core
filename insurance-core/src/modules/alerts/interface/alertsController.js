'use strict';

const { AppError } = require('../../../shared/errors');

/** The `alerts` callable (platform team): get, setRecipients { emails, reason }, sendTest { to? }. */
function createAlertsController(api) {
  const actions = {
    get: ({ c }) => api.getAlertSettings(c),
    setRecipients: ({ c, d }) => api.setAlertRecipients({ ...c, emails: d.emails, reason: d.reason }),
    sendTest: ({ c, d }) => api.sendAlertTest({ ...c, to: d.to }),
  };
  return async function handle({ auth, data }) {
    const d = data || {};
    const action = Object.prototype.hasOwnProperty.call(actions, d.action) ? actions[d.action] : null;
    if (!action) throw new AppError('invalid-argument', 'Unknown action.');
    return action({ d, c: { caller: auth } });
  };
}

module.exports = { createAlertsController };

'use strict';

const { createWaSenderAdapter } = require('./wasender');
const { createCloudApiAdapter } = require('./cloudApi');
const { createWaSenderAccount } = require('./wasenderAccount');

/** Builds the adapter for an insurer's stored settings. `factories` replaces providers in tests. */
function createProviders({ fetchImpl = fetch, graphVersion, factories = {}, accounts = {} } = {}) {
  const make = {
    wasender: (s) => createWaSenderAdapter({ ...s.credentials, fetchImpl }),
    cloud_api: (s) => createCloudApiAdapter({ ...s.credentials, phoneNumberId: s.phoneNumberId, graphVersion, fetchImpl }),
    ...factories,
  };
  const makeAccount = { wasender: (token) => createWaSenderAccount({ token, fetchImpl }), ...accounts };
  return {
    /** The provider's account API (session creation and QR linking), or null if it has none. */
    account(provider, token) {
      return Object.prototype.hasOwnProperty.call(makeAccount, provider) ? makeAccount[provider](token) : null;
    },
    create(stored) {
      const f = Object.prototype.hasOwnProperty.call(make, stored.provider) ? make[stored.provider] : null;
      if (!f) throw new Error(`unknown WhatsApp provider ${stored.provider}`);
      return f(stored);
    },
  };
}

module.exports = { createProviders };

'use strict';

const { createWaSenderAdapter } = require('./wasender');
const { createCloudApiAdapter } = require('./cloudApi');

/** Builds the adapter for an insurer's stored settings. `factories` replaces providers in tests. */
function createProviders({ fetchImpl = fetch, graphVersion, factories = {} } = {}) {
  const make = {
    wasender: (s) => createWaSenderAdapter({ ...s.credentials, fetchImpl }),
    cloud_api: (s) => createCloudApiAdapter({ ...s.credentials, phoneNumberId: s.phoneNumberId, graphVersion, fetchImpl }),
    ...factories,
  };
  return {
    create(stored) {
      const f = Object.prototype.hasOwnProperty.call(make, stored.provider) ? make[stored.provider] : null;
      if (!f) throw new Error(`unknown WhatsApp provider ${stored.provider}`);
      return f(stored);
    },
  };
}

module.exports = { createProviders };

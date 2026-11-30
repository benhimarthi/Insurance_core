'use strict';

/**
 * Offline reader for demos and tests. The scenario comes from attachment.demoFixture, or from the
 * file name (demo_id_ok.jpg). Anything else is an unrecognised document.
 * All fictional. Dates assume the demo "today" is November 2026 (driver born 1988, car from 2022).
 * Home insurance: a proof of address (title deed, lease or bill) in the same person's name, or someone else's.
 */
const DEMO_FIXTURES = Object.freeze({
  demo_id_ok: { type: 'national_id', confidence: 0.95, fields: { fullName: 'Amine Benali', birthDate: '1988-05-14', expiryDate: '2031-02-01' } },
  demo_id_blurry: { type: 'national_id', confidence: 0.3, fields: { fullName: 'Amine Benali', birthDate: '1988-05-14', expiryDate: '2031-02-01' } },
  demo_id_expired: { type: 'national_id', confidence: 0.94, fields: { fullName: 'Amine Benali', birthDate: '1988-05-14', expiryDate: '2024-02-01' } },
  demo_id_other_age: { type: 'national_id', confidence: 0.95, fields: { fullName: 'Amine Benali', birthDate: '1971-03-02', expiryDate: '2031-02-01' } },
  demo_registration_ok: { type: 'vehicle_registration', confidence: 0.92, fields: { ownerName: 'BENALI Amine', plate: '12345-A-6', firstRegistrationDate: '2022-03-10', make: 'Dacia', model: 'Sandero' } },
  demo_registration_other_owner: { type: 'vehicle_registration', confidence: 0.92, fields: { ownerName: 'IDRISSI Zahra', plate: '12345-A-6', firstRegistrationDate: '2022-03-10', make: 'Dacia', model: 'Sandero' } },
  demo_registration_old: { type: 'vehicle_registration', confidence: 0.92, fields: { ownerName: 'BENALI Amine', plate: '12345-A-6', firstRegistrationDate: '2014-06-01', make: 'Dacia', model: 'Logan' } },
  demo_address_ok: { type: 'proof_of_address', confidence: 0.9, fields: { holderName: 'BENALI Amine', address: '12 rue Ibn Sina, Agdal', city: 'Rabat', issueDate: '2026-10-05' } },
  demo_address_other_holder: { type: 'proof_of_address', confidence: 0.9, fields: { holderName: 'IDRISSI Zahra', address: '12 rue Ibn Sina, Agdal', city: 'Rabat', issueDate: '2026-10-05' } },
  demo_registration_fuzzy: { type: 'vehicle_registration', confidence: 0.6, fields: { ownerName: 'BENALI Amine', plate: '12345-A-6', firstRegistrationDate: '2022-03-10' } },
});

function createDemoDocumentReader({ fixtures = DEMO_FIXTURES } = {}) {
  return {
    async read({ attachment }) {
      const key = attachment.demoFixture || (attachment.filename || '').replace(/\.[^.]+$/, '');
      return Object.prototype.hasOwnProperty.call(fixtures, key) ? fixtures[key] : { type: 'unknown', fields: {}, confidence: 0.1 };
    },
  };
}

module.exports = { DEMO_FIXTURES, createDemoDocumentReader };

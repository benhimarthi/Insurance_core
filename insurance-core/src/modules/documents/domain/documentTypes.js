'use strict';

/**
 * The documents the platform can read, the fields extracted from each, and their names.
 * Data minimisation: only these fields are extracted; audit events never contain their values.
 */

const L = (fr, en, darija) => ({ fr, en, darija });

const DOCUMENT_TYPES = Object.freeze({
  national_id: {
    label: L('Carte nationale d’identité', 'National ID card', 'البطاقة الوطنية'),
    fields: { fullName: { type: 'string' }, birthDate: { type: 'date' }, expiryDate: { type: 'date' } },
  },
  vehicle_registration: {
    label: L('Carte grise', 'Vehicle registration', 'البطاقة الرمادية'),
    fields: {
      ownerName: { type: 'string' },
      plate: { type: 'string' },
      firstRegistrationDate: { type: 'date' },
      make: { type: 'string', optional: true },
      model: { type: 'string', optional: true },
    },
  },
});

const DOCUMENT_TYPE_IDS = Object.freeze(Object.keys(DOCUMENT_TYPES));

const labelOf = (type, lang) => {
  const spec = DOCUMENT_TYPES[type];
  return spec ? spec.label[lang] || spec.label.fr : type;
};

/** Field names per type, as the reader is asked to return them. */
const fieldSpec = () => Object.fromEntries(Object.entries(DOCUMENT_TYPES).map(([type, def]) => [type, Object.keys(def.fields)]));

/** The documents an insurer's rules ask for, and those a case does not have yet. */
const requiredTypes = (config) => (config.documents && config.documents.required) || [];
const missingTypes = (caseDoc, config) => requiredTypes(config).filter((t) => !(caseDoc.documents && caseDoc.documents[t]));

module.exports = { DOCUMENT_TYPES, DOCUMENT_TYPE_IDS, labelOf, fieldSpec, requiredTypes, missingTypes };

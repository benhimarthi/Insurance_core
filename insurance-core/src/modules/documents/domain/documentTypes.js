'use strict';

const { documentsOf, TEMPLATES } = require('../../../shared/product');

/**
 * The documents an insurer may ask for are DATA: the product definition's `documents` (its own, or
 * the line's template, config/products/<line>.json). Each gives its name in each language and the
 * fields to read. Data minimisation: only those fields are read; audit events never contain values.
 * Which ones are required: documents.required in the insurer's rules.
 */

/** type -> { type, label, fields: [{ name, type, optional, rule }] } for this config. */
function catalogueOf(config) {
  return new Map(documentsOf(config).map((d) => [d.type, d]));
}

const labelOf = (type, lang, config) => {
  const spec = catalogueOf(config).get(type);
  return spec ? spec.label[lang] || spec.label.fr : type;
};

/** Field names per type, as the reader is asked to return them. */
const fieldSpec = (config) => Object.fromEntries(documentsOf(config).map((d) => [d.type, d.fields.map((f) => f.name)]));

/** What each type is, for the reader: { national_id: "Carte nationale d’identité / National ID card" }. */
const typeNames = (config) => Object.fromEntries(documentsOf(config).map((d) => [d.type, [d.label.fr, d.label.en].filter(Boolean).join(' / ')]));

/** The documents an insurer's rules ask for, and those a case does not have yet. */
const requiredTypes = (config) => (config.documents && config.documents.required) || [];
const missingTypes = (caseDoc, config) => requiredTypes(config).filter((t) => !(caseDoc.documents && caseDoc.documents[t]));

/** The types the platform's car template describes (for tools and tests). */
const DOCUMENT_TYPE_IDS = Object.freeze(TEMPLATES.motor.documents.map((d) => d.type));

module.exports = { catalogueOf, DOCUMENT_TYPE_IDS, labelOf, fieldSpec, typeNames, requiredTypes, missingTypes };

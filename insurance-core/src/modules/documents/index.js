'use strict';

/**
 * Documents module: reading the customer's documents and checking them.
 *   - which documents an insurer asks for (its rules), their names in each language
 *   - reading a photo or scan through a DocumentReader (vision model; demo fixtures for demo insurers)
 *   - accepting a reading (right type, readable, valid dates, not expired)
 *   - cross-checking the documents with the declared answers and with each other (flags for review)
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (types, acceptance, cross-checks: pure rules), application/ (the reader port and
 * the read use case), infrastructure/ (vision reader, demo reader). Storing the files and deleting
 * them after the retention period stay with the conversation module, which receives them.
 */

const { catalogueOf, DOCUMENT_TYPE_IDS, labelOf, fieldSpec, typeNames, requiredTypes, missingTypes } = require('./domain/documentTypes');
const { acceptDocument } = require('./domain/acceptance');
const { crossCheck } = require('./domain/crossCheck');
const { nameSimilarity } = require('./domain/names');
const { parseDate, yearsBetween } = require('./domain/dates');
const { makeReadDocument } = require('./application/useCases/readDocument');
const { createVisionDocumentReader } = require('./infrastructure/visionReader');
const { createDemoDocumentReader, DEMO_FIXTURES } = require('./infrastructure/demoReader');

/**
 * @param reader      DocumentReader for real documents (see application/ports.js)
 * @param demoReader  optional DocumentReader for demo scenarios (attachment.demoFixture)
 * @returns the port the conversation module expects as `documents`
 */
function createDocumentsModule({ reader, demoReader = null, logger = console } = {}) {
  if (!reader || typeof reader.read !== 'function') throw new Error('createDocumentsModule needs a reader with a read() method.');
  if (demoReader && typeof demoReader.read !== 'function') throw new Error('demoReader must have a read() method.');
  return {
    requiredTypes,
    missingTypes,
    labelOf,
    process: ((read) => ({ config, ...args }) => read({ ...args, fieldSpec: fieldSpec(config), names: typeNames(config) }))(makeReadDocument({ reader, demoReader, logger })),
    accept: acceptDocument,
    crossCheck,
  };
}

module.exports = {
  createDocumentsModule, createVisionDocumentReader, createDemoDocumentReader, DEMO_FIXTURES,
  catalogueOf, DOCUMENT_TYPE_IDS,
  // pure rules, for tests and tools
  acceptDocument, crossCheck, nameSimilarity, parseDate, yearsBetween, labelOf, requiredTypes, missingTypes,
};

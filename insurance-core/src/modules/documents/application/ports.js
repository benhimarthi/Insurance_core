'use strict';

/**
 * Ports of the documents module.
 *
 * @typedef {object} DocumentReader   reads a photo or scan (vision model, OCR service, demo fixtures)
 * @property {(args: {attachment, expectedTypes: string[], language: string}) => Promise<{type, fields, confidence}>} read
 *   attachment: { mimeType, filename?, storagePath?, data?, demoFixture? }
 *   May be wrong, and may throw: the result is always validated (domain/acceptance.js), and a reader
 *   failure counts as an unreadable document, so the customer is asked to send it again.
 */

module.exports = {};

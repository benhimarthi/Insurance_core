'use strict';

/**
 * Ports of the productImport module (provided in index.js):
 *
 * @typedef {object} Authorizer   authorize({ caller, tenantId, permission, reason }) -> { uid, email, role, permissions }
 * @typedef {object} RulesPort    the tenants module, acting as the caller (its own permission checks apply):
 *   get({ caller, tenantId, line, reason }) -> { config|null, template|null, revision }
 *   publish({ caller, tenantId, line, config, expectedRevision, reason }) -> { revision }
 *   validate(config, line) -> { ok, errors: [{ path, message }] }
 *   lines: string[]            the products the platform offers
 * @typedef {object} DraftStore
 *   create(tenantId, draft), get(tenantId, id), list(tenantId, limit),
 *   mutate(tenantId, id, (draft) => nextDraft)   in a transaction: the function sees the latest version
 * @typedef {object} FileStore    save(path, bytes, contentType), getSignedUrl(path)
 * @typedef {object} Extractor    extract({ pdf (bytes), line, current (rules) }) -> { product?, rules?, notes? }
 */
module.exports = {};

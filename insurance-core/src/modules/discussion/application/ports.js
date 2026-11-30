'use strict';

/**
 * Ports of the discussion module (provided in index.js):
 * @typedef {object} Authorizer  authorize({ caller, tenantId, permission, reason }) -> { uid, email, role }
 * @typedef {object} Cases       exists(tenantId, caseId) -> boolean
 * @typedef {object} History     append(tenantId, caseId, event)   the case's audit trail (shared case record)
 * @typedef {object} Store       list(tenantId, caseId, limit) oldest first, get(tenantId, caseId, id), add(tenantId, caseId, comment)
 * @typedef {object} Files       save(path, bytes, type), getSignedUrl(path)
 * @typedef {object} Directory   people(tenantId) -> [{ uid, email, name, photo? }]  active members who can read cases
 * @typedef {object} Mailer      send({ to: [email], subject, text, html, idempotencyKey })   optional
 * @typedef {object} Links       caseUrl(tenantId, caseId), insurerName(tenantId) -> Promise<string>
 */
module.exports = {};

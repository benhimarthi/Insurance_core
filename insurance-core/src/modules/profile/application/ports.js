'use strict';

/**
 * Ports of the profile module.
 * @typedef {object} ProfileStore     { get(uid), getMany(uids) -> { uid: profile }, save(uid, patch, at) }   patch values null = delete
 * @typedef {object} Identity         the auth module: authenticate({ auth }) -> { uid, email }, authorize(...), memberUids(tenantId)
 * @typedef {object} NameSync         optional: setDisplayName(uid, name|null) (the sign-in account shows the name)
 * @typedef {object} Codec            { decodeBase64(b64) -> bytes }
 */
module.exports = {};

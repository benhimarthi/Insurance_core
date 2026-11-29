'use strict';

/**
 * Profile module: each staff member's own profile (photo, name, job title, phone, address, language),
 * every field optional. Colleagues at the same insurer see the photo, name and job title; the rest is
 * private to the person. The name also becomes the sign-in account's display name.
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (fields, validation, who sees what; photo checks), application/ (use cases),
 * infrastructure/ (Firestore store, Firebase Auth name sync), interface/ (the `profile` callable).
 */

const { makeProfileUseCases } = require('./application/useCases/profile');
const { createProfileController } = require('./interface/profileController');
const { createFirestoreProfileStore, createMemoryProfileStore, createFirebaseNameSync, nodeCodec } = require('./infrastructure/firestoreProfileStore');
const { FIELDS, validateProfilePatch } = require('./domain/profile');
const { MAX_BYTES, checkPhoto } = require('./domain/photo');

/**
 * @param identity  { authenticate({ auth }), authorize({ caller, tenantId, permission, reason }), memberUids(tenantId) }
 *                  from the auth module (wired in index.js)
 */
function createProfileModule({ store, identity, nameSync = null, codec = nodeCodec, now = () => new Date(), logger = console }) {
  if (!store || !identity) throw new Error('createProfileModule needs a store and the identity port.');
  const api = makeProfileUseCases({ store, identity, nameSync, codec, clock: { now }, logger });
  api.handle = createProfileController(api);
  return api;
}

module.exports = {
  createProfileModule, createFirestoreProfileStore, createMemoryProfileStore, createFirebaseNameSync,
  FIELDS, MAX_PHOTO_BYTES: MAX_BYTES, validateProfilePatch, checkPhoto,
};

'use strict';

/**
 * discussion module: the internal discussion of each case. Staff write to each other (never to the
 * customer), mention colleagues (who get an e-mail with a link, never the text) and attach files. Each
 * message is part of the case's record: kept, never edited, and listed in the case's history.
 * This file is the composition root and the only public entry point.
 *
 * Layers: domain/ (message rules, files, the mention e-mail), application/ (use cases, ports),
 * infrastructure/ (Firestore store), interface/ (the `discussion` callable).
 */

const { makeDiscussionUseCases, STAFF_COMMENT } = require('./application/useCases/discussion');
const { createDiscussionController } = require('./interface/discussionController');
const { createFirestoreDiscussionStore, createMemoryDiscussionStore } = require('./infrastructure/firestoreDiscussionStore');
const { validateComment, mentionEmail, FILE_TYPES, MAX_FILES, MAX_FILE_BYTES } = require('./domain/comment');
const { newId: defaultNewId } = require('../../shared/crypto');

const nodeCodec = { decodeBase64: (s) => Buffer.from(s, 'base64') };

/** See application/ports.js for authorize, cases, history, store, files, directory, mailer, links. */
function createDiscussionModule({ authorize, cases, history, store, files, directory, mailer = null, links, codec = nodeCodec, now = () => new Date(), newId = defaultNewId, logger = console }) {
  if (typeof authorize !== 'function' || !cases || !history || !store || !files || !directory || !links) {
    throw new Error('createDiscussionModule needs authorize, cases, history, store, files, directory and links.');
  }
  const api = makeDiscussionUseCases({ authorizer: { authorize }, cases, history, store, files, directory, mailer, links, codec, clock: { now }, newId, logger });
  api.handle = createDiscussionController(api);
  return api;
}

module.exports = {
  createDiscussionModule, createFirestoreDiscussionStore, createMemoryDiscussionStore,
  validateComment, mentionEmail, FILE_TYPES, MAX_FILES, MAX_FILE_BYTES, STAFF_COMMENT,
};

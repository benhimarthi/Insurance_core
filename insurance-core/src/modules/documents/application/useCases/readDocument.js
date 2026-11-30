'use strict';

const UNREADABLE = Object.freeze({ type: 'unknown', fields: {}, confidence: 0 });

/**
 * Picks the reader for an attachment and never fails: a reader error or a malformed answer becomes
 * an unreadable document. Demo scenarios (attachment.demoFixture, which the conversation module only
 * keeps for demo insurers) go to the demo reader when there is one.
 */
function makeReadDocument({ reader, demoReader = null, logger = console }) {
  return async function readDocument({ attachment, expectedTypes, language, fieldSpec = {}, names = {} }) {
    const chosen = attachment && attachment.demoFixture && demoReader ? demoReader : reader;
    try {
      const out = await chosen.read({ attachment, expectedTypes, language, fieldSpec, names });
      if (!out || typeof out !== 'object' || Array.isArray(out)) return { ...UNREADABLE };
      return { type: out.type, fields: out.fields && typeof out.fields === 'object' ? out.fields : {}, confidence: Number(out.confidence) || 0 };
    } catch (err) {
      logger.error(`document reader failed: ${err.message}`); // no file content or extracted values in logs
      return { ...UNREADABLE };
    }
  };
}

module.exports = { makeReadDocument, UNREADABLE };

'use strict';

const { AppError } = require('../../../../shared/errors');
const { TENANT_ID_RE, ID_RE } = require('../../../../shared/ids');
const { ACTOR, newEvent } = require('../../../../shared/cases');
const { validateComment, filePath, commentView, mentionEmail } = require('../../domain/comment');

const THREAD_LIMIT = 300;
const STAFF_COMMENT = 'staff_comment';

/**
 * The internal discussion of a case. Reading needs case:read (auditors too); writing needs case:comment.
 * Each message is also an entry of the case's history (who, when, how many mentions and files: the
 * text itself stays in the thread). People mentioned get an e-mail with a link, never the text.
 */
function makeDiscussionUseCases({ authorizer, cases, history, store, files, directory, mailer = null, links, codec, clock, newId, logger = console }) {
  const requireIds = (tenantId, caseId) => {
    if (!TENANT_ID_RE.test(tenantId || '')) throw new AppError('invalid-argument', 'Invalid tenant.');
    if (!ID_RE.test(caseId || '')) throw new AppError('invalid-argument', 'Invalid caseId.');
  };
  async function open({ caller, tenantId, caseId, reason, permission }) {
    requireIds(tenantId, caseId);
    const ctx = await authorizer.authorize({ caller, tenantId, permission, reason });
    if (!(await cases.exists(tenantId, caseId))) throw new AppError('not-found', 'CASE_NOT_FOUND');
    return ctx;
  }

  async function listThread({ caller, tenantId, caseId, reason }) {
    await open({ caller, tenantId, caseId, reason, permission: 'case:read' });
    return { comments: (await store.list(tenantId, caseId, THREAD_LIMIT)).map(commentView) };
  }

  /** Who can be mentioned: colleagues of this insurer who can read cases. */
  async function listPeople({ caller, tenantId, reason }) {
    if (!TENANT_ID_RE.test(tenantId || '')) throw new AppError('invalid-argument', 'Invalid tenant.');
    await authorizer.authorize({ caller, tenantId, permission: 'case:read', reason });
    return { people: (await directory.people(tenantId)).map((p) => ({ uid: p.uid, name: p.name || null, email: p.email || null, photo: p.photo || null })) };
  }

  async function postComment({ caller, tenantId, caseId, text, mentions, files: attached, lang, reason }) {
    const ctx = await open({ caller, tenantId, caseId, reason, permission: 'case:comment' });
    const v = validateComment({ text, mentions, files: attached }, codec.decodeBase64);
    if (!v.ok) throw new AppError('invalid-argument', v.issue);
    const people = await directory.people(tenantId);
    const byUid = new Map(people.map((p) => [p.uid, p]));
    const me = byUid.get(ctx.uid);
    const mentioned = v.value.mentions.filter((uid) => byUid.has(uid)); // only colleagues who can read the case

    const id = newId();
    const at = clock.now().toISOString();
    const stored = [];
    for (let i = 0; i < v.value.files.length; i += 1) {
      const f = v.value.files[i];
      const path = filePath(tenantId, caseId, id, i, f.type);
      await files.save(path, f.bytes, f.type);
      stored.push({ name: f.name, type: f.type, size: f.bytes.length, path });
    }
    const comment = {
      id, at, text: v.value.text, mentions: mentioned, files: stored,
      author: { uid: ctx.uid, email: ctx.email || null, name: (me && me.name) || null, role: ctx.role },
    };
    await store.add(tenantId, caseId, comment);
    await history.append(tenantId, caseId, {
      ...newEvent({ type: STAFF_COMMENT, actor: { kind: ACTOR.HUMAN, id: ctx.uid }, payload: { commentId: id, role: ctx.role, mentions: mentioned.length, files: stored.length } }),
      at,
    });

    // mention e-mails: after the message is saved; a failure never loses the message
    let notified = 0;
    const failed = [];
    const to = mentioned.filter((uid) => uid !== ctx.uid).map((uid) => byUid.get(uid)).filter((p) => p && p.email);
    if (to.length && mailer) {
      let insurer = tenantId;
      try { insurer = (await links.insurerName(tenantId)) || tenantId; } catch { /* the id will do */ }
      const mail = mentionEmail({ author: comment.author, insurer, caseId, link: links.caseUrl(tenantId, caseId), lang: lang === 'en' ? 'en' : 'fr' });
      for (const p of to) {
        try { await mailer.send({ to: [p.email], ...mail, idempotencyKey: `mention-${tenantId}-${id}-${p.uid}` }); notified += 1; } catch (err) {
          failed.push(p.uid);
          logger.error(`discussion: mention e-mail not sent (${String(err.message).slice(0, 160)})`); // no address, no text
        }
      }
    }
    return { comment: commentView(comment), notified, notDelivered: failed };
  }

  async function fileLink({ caller, tenantId, caseId, commentId, index, reason }) {
    await open({ caller, tenantId, caseId, reason, permission: 'case:read' });
    if (!ID_RE.test(commentId || '') || !Number.isInteger(index)) throw new AppError('invalid-argument', 'Invalid file.');
    const c = await store.get(tenantId, caseId, commentId);
    const f = c && c.files && c.files[index];
    if (!f) throw new AppError('not-found', 'FILE_NOT_FOUND');
    return { url: await files.getSignedUrl(f.path), name: f.name, type: f.type };
  }

  return { listThread, listPeople, postComment, fileLink };
}

module.exports = { makeDiscussionUseCases, STAFF_COMMENT };

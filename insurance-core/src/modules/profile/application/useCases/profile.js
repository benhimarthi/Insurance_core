'use strict';

const { AppError } = require('../../../../shared/errors');
const { validateProfilePatch, selfView, colleagueView } = require('../../domain/profile');
const { checkPhoto } = require('../../domain/photo');

const MAX_COLLEAGUES = 200;

function makeProfileUseCases({ store, identity, nameSync = null, codec, clock, logger }) {
  async function syncName(uid, name) {
    if (!nameSync) return;
    try { await nameSync.setDisplayName(uid, name); } catch (err) { logger.error(`profile: display name not synced (${err.message})`); } // the profile is the source
  }

  async function getMyProfile({ caller }) {
    const me = await identity.authenticate({ auth: caller });
    return selfView(await store.get(me.uid), { email: me.email });
  }

  async function updateMyProfile({ caller, changes }) {
    const me = await identity.authenticate({ auth: caller });
    const v = validateProfilePatch(changes);
    if (!v.ok) throw new AppError('invalid-argument', 'PROFILE_INVALID', { errors: v.errors });
    await store.save(me.uid, v.value, clock.now().toISOString());
    if ('displayName' in v.value) await syncName(me.uid, v.value.displayName);
    return selfView(await store.get(me.uid), { email: me.email });
  }

  async function setMyPhoto({ caller, photo }) {
    const me = await identity.authenticate({ auth: caller });
    if (photo === null || photo === '') {
      await store.save(me.uid, { photo: null }, clock.now().toISOString());
    } else {
      const c = checkPhoto(photo, codec.decodeBase64);
      if (!c.ok) throw new AppError('invalid-argument', c.issue);
      await store.save(me.uid, { photo: c.dataUrl }, clock.now().toISOString());
    }
    return selfView(await store.get(me.uid), { email: me.email });
  }

  /** Photo, name and job title of an insurer's members, for whoever may see its member list. */
  async function getColleagues({ caller, tenantId, uids, reason }) {
    await identity.authorize({ caller, tenantId, permission: 'members:read', reason });
    const wanted = [...new Set((Array.isArray(uids) ? uids : []).map(String))].slice(0, MAX_COLLEAGUES);
    const members = new Set(await identity.memberUids(tenantId));
    const allowed = wanted.filter((u) => members.has(u)); // never someone outside this insurer
    const profiles = await store.getMany(allowed);
    return { profiles: allowed.map((u) => colleagueView(u, profiles[u])) };
  }

  return { getMyProfile, updateMyProfile, setMyPhoto, getColleagues };
}

module.exports = { makeProfileUseCases };

import { readsViaPlatform } from './platformReads.js';

/**
 * Client of the `profile` callable. One's own profile needs nothing special; colleagues' photos and
 * names follow the member list's rule (platform staff: the session's read reason).
 */
export function createProfileApi({ call, readReason, getActive }) {
  const p = (payload) => call('profile', payload);
  return {
    me: () => p({ action: 'me' }),
    update: (changes) => p({ action: 'update', changes }),
    setPhoto: (photo) => p({ action: 'setPhoto', photo }),
    async colleagues(tenantId, uids) {
      const active = getActive();
      const reason = active && active.tenantId === tenantId && readsViaPlatform(active, 'members:read') ? await readReason() : undefined;
      return p({ action: 'colleagues', tenantId, uids, reason });
    },
  };
}

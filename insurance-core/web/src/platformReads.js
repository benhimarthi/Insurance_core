/**
 * Platform staff reading an insurer's data through their platform role must give a reason (the server
 * requires it and keeps it in the audit trail). This asks for it at most ONCE per insurer per browser
 * session, and only when the person chooses to open such a page (see PlatformReadGate).
 * Changes are not covered: each one carries its own note.
 *
 * Kept in sessionStorage per user and insurer: it survives a reload, ends with the tab, and a
 * different account in the same tab never reuses it.
 */
export const MIN_REASON = 5;

export function createPlatformReads({ ask, getUid = () => null, storage = null }) {
  const memory = new Map();
  const key = (tenantId) => `platformReadReason.${getUid() || 'anon'}.${tenantId}`;
  const read = (tenantId) => {
    if (memory.has(key(tenantId))) return memory.get(key(tenantId));
    try { const v = storage && storage.getItem(key(tenantId)); return v || null; } catch { return null; }
  };
  const valid = (r) => typeof r === 'string' && r.trim().length >= MIN_REASON;

  return {
    /** Already given for this insurer in this session? */
    has: (tenantId) => valid(read(tenantId)),

    /** The session's reason for this insurer; asks once if there is none. Null if the person cancels. */
    async reasonFor(tenantId, action = 'read') {
      const known = read(tenantId);
      if (valid(known)) return known;
      const given = await ask(action);
      if (!valid(given)) return null;
      const reason = given.trim();
      memory.set(key(tenantId), reason);
      try { if (storage) storage.setItem(key(tenantId), reason); } catch { /* memory is enough */ }
      return reason;
    },
  };
}

/**
 * Does reading with this permission at the active insurer go through the platform role?
 * active: the tenant store's choice { access, platformOnly }.
 */
export function readsViaPlatform(active, permission) {
  if (!active) return false;
  return active.access === 'platform' || (Array.isArray(active.platformOnly) && active.platformOnly.includes(permission));
}

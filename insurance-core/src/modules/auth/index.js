'use strict';

/**
 * Auth module: staff authentication checks, roles, invitations and member management.
 * This file is its composition root and its ONLY public entry point: other modules and
 * index.js import from here, never from the layers inside.
 *
 * Layers (dependencies point inwards only):
 *   domain/          roles, permissions, access rules. Pure: no I/O, no Firebase
 *   application/     use cases + the ports they need (application/ports.js)
 *   infrastructure/  Firestore / Firebase Auth / crypto implementations of the ports
 *   interface/       Firebase identity translation and the `members` callable controller
 */

const { makeAuthorize } = require('./application/useCases/authorize');
const { makeInviteMember } = require('./application/useCases/inviteMember');
const { makeRevokeInvitation } = require('./application/useCases/revokeInvitation');
const { makeAcceptInvitation } = require('./application/useCases/acceptInvitation');
const { makeManageMember } = require('./application/useCases/manageMember');
const { makeQueries } = require('./application/useCases/queries');
const { makeBootstrapMember } = require('./application/useCases/bootstrapMember');
const { createFirestoreAuthStore } = require('./infrastructure/firestoreAuthStore');
const { createFirestoreTenantDirectory } = require('./infrastructure/firestoreTenantDirectory');
const { createFirebaseSessionRevoker } = require('./infrastructure/firebaseSessionRevoker');
const { createCryptoTokenService } = require('./infrastructure/cryptoTokenService');
const { identityFromFirebase } = require('./interface/firebaseIdentity');
const { requirePlatformRole } = require('./domain/accessPolicy');
const { AppError } = require('../../shared/errors');
const { createMembersController } = require('./interface/membersController');
const { PERMISSIONS } = require('./domain/permissions');
const { ROLES, TENANT_ROLES, can, isTenantRole, isPlatformRole } = require('./domain/roles');
const { INVITE_TTL_MS } = require('./domain/invitation');

/**
 * Wires the module. Pass `db` (and `authAdmin` to revoke sessions) for the Firebase setup, or
 * replace any port (store, tenants, sessions, tokens) with your own implementation.
 *
 * Every method takes the raw Firebase `auth` ({ uid, token }) as callables receive it.
 */
function createAuthModule({
  db, authAdmin = null, now = () => new Date(), requireMfa = true, logger = console,
  store = createFirestoreAuthStore(db),
  tenants = createFirestoreTenantDirectory(db),
  sessions = createFirebaseSessionRevoker(authAdmin),
  tokens = createCryptoTokenService(),
} = {}) {
  const clock = { now };
  const authorize = makeAuthorize({ store, requireMfa });
  const manage = makeManageMember({ authorize, store, sessions, clock, logger });
  const queries = makeQueries({ authorize, store, tenants, requireMfa });
  const useCases = {
    authorize,
    invite: makeInviteMember({ authorize, store, tokens, clock }),
    revokeInvitation: makeRevokeInvitation({ authorize, store, clock }),
    acceptInvitation: makeAcceptInvitation({ store, tokens, clock }),
    changeRole: manage.changeRole,
    setStatus: manage.setStatus,
    removeMember: manage.removeMember,
    listMembers: queries.listMembers,
    myTenants: queries.myTenants,
    allTenants: queries.allTenants,
  };

  // Public API: same use cases, taking Firebase's `auth` instead of an Identity.
  const api = {};
  for (const [name, useCase] of Object.entries(useCases)) {
    api[name] = ({ auth, ...rest } = {}) => useCase({ identity: identityFromFirebase(auth), ...rest });
  }
  api.bootstrapMember = makeBootstrapMember({ store, clock }); // scripts only, never over HTTP
  /** Platform-wide actions (no insurer): platform role, verified e-mail, MFA. Returns the identity. */
  api.authorizePlatform = async ({ auth }) => { const identity = identityFromFirebase(auth); if (!identity) throw new AppError('unauthenticated', 'Sign in first.'); requirePlatformRole({ identity, requireMfa }); return identity; };
  /** Actions on one's own data (profile): signed in, verified e-mail, second factor when required. */
  api.authenticate = async ({ auth }) => {
    const identity = identityFromFirebase(auth);
    if (!identity) throw new AppError('unauthenticated', 'Sign in first.');
    if (!identity.emailVerified) throw new AppError('permission-denied', 'EMAIL_NOT_VERIFIED');
    if (requireMfa && !identity.secondFactor) throw new AppError('permission-denied', 'MFA_REQUIRED');
    return identity;
  };
  /** Server-side only (profile): the uids of an insurer's members, any status. */
  api.memberUids = async (tenantId) => (await store.listMembers(tenantId)).map((m) => m.uid);
  /** Server-side only (alerts): the active administrators' e-mail addresses of an insurer. */
  api.tenantAdminEmails = async (tenantId) => (await store.listMembers(tenantId)).filter((m) => m.role === 'tenant_admin' && m.status === 'active' && m.email).map((m) => m.email);
  /** Server-side only (discussion): the active members who can read the insurer's cases (who can be mentioned). */
  api.caseReaders = async (tenantId) => (await store.listMembers(tenantId))
    .filter((m) => m.status === 'active' && can(m.role, 'case:read')).map((m) => ({ uid: m.uid, email: m.email || null, role: m.role }));
  api.handle = createMembersController(api);
  return api;
}

module.exports = { createAuthModule, PERMISSIONS, ROLES, TENANT_ROLES, can, isTenantRole, isPlatformRole, INVITE_TTL_MS };

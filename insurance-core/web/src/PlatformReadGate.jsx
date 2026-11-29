import { createContext, useContext, useState } from 'react';
import { useTenants } from 'insurance-dashboard-auth/react';
import { readsViaPlatform } from './platformReads.js';

const Ctx = createContext(null);
export const PlatformReadsProvider = ({ reads, children }) => <Ctx.Provider value={reads}>{children}</Ctx.Provider>;

const TEXT = {
  fr: {
    title: 'Accès équipe plateforme',
    body: 'Vous consultez cet assureur avec votre rôle équipe plateforme : un motif est demandé une fois pour cet assureur pendant cette session, et enregistré dans le journal d’audit.',
    open: 'Afficher', cancelled: 'Aucun motif indiqué : rien n’a été affiché.',
  },
  en: {
    title: 'Platform team access',
    body: 'You are viewing this insurer with your platform team role: a reason is asked once for this insurer during this session, and kept in the audit log.',
    open: 'Show', cancelled: 'No reason given: nothing was shown.',
  },
};

/**
 * Shows its children only once the platform reason for the active insurer is known. Opening a page
 * never pops the reason dialog by itself: the person clicks "Afficher" first. Members reading with
 * their own role, and anyone who already gave the reason this session, go straight through.
 */
export function PlatformReadGate({ permission, lang = 'fr', compact = false, children }) {
  const x = TEXT[lang] || TEXT.fr;
  const reads = useContext(Ctx);
  const { active } = useTenants();
  const tenantId = active && active.tenantId;
  const [, rerender] = useState(0);
  const [cancelled, setCancelled] = useState(false);

  if (!reads || !readsViaPlatform(active, permission) || reads.has(tenantId)) return children;

  async function open() {
    setCancelled(false);
    const reason = await reads.reasonFor(tenantId, permission);
    if (reason) rerender((n) => n + 1); else setCancelled(true);
  }
  const Tag = compact ? 'div' : 'section';
  return (
    <Tag className={`card platform-gate${compact ? ' compact' : ''}`}>
      <h2>{x.title}</h2>
      <p className="muted">{x.body}</p>
      <button type="button" onClick={open}>{x.open}</button>
      {cancelled && <p role="status" className="muted small">{x.cancelled}</p>}
    </Tag>
  );
}

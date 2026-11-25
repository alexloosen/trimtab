import { hasRole, type Role, type User } from '@trimtab/core/domain';
import { createContext, useContext } from 'react';
import type { TenantRef } from '../api.ts';

/** Whether the user may do what the given role may. The server enforces this; the UI only hides what would fail. */
export function can(user: User, role: Role): boolean {
  return hasRole(user.role, role);
}

export interface SessionState {
  user: User;
  /** The tenant this session works in (ADR 0022). */
  tenant: TenantRef;
  /** Logs out of this tenant only. */
  logout: () => Promise<void>;
  /** Works in another tenant this browser is logged in to. */
  switchTenant: (id: string) => void;
  /** Shows the login for another tenant, keeping this session. */
  addTenant: () => void;
}

export const SessionContext = createContext<SessionState | null>(null);

/** The logged-in user; only valid below the login gate in App. */
export function useSession(): SessionState {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() used outside a logged-in session');
  return session;
}

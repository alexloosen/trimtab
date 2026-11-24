import type { Role, User } from '@trimtab/core';
import { createContext, useContext } from 'react';

// Mirrors ROLES in @trimtab/core, which the browser bundle can't import at runtime (it pulls in node:crypto).
const ROLE_ORDER: readonly Role[] = ['auditor', 'approver', 'admin'];

/** Whether the user may do what the given role may. The server enforces this; the UI only hides what would fail. */
export function can(user: User, role: Role): boolean {
  return ROLE_ORDER.indexOf(user.role) >= ROLE_ORDER.indexOf(role);
}

export interface SessionState {
  user: User;
  logout: () => Promise<void>;
}

export const SessionContext = createContext<SessionState | null>(null);

/** The logged-in user; only valid below the login gate in App. */
export function useSession(): SessionState {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() used outside a logged-in session');
  return session;
}

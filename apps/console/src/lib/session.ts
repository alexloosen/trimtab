import { hasRole, type Role, type User } from '@trimtab/core/domain';
import { createContext, useContext } from 'react';

/** Whether the user may do what the given role may. The server enforces this; the UI only hides what would fail. */
export function can(user: User, role: Role): boolean {
  return hasRole(user.role, role);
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

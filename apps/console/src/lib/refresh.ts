import { createContext, useContext } from 'react';

export interface Refresh {
  /** Part of every resource key, so bumping it reloads all views at once. */
  version: number;
  bump: () => void;
}

export const RefreshContext = createContext<Refresh>({ version: 0, bump: () => {} });

export function useRefresh(): Refresh {
  return useContext(RefreshContext);
}

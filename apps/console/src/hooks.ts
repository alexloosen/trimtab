import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';

export interface Resource<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => void;
}

/**
 * Loads data and reloads it whenever `key` changes, on `reload()`, and every `pollMs` if given.
 * Keeps showing the previous data while reloading, so polling doesn't flicker.
 */
export function useResource<T>(key: string, load: () => Promise<T>, pollMs?: number): Resource<T> {
  const [state, setState] = useState<{ data?: T; error?: Error; loadedKey?: string }>({});
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    let cancelled = false;
    const run = () => {
      loadRef.current().then(
        (data) => !cancelled && setState({ data, loadedKey: key }),
        (error: unknown) =>
          !cancelled &&
          setState((previous) => ({
            ...previous,
            error: error instanceof Error ? error : new Error(String(error)),
            loadedKey: key,
          })),
      );
    };
    run();
    const timer = pollMs ? setInterval(run, pollMs) : undefined;
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [key, pollMs, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: state.loadedKey !== key, reload };
}

/** A counter every view keys its data on; bumping it after a decision refreshes everything at once. */
export const RefreshContext = createContext<{ version: number; bump: () => void }>({ version: 0, bump: () => {} });

export function useRefresh() {
  return useContext(RefreshContext);
}

export type Route =
  | { name: 'inbox' }
  | { name: 'cases' }
  | { name: 'case'; id: string }
  | { name: 'audit' }
  | { name: 'policy' };

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  switch (parts[0]) {
    case 'cases':
      return parts[1] ? { name: 'case', id: parts[1] } : { name: 'cases' };
    case 'audit':
      return { name: 'audit' };
    case 'policy':
      return { name: 'policy' };
    default:
      return { name: 'inbox' };
  }
}

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  return parseRoute(hash);
}

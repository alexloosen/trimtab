import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError } from '../api.ts';

function subscribe(listener: () => void) {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useOnline() {
  return useSyncExternalStore(subscribe, () => navigator.onLine);
}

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
export function useResource<T>(key: string | null, load: () => Promise<T>, pollMs?: number): Resource<T> {
  const [state, setState] = useState<{ data?: T; error?: Error; loadedKey?: string }>({});
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    let pending = false;
    let reconnectPending = false;
    const run = () => {
      if (pending) return;
      pending = true;
      loadRef.current().then(
        (data) => !cancelled && setState({ data, loadedKey: key }),
        (error: unknown) =>
          !cancelled &&
          setState((previous) => ({
            // A later transport failure must not bring back data after access was revoked.
            data: error instanceof ApiError && [401, 403, 404].includes(error.status) ? undefined : previous.data,
            error: error instanceof Error ? error : new Error(String(error)),
            loadedKey: key,
          })),
      ).finally(() => {
        pending = false;
        if (reconnectPending && !cancelled) {
          reconnectPending = false;
          run();
        }
      });
    };
    // A request sent before reconnection may still return data from an earlier session.
    // Coalesce recovery notifications, while ordinary polling still skips busy intervals.
    const reconnect = () => {
      if (pending) reconnectPending = true;
      else run();
    };
    run();
    window.addEventListener('online', reconnect);
    window.addEventListener('trimtab-reconnected', reconnect);
    const timer = pollMs ? setInterval(run, pollMs) : undefined;
    return () => {
      cancelled = true;
      window.removeEventListener('online', reconnect);
      window.removeEventListener('trimtab-reconnected', reconnect);
      if (timer) clearInterval(timer);
    };
  }, [key, pollMs, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  if (key === null) return { data: undefined, error: undefined, loading: false, reload };
  return { data: state.data, error: state.error, loading: state.loadedKey !== key, reload };
}

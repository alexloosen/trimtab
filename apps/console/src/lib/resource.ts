import { useCallback, useEffect, useRef, useState } from 'react';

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
    let pending = false;
    const run = () => {
      if (pending) return;
      pending = true;
      loadRef.current().then(
        (data) => !cancelled && setState({ data, loadedKey: key }),
        (error: unknown) =>
          !cancelled &&
          setState((previous) => ({
            ...previous,
            error: error instanceof Error ? error : new Error(String(error)),
            loadedKey: key,
          })),
      ).finally(() => { pending = false; });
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

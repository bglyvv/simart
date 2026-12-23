import { useCallback, useEffect, useRef, useState } from 'react';
import { ResourcesError } from '../../lib/resourcesService';

export interface ResourceState<T> {
  /** The last good answer; kept while refreshing and after a failure. */
  data: T | null;
  /** Of the last request, null when it succeeded. */
  error: ResourcesError | null;
  loading: boolean;
}

export interface Resource<T> extends ResourceState<T> {
  /** Loads again; a request still running is dropped. Never rejects. */
  reload: () => Promise<void>;
  /** `reload` for a button, and `retrying` while it runs. */
  retry: () => Promise<void>;
  retrying: boolean;
}

/** A quick answer (a cached failure, say) still shows the button working for
 *  a moment, so a click that changes nothing doesn't look ignored. */
export async function atLeastVisible(work: Promise<unknown>): Promise<void> {
  await Promise.all([work, new Promise((resolve) => setTimeout(resolve, 600))]);
}

/** One section's data. Loads nothing by itself. `load` must be stable. */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>): Resource<T> {
  const [state, setState] = useState<ResourceState<T>>({ data: null, error: null, loading: false });
  const [retrying, setRetrying] = useState(false);
  const current = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await load(controller.signal);
      if (!controller.signal.aborted) setState({ data, error: null, loading: false });
    } catch (err) {
      if (controller.signal.aborted) return;
      const error = err instanceof ResourcesError ? err : new ResourcesError('Məlumat yüklənmədi.');
      setState((s) => ({ ...s, error, loading: false }));
    }
  }, [load]);

  useEffect(() => () => current.current?.abort(), []);

  const retry = useCallback(async () => {
    setRetrying(true);
    await atLeastVisible(reload());
    setRetrying(false);
  }, [reload]);

  return { ...state, reload, retry, retrying };
}

/** Calls `reload` now and then `intervalMs` after each answer, only while the
 *  tab is visible. Coming back to the tab refreshes at once if a refresh is
 *  due. */
export function usePolling(reload: () => Promise<void>, intervalMs: number, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let stopped = false;
    let last = -Infinity;

    function schedule() {
      clearTimeout(timer);
      if (stopped || running || document.hidden) return;
      timer = setTimeout(tick, Math.max(0, intervalMs - (performance.now() - last)));
    }
    async function tick() {
      running = true;
      await reload();
      running = false;
      last = performance.now();
      schedule();
    }

    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [reload, intervalMs, enabled]);
}

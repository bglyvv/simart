import { useEffect, useSyncExternalStore } from 'react';

/** Region (the exact strings of `data/regions.json`) → its schools, sorted
 *  in Azerbaijani alphabet order with numbers compared numerically. */
export type SchoolsByRegion = Record<string, string[]>;

export type SchoolsState =
  | { status: 'loading' }
  | { status: 'ready'; data: SchoolsByRegion }
  | { status: 'error' };

let state: SchoolsState = { status: 'loading' };
let loading: Promise<SchoolsByRegion> | null = null;
const listeners = new Set<() => void>();

function publish(next: SchoolsState) {
  state = next;
  listeners.forEach((l) => l());
}

/** Loads `data/schools.json` (≈4,300 names) as its own chunk, once. It is
 *  never part of the main bundle: only the school field asks for it. */
export function loadSchools(): Promise<SchoolsByRegion> {
  if (!loading) {
    if (state.status === 'error') publish({ status: 'loading' });
    loading = import('../data/schools.json')
      .then((m) => {
        const data = m.default as SchoolsByRegion;
        publish({ status: 'ready', data });
        return data;
      })
      .catch((err) => {
        loading = null; // let a later attempt try again
        publish({ status: 'error' });
        throw err;
      });
  }
  return loading;
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/** The school list for a component that shows a school field. Loading
 *  starts when the browser is next idle (at most ~2 s after mount); a field
 *  can start it sooner with `loadSchools()` (on hover, touch or focus). */
export function useSchools(): SchoolsState {
  const current = useSyncExternalStore(subscribe, getState);
  useEffect(() => {
    if (state.status === 'ready') return;
    const start = () => void loadSchools().catch(() => {});
    const w = window as IdleWindow;
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(start, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(start, 1200);
    return () => window.clearTimeout(id);
  }, []);
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getState(): SchoolsState {
  return state;
}

/** The text shown for a child's school, or a dash. */
export function schoolText(school: string | null | undefined): string {
  return school?.trim() || '—';
}

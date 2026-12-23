/**
 * RESOURCES SERVICE — the admin's «Resurslar» page (/admin/resources).
 * --------------------------------------------------------------------
 * Three reads, kept apart on purpose: only `fetchDatabaseResources` queries
 * the database, and a query wakes it when it sleeps, so never call that one
 * on a timer. `null` in an answer means "not known", never 0.
 */
import { sessionFetchOrOffline } from './adminSession';
import { isOffline } from './net';
import { useAdminStore } from '../store/useAdminStore';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface ServerResources {
  takenAt: string;
  startedAt: string;
  uptimeSeconds: number;
  version: string | null;
  memory: { usedBytes: number | null; limitBytes: number | null; goHeapBytes: number };
  cpu: { usedCores: number | null; limitCores: number | null };
  goroutines: number;
  services: { name: string; ok: boolean }[];
  live: { quizzes: number; quizPlayers: number; lessons: number; lessonStudents: number };
  dbPool: { open: number; inUse: number; max: number };
}

export interface DatabaseResources {
  takenAt: string;
  sizeBytes: number;
  limitBytes: number | null;
  connections: number;
  maxConnections: number;
  tableCount: number;
  /** The biggest ones; `rows` is an estimate. */
  tables: { name: string; sizeBytes: number; rows: number | null }[];
}

export type RenderRange = '1h' | '24h' | '7d';

export interface MetricPoint {
  t: string;
  v: number;
}
export interface LevelMetric {
  unit: string;
  limit: number | null;
  points: MetricPoint[];
}
export interface TotalMetric {
  unit: string;
  total: number;
  points: MetricPoint[];
}

export interface RenderDeploy {
  status: string;
  trigger: string | null;
  commit: string | null;
  message: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RenderResources {
  status: 'ok' | 'not_configured' | 'unauthorized' | 'unavailable';
  takenAt: string;
  range: RenderRange;
  service: { name: string; plan: string; region: string; suspended: boolean; dashboardUrl: string } | null;
  deploys: RenderDeploy[] | null;
  metrics: {
    memory: LevelMetric | null;
    cpu: LevelMetric | null;
    bandwidth: TotalMetric | null;
    requests: TotalMetric | null;
  } | null;
}

/** Always our own Azerbaijani text. `missing`: an older backend without this
 *  page (404). */
export class ResourcesError extends Error {
  missing: boolean;
  constructor(message: string, missing = false) {
    super(message);
    this.name = 'ResourcesError';
    this.missing = missing;
  }
}

export const RESOURCES_MISSING = 'Bu səhifə bu serverdə hələ mövcud deyil.';

/** The backend gives up on its own sources after 10 s. */
const TIMEOUT_MS = 20_000;

/** Aborting `signal` rejects with an AbortError; everything else is a
 *  ResourcesError. */
async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  if (signal.aborted) abort();
  const timer = setTimeout(abort, TIMEOUT_MS);
  try {
    const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), {
      headers: { Authorization: `Bearer ${useAdminStore.getState().admin?.token ?? ''}` },
      signal: controller.signal,
    });
    if (response.status === 404) throw new ResourcesError(RESOURCES_MISSING, true);
    if (response.status === 403) throw new ResourcesError('Bu məlumata baxmağa icazəniz yoxdur.');
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { code?: string } | null;
      throw new ResourcesError(
        problem?.code === 'database_unavailable'
          ? 'Məlumat bazası cavab vermir.'
          : 'Server məlumatı verə bilmədi. Bir az sonra yenidən cəhd edin.',
      );
    }
    return (await response.json()) as T;
  } catch (err) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (err instanceof ResourcesError) throw err;
    if (controller.signal.aborted) throw new ResourcesError('Server vaxtında cavab vermədi.');
    if (isOffline(err)) throw new ResourcesError('Serverə qoşulmaq olmadı: server işləmir və ya internet bağlantınız yoxdur.');
    throw new ResourcesError('Serverin cavabı oxunmadı.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

/** Memory only on the server's side: safe to repeat. */
export const fetchServerResources = (signal: AbortSignal) => request<ServerResources>('/api/admin/resources', signal);

/** Wakes a sleeping database: only when the admin opens or refreshes. */
export const fetchDatabaseResources = (signal: AbortSignal) =>
  request<DatabaseResources>('/api/admin/resources/database', signal);

export const fetchRenderResources = (range: RenderRange, signal: AbortSignal) =>
  request<RenderResources>(`/api/admin/resources/render?range=${range}`, signal);

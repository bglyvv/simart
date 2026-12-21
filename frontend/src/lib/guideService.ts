/**
 * GUIDE TOUR STATE — the robot guide's "already seen" flag, per person.
 * ---------------------------------------------------------------------
 * A backend family stores it on the account (identity service):
 *   GET /api/identity/families/{familyId}/guide
 *   PUT /api/identity/families/{familyId}/guide
 * A local-only parent or child (no familyId / childId) keeps it in this
 * device's localStorage instead. The tour shows itself when the stored
 * version is missing or lower than the tour's version in guideTour.json.
 */
import { fetchOrOffline } from './net';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export type GuideStatus = 'completed' | 'skipped';

export interface GuideEntry {
  version: number;
  status: GuideStatus;
  updatedAt?: string;
  /** Local copy of a PUT that failed; re-sent after the next successful GET. */
  pending?: boolean;
}

export interface FamilyGuideState {
  parent: GuideEntry | null;
  children: (GuideEntry & { childId: string })[];
}

export type GuideSubject = { subject: 'parent' } | { subject: 'child'; childId: string };

/** A failed guide-state call, with the HTTP status (403 can mean the account
 *  moved to another family through a link, see `GuideTour`). */
export class GuideApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GuideApiError';
    this.status = status;
  }
}

function guideUrl(familyId: string): URL {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  return new URL(`/api/identity/families/${encodeURIComponent(familyId)}/guide`, API_BASE_URL);
}

export async function fetchGuideState(familyId: string, token: string): Promise<FamilyGuideState> {
  const res = await fetchOrOffline(guideUrl(familyId), { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GuideApiError(`Bələdçi vəziyyəti yüklənmədi (${res.status}).`, res.status);
  const body = (await res.json()) as Partial<FamilyGuideState>;
  return { parent: body.parent ?? null, children: Array.isArray(body.children) ? body.children : [] };
}

export async function saveGuideState(
  familyId: string,
  token: string,
  who: GuideSubject,
  version: number,
  status: GuideStatus,
): Promise<void> {
  const res = await fetchOrOffline(guideUrl(familyId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...who, version, status }),
  });
  if (!res.ok) throw new GuideApiError(`Bələdçi vəziyyəti saxlanmadı (${res.status}).`, res.status);
}

// ---- localStorage (local-only people, and a fallback when a PUT fails) ----

const LOCAL_PREFIX = 'simart-guide:';

export function readLocalGuide(key: string): GuideEntry | null {
  try {
    const raw = localStorage.getItem(LOCAL_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GuideEntry;
    return typeof parsed?.version === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeLocalGuide(key: string, entry: GuideEntry): void {
  try {
    localStorage.setItem(LOCAL_PREFIX + key, JSON.stringify(entry));
  } catch {
    // Storage full or blocked: the tour may show again next time, nothing worse.
  }
}

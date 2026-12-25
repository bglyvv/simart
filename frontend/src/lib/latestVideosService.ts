/**
 * The public landing page's newest videos: `GET /api/content/latest` (open),
 * up to three animations and three podcast episodes, newest first.
 */
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface LatestVideo {
  youtubeId: string;
  title: string;
  duration: string;
  playlistTitle: string;
}

export interface LatestVideos {
  animations: LatestVideo[];
  podcasts: LatestVideo[];
}

export async function fetchLatestVideos(signal?: AbortSignal): Promise<LatestVideos> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const response = await fetch(new URL('/api/content/latest', API_BASE_URL), { signal });
  if (!response.ok) throw new Error(`GET /api/content/latest failed: ${response.status}`);
  const body = (await response.json()) as Partial<LatestVideos> | null;
  return { animations: body?.animations ?? [], podcasts: body?.podcasts ?? [] };
}

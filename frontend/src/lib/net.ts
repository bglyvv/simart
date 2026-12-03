/** A network failure (no connection, server unreachable), as opposed to the
 *  server answering with an error. The message is shown to users as is. */
export class OfflineError extends Error {
  readonly offline = true;
  constructor() {
    super('İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin.');
    this.name = 'OfflineError';
  }
}

export function isOffline(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { offline?: boolean }).offline === true;
}

/** fetch, but a dropped connection becomes an OfflineError instead of the
 *  browser's English "Failed to fetch". An abort is passed through as is. */
export async function fetchOrOffline(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new OfflineError();
  }
}

/**
 * Signed-in devices (Security › Signed-in devices): the user's own sessions, from
 * GET /api/v1/me/sessions, ended one at a time or all but this one.
 */
type Fetch = typeof fetch;

export interface Device {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
  companyName: string | null;
  current: boolean;
}

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` };
}

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

/** This device first, then the others by when they were last used. */
export async function listDevices(token: string, fetcher: Fetch = fetch): Promise<Device[]> {
  const response = await fetcher('/api/v1/me/sessions', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load your signed-in devices');
  const body: { sessions: Device[] } = await response.json();
  return [...body.sessions].sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsedAt.localeCompare(a.lastUsedAt));
}

export async function signOutDevice(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to sign that device out');
}

/** Returns how many devices were signed out. */
export async function signOutOtherDevices(token: string, fetcher: Fetch = fetch): Promise<number> {
  const response = await fetcher('/api/v1/me/sessions/end-others', { method: 'POST', headers: headers(token, true), body: '{}' });
  if (!response.ok) throw await failure(response, 'Unable to sign the other devices out');
  return (await response.json()).ended;
}

/**
 * The browser and system a user agent names, as "Edge" / "Windows", or nulls when it
 * names neither. Order matters: Edge and Opera also say Chrome, Chrome also says Safari.
 */
export function describeAgent(userAgent: string | null): { browser: string | null; system: string | null } {
  const ua = userAgent ?? '';
  const browser =
    /Edg(e|A|iOS)?\//.test(ua) ? 'Edge'
      : /OPR\/|Opera/.test(ua) ? 'Opera'
        : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
            : /Safari\//.test(ua) && /Version\//.test(ua) ? 'Safari'
              : null;
  const system =
    /iPhone|iPad|iPod/.test(ua) ? 'iOS'
      : /Android/.test(ua) ? 'Android'
        : /Windows/.test(ua) ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
            : /CrOS/.test(ua) ? 'ChromeOS'
              : /Linux/.test(ua) ? 'Linux'
                : null;
  return { browser, system };
}

/** An ISO time as "YYYY-MM-DD HH:mm" in the browser's time zone (Western digits, as elsewhere in the app). */
export function localTime(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

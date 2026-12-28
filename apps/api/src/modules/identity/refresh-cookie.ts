/**
 * The refresh token as an HttpOnly cookie, so the browser keeps it where page scripts can't
 * read it (an XSS bug then can't take a token that lasts days).
 *
 * A client asks for this with the header "X-Token-Transport: cookie": the refresh token then
 * comes only in the cookie, not in the JSON body, and POST /refresh reads it from the cookie.
 * Without the header (API clients, scripts) tokens travel in the body as before. The header is
 * also required to use the cookie: it can't be set cross-site without a CORS preflight, which
 * the API refuses to other origins, and the cookie is SameSite=Strict besides.
 */

export const REFRESH_COOKIE = 'impact_refresh';
export const TOKEN_TRANSPORT_HEADER = 'x-token-transport';
/** Sent only to the API, never to the web app's pages. */
const COOKIE_PATH = '/api/v1';

/** Whether the request asked for the refresh token in a cookie only. */
export function wantsCookieTransport(headers: Record<string, string | string[] | undefined>): boolean {
  const value = headers[TOKEN_TRANSPORT_HEADER];
  return (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase() === 'cookie';
}

/** Seconds in a duration such as "7d", "12h", "30m" or "45s" (the JWT expiry setting); 7 days if unreadable. */
export function durationSeconds(text: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(text.trim());
  if (!match) return 7 * 24 * 3600;
  return Number(match[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[match[2] as 's' | 'm' | 'h' | 'd'];
}

/** The Set-Cookie value that hands the browser the refresh token. */
export function refreshCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return [
    `${REFRESH_COOKIE}=${encodeURIComponent(token)}`,
    `Path=${COOKIE_PATH}`,
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

/** The Set-Cookie value that removes it. */
export function clearRefreshCookie(secure: boolean): string {
  return refreshCookie('', 0, secure);
}

/** The refresh token from a Cookie header, or null. */
export function readRefreshCookie(cookieHeader: string | undefined): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== REFRESH_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

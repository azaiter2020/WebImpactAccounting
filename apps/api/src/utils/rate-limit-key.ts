import type { FastifyRequest } from 'fastify';
import type { JWTVerifyOptions } from 'jose';
import { readRefreshCookie, wantsCookieTransport } from '../modules/identity/refresh-cookie.js';
import { verifyApiToken, type TokenKeys } from './jwt-keys.js';

/**
 * Who a request counts against for the API rate limit.
 *
 * A request with a valid access token counts against its user, wherever it comes from.
 * The web app reaches the API through the Next.js rewrite, which does not add the
 * caller's address (and passes on any X-Forwarded-For the caller sent), so by address
 * every user of the web app would share one allowance.
 *
 * Renewing the access token (POST /refresh with the refresh cookie) counts against its
 * session, so nobody else's requests can use up what keeps a person signed in.
 *
 * Anything else (signing in, no token, a token that does not verify, a refresh token used
 * as an access token) counts against the address; a forged token cannot pick a bucket
 * because it has to verify first. For addresses to tell callers apart behind the web app,
 * a front proxy must set X-Forwarded-For and TRUST_PROXY must name the proxies.
 */
export async function rateLimitKey(request: FastifyRequest, keys: TokenKeys, options: JWTVerifyOptions): Promise<string> {
  const header = request.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    try {
      const payload = await verifyApiToken(header.slice(7), keys, options);
      if (typeof payload.sub === 'string' && payload.sub && (payload as { type?: unknown }).type !== 'refresh') return `user:${payload.sub}`;
    } catch {
      // Not a token the API signed: counted by address.
    }
  }
  const refreshToken = request.method === 'POST' && request.url?.split('?')[0]?.endsWith('/api/v1/refresh') && wantsCookieTransport(request.headers)
    ? readRefreshCookie(request.headers.cookie) : null;
  if (refreshToken) {
    try {
      const payload = await verifyApiToken(refreshToken, keys, options) as { type?: unknown; sid?: unknown };
      if (payload.type === 'refresh' && typeof payload.sid === 'string' && payload.sid) return `session:${payload.sid}`;
    } catch {
      // Not a refresh token the API signed: counted by address.
    }
  }
  return `ip:${request.ip}`;
}

/** How many requests that key may make in a window: signed-in users have more, a screen makes many at once. */
export const rateLimitMax = (env: { RATE_LIMIT_MAX: number; RATE_LIMIT_USER_MAX: number }) => (_request: unknown, key: string): number =>
  key.startsWith('user:') ? Math.max(env.RATE_LIMIT_MAX, env.RATE_LIMIT_USER_MAX) : env.RATE_LIMIT_MAX;

/**
 * TRUST_PROXY as Fastify's trustProxy: a hop count, or a comma-separated list of proxy
 * addresses, CIDR ranges or the names loopback, linklocal and uniquelocal. Unset, no
 * proxy is trusted and request.ip is the connection's address.
 */
export function trustProxySetting(value: string | undefined): string | ((address: string, hop: number) => boolean) | false {
  const v = value?.trim();
  if (!v) return false;
  if (!/^\d+$/.test(v)) return v;
  const hops = Number(v);
  return (_address: string, hop: number) => hop < hops;
}

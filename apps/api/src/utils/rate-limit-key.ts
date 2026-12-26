import type { FastifyRequest } from 'fastify';
import type { JWTVerifyOptions } from 'jose';
import { verifyApiToken, type TokenKeys } from './jwt-keys.js';

/**
 * Who a request counts against for the API rate limit.
 *
 * A request with a valid access token counts against its user, wherever it comes from.
 * The web app reaches the API through the Next.js rewrite, which does not add the
 * caller's address (and passes on any X-Forwarded-For the caller sent), so by address
 * every user of the web app would share one allowance. Anything else (no token, a token
 * that does not verify, a refresh token) counts against the address, as before; a forged
 * token cannot pick a bucket because it has to verify first.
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
  return `ip:${request.ip}`;
}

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

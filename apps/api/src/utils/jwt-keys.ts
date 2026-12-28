import { errors, jwtVerify, type JWTPayload, type JWTVerifyOptions } from 'jose';

/** The keys of the tokens the API signs: the current one, and during a key change the one before. */
export interface TokenKeys { current: string; previous?: string | undefined }

export const tokenKeys = (env: { JWT_SECRET: string; JWT_SECRET_PREVIOUS?: string | undefined }): TokenKeys =>
  ({ current: env.JWT_SECRET, previous: env.JWT_SECRET_PREVIOUS });

const encode = (secret: string) => new TextEncoder().encode(secret);

/**
 * Checks a token the API signed (security verification ENCR-09). New tokens are signed
 * with the current key only; while JWT_SECRET_PREVIOUS is set, a token whose signature
 * does not match the current key is checked against the previous one, so changing the
 * key does not sign everyone out. Expiry, issuer and audience are checked either way:
 * only a signature mismatch tries the previous key.
 */
export async function verifyApiToken(token: string, keys: TokenKeys, options: JWTVerifyOptions): Promise<JWTPayload> {
  try {
    return (await jwtVerify(token, encode(keys.current), options)).payload;
  } catch (error) {
    if (!keys.previous || !(error instanceof errors.JWSSignatureVerificationFailed)) throw error;
    return (await jwtVerify(token, encode(keys.previous), options)).payload;
  }
}

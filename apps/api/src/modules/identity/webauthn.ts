import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { getEnv } from '../../config/index.js';

/**
 * WebAuthn (security keys, passkeys) as a second sign-in factor, next to TOTP.
 *
 * A registered key is kept in "user".mfa_methods as
 * { type: 'webauthn', id, publicKey, counter, transports, name, confirmed, createdAt, lastUsedAt }:
 * its credential id and public key (base64url), never anything secret.
 * Each registration and sign-in signs a fresh challenge the server issued
 * (webauthn_challenge), valid five minutes and deleted when used, so an
 * answer can't be replayed.
 */

type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: Array<{ fresh?: unknown }> }> };

export type WebAuthnMethod = {
  type: 'webauthn';
  id: string;
  publicKey: string;
  counter: number;
  transports?: AuthenticatorTransport[];
  name: string;
  confirmed: true;
  createdAt: string;
  lastUsedAt?: string;
};

const CHALLENGE_MINUTES = 5;

/** The site keys are bound to, and the web addresses allowed to use them. */
export function relyingParty(env = getEnv()): { id: string; name: string; origins: string[] } {
  const origins = (env.WEBAUTHN_ORIGINS ?? env.CORS_ORIGIN).split(',').map((o) => o.trim()).filter(Boolean);
  return { id: env.WEBAUTHN_RP_ID ?? new URL(origins[0] ?? env.CORS_ORIGIN).hostname, name: env.WEBAUTHN_RP_NAME, origins };
}

export const webauthnMethods = (methods: unknown): WebAuthnMethod[] =>
  (Array.isArray(methods) ? methods : []).filter((m): m is WebAuthnMethod => m?.type === 'webauthn' && m.confirmed === true);

async function issueChallenge(db: Queryable, userId: string, purpose: 'register' | 'login', challenge: string) {
  // Old challenges of this user are of no further use.
  await db.query('DELETE FROM webauthn_challenge WHERE user_id = $1 AND expires_at < now()', [userId]);
  await db.query(
    `INSERT INTO webauthn_challenge (user_id, purpose, challenge, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' minutes')::interval)`,
    [userId, purpose, challenge, String(CHALLENGE_MINUTES)]
  );
}

/** Takes the challenge the answer signed, if this server issued it to this user for this purpose and it hasn't expired. Once only. */
async function takeChallenge(db: Queryable, userId: string, purpose: 'register' | 'login', clientDataJSON: string): Promise<string | null> {
  let challenge: unknown;
  try {
    challenge = JSON.parse(isoBase64URL.toUTF8String(clientDataJSON))?.challenge;
  } catch {
    return null;
  }
  if (typeof challenge !== 'string' || challenge.length > 128) return null;
  const taken = await db.query(
    'DELETE FROM webauthn_challenge WHERE user_id = $1 AND purpose = $2 AND challenge = $3 RETURNING expires_at > now() AS fresh',
    [userId, purpose, challenge]
  );
  return taken.rows[0]?.fresh === true ? challenge : null;
}

/** Registration, step 1: what the browser passes to navigator.credentials.create(). */
export async function registrationOptions(db: Queryable, user: { id: string; email: string; methods: unknown }) {
  const rp = relyingParty();
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: user.email,
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    excludeCredentials: webauthnMethods(user.methods).map((m) => ({ id: m.id, ...(m.transports ? { transports: m.transports } : {}) })),
    authenticatorSelection: { residentKey: 'discouraged', userVerification: 'preferred' },
  });
  await issueChallenge(db, user.id, 'register', options.challenge);
  return options;
}

/** Registration, step 2: checks the new key's answer; returns the method to keep, or null when it doesn't check out. */
export async function finishRegistration(
  db: Queryable, userId: string, response: RegistrationResponseJSON, name: string
): Promise<WebAuthnMethod | null> {
  const challenge = await takeChallenge(db, userId, 'register', response?.response?.clientDataJSON);
  if (!challenge) return null;
  const rp = relyingParty();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origins, expectedRPID: rp.id, requireUserVerification: false,
    });
  } catch {
    return null;
  }
  if (!verification.verified || !verification.registrationInfo) return null;
  const { credential } = verification.registrationInfo;
  return {
    type: 'webauthn',
    id: credential.id,
    publicKey: isoBase64URL.fromBuffer(credential.publicKey),
    counter: credential.counter,
    ...(credential.transports?.length ? { transports: credential.transports } : {}),
    name,
    confirmed: true,
    createdAt: new Date().toISOString(),
  };
}

/** Sign-in: what the browser passes to navigator.credentials.get(), once the password checked out. Null when the user has no key. */
export async function loginOptions(db: Queryable, userId: string, methods: unknown) {
  const keys = webauthnMethods(methods);
  if (keys.length === 0) return null;
  const options = await generateAuthenticationOptions({
    rpID: relyingParty().id,
    allowCredentials: keys.map((m) => ({ id: m.id, ...(m.transports ? { transports: m.transports } : {}) })),
    userVerification: 'preferred',
  });
  await issueChallenge(db, userId, 'login', options.challenge);
  return options;
}

/**
 * Sign-in: checks a key's answer against the user's registered keys. Returns
 * the methods with that key's counter and last use updated, or null when it
 * doesn't check out (unknown key, wrong or used challenge, bad signature, or a
 * counter that went backwards, a sign of a cloned key).
 */
export async function verifyLogin(
  db: Queryable, userId: string, methods: unknown, response: AuthenticationResponseJSON
): Promise<unknown[] | null> {
  const key = webauthnMethods(methods).find((m) => m.id === response?.id);
  if (!key) return null;
  const challenge = await takeChallenge(db, userId, 'login', response?.response?.clientDataJSON);
  if (!challenge) return null;
  const rp = relyingParty();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origins, expectedRPID: rp.id, requireUserVerification: false,
      credential: { id: key.id, publicKey: isoBase64URL.toBuffer(key.publicKey), counter: key.counter, ...(key.transports ? { transports: key.transports } : {}) },
    });
  } catch {
    return null;
  }
  if (!verification.verified) return null;
  return (methods as unknown[]).map((m) => (m === key ? { ...key, counter: verification.authenticationInfo.newCounter, lastUsedAt: new Date().toISOString() } : m));
}

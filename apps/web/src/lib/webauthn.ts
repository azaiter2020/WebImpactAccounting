/**
 * Security keys and passkeys (WebAuthn) as a second sign-in factor.
 *
 * The API sends the options for navigator.credentials as JSON (binary values
 * base64url-encoded); the browser wants ArrayBuffers and answers with them. This
 * file converts both ways, so no browser library is needed, and talks to
 * /api/v1/me/mfa for the account's security page.
 */

type Fetch = typeof fetch;
type Json = Record<string, unknown>;

/** The options the API sends (only the fields read here are typed). */
export type KeyRequestOptionsJSON = {
  challenge: string;
  allowCredentials?: Array<{ id: string; type?: string; transports?: string[] }>;
  timeout?: number;
  rpId?: string;
  userVerification?: string;
} & Json;

export type KeyCreationOptionsJSON = {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: Array<{ id: string; type?: string; transports?: string[] }>;
} & Json;

/** What navigator.credentials gives back, in the shape this file reads. */
type CredentialLike = {
  id: string;
  rawId: ArrayBuffer;
  type: string;
  authenticatorAttachment?: string | null;
  getClientExtensionResults?: () => unknown;
  response: {
    clientDataJSON: ArrayBuffer;
    attestationObject?: ArrayBuffer;
    getTransports?: () => string[];
    authenticatorData?: ArrayBuffer;
    signature?: ArrayBuffer;
    userHandle?: ArrayBuffer | null;
  };
};

export type CredentialsContainerLike = {
  create(options: { publicKey: unknown }): Promise<unknown>;
  get(options: { publicKey: unknown }): Promise<unknown>;
};

export function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const descriptors = (list?: Array<{ id: string; type?: string; transports?: string[] }>) =>
  (list ?? []).map((c) => ({ ...c, type: c.type ?? 'public-key', id: base64urlToBytes(c.id) }));

/** The API's sign-in options, ready for navigator.credentials.get(). */
export function requestOptions(json: KeyRequestOptionsJSON) {
  return { ...json, challenge: base64urlToBytes(json.challenge), allowCredentials: descriptors(json.allowCredentials) };
}

/** The API's registration options, ready for navigator.credentials.create(). */
export function creationOptions(json: KeyCreationOptionsJSON) {
  return {
    ...json,
    challenge: base64urlToBytes(json.challenge),
    user: { ...json.user, id: base64urlToBytes(json.user.id) },
    excludeCredentials: descriptors(json.excludeCredentials),
  };
}

function common(credential: CredentialLike) {
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults?.() ?? {},
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
  };
}

/** A new key's answer, as the API reads it. */
export function registrationJSON(credential: CredentialLike) {
  const r = credential.response;
  if (!r.attestationObject) throw new Error('The security key gave no attestation');
  return {
    ...common(credential),
    response: {
      clientDataJSON: bytesToBase64url(r.clientDataJSON),
      attestationObject: bytesToBase64url(r.attestationObject),
      transports: r.getTransports?.() ?? [],
    },
  };
}

/** A key's answer at sign-in, as the API reads it. */
export function authenticationJSON(credential: CredentialLike) {
  const r = credential.response;
  if (!r.authenticatorData || !r.signature) throw new Error('The security key gave no signature');
  return {
    ...common(credential),
    response: {
      clientDataJSON: bytesToBase64url(r.clientDataJSON),
      authenticatorData: bytesToBase64url(r.authenticatorData),
      signature: bytesToBase64url(r.signature),
      ...(r.userHandle ? { userHandle: bytesToBase64url(r.userHandle) } : {}),
    },
  };
}

const browserCredentials = (): CredentialsContainerLike | null =>
  (globalThis.navigator?.credentials as CredentialsContainerLike | undefined) ?? null;

/** Whether this browser can use security keys at all. */
export const keysSupported = () => typeof globalThis.PublicKeyCredential === 'function' && browserCredentials() !== null;

/** The user touches their key (or uses a passkey) to answer the sign-in challenge. Null when they cancel. */
export async function answerWithKey(options: KeyRequestOptionsJSON, credentials = browserCredentials()) {
  if (!credentials) throw new Error('This browser cannot use security keys');
  const credential = await credentials.get({ publicKey: requestOptions(options) }).catch(cancelled);
  return credential ? authenticationJSON(credential as CredentialLike) : null;
}

/** The user touches the new key to register it. Null when they cancel. */
export async function createKey(options: KeyCreationOptionsJSON, credentials = browserCredentials()) {
  if (!credentials) throw new Error('This browser cannot use security keys');
  const credential = await credentials.create({ publicKey: creationOptions(options) }).catch(cancelled);
  return credential ? registrationJSON(credential as CredentialLike) : null;
}

/** Cancelling (or the browser's timeout) is not an error worth a message; a key already added is. */
function cancelled(e: unknown): null {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return null;
  if (name === 'InvalidStateError') throw new Error('That security key is already added');
  throw e instanceof Error ? e : new Error('The security key did not answer');
}

// --- The account's second factors (/api/v1/me/mfa) ---

export type MfaMethod = { type: string; id?: string; name?: string; createdAt: string | null; lastUsedAt: string | null };
export type MfaStatus = { enabled: boolean; methods: MfaMethod[]; recoveryCodesLeft: number };

const headers = (token: string, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` });

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const text = body?.issues?.[0]?.message ?? body?.error;
    if (typeof text === 'string') return new Error(text);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

export async function getMfaStatus(token: string, fetcher: Fetch = fetch): Promise<MfaStatus> {
  const response = await fetcher('/api/v1/me/mfa', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load your sign-in settings');
  return response.json();
}

/** Step 1 of adding a key: the password again, then the options for the browser. */
export async function keyOptions(token: string, password: string, fetcher: Fetch = fetch): Promise<KeyCreationOptionsJSON> {
  const response = await fetcher('/api/v1/me/mfa/webauthn/options', { method: 'POST', headers: headers(token, true), body: JSON.stringify({ password }) });
  if (!response.ok) throw await failure(response, 'Unable to start adding a security key');
  return response.json();
}

/** Step 2: the new key's answer and its name. Recovery codes come back only with the first factor. */
export async function addKey(
  token: string, response: unknown, name: string, fetcher: Fetch = fetch
): Promise<{ key: { id: string; name: string }; recoveryCodes: string[] }> {
  const reply = await fetcher('/api/v1/me/mfa/webauthn', { method: 'POST', headers: headers(token, true), body: JSON.stringify({ response, name }) });
  if (!reply.ok) throw await failure(reply, 'The security key could not be added');
  return reply.json();
}

/** Removing a key asks for the password again. `enabled`: whether a second factor is left. */
export async function removeKey(token: string, keyId: string, password: string, fetcher: Fetch = fetch): Promise<{ enabled: boolean }> {
  const response = await fetcher(`/api/v1/me/mfa/webauthn/${encodeURIComponent(keyId)}`, {
    method: 'DELETE', headers: headers(token, true), body: JSON.stringify({ password }),
  });
  if (!response.ok) throw await failure(response, 'The security key could not be removed');
  return response.json();
}

// --- An authenticator app (TOTP) ---

/** Step 1 of setting up an app: the password again, then the key to put in the app. */
export async function startApp(token: string, password: string, fetcher: Fetch = fetch): Promise<{ secret: string; otpauthUrl: string }> {
  const response = await fetcher('/api/v1/me/mfa', { method: 'POST', headers: headers(token, true), body: JSON.stringify({ type: 'totp', password }) });
  if (!response.ok) throw await failure(response, 'Unable to start setting up the app');
  return response.json();
}

/** Step 2: a code from the app proves it works. Recovery codes come back only with the first factor. */
export async function confirmApp(token: string, code: string, fetcher: Fetch = fetch): Promise<{ recoveryCodes: string[] }> {
  const response = await fetcher('/api/v1/me/mfa/verify', { method: 'POST', headers: headers(token, true), body: JSON.stringify({ code }) });
  if (!response.ok) throw await failure(response, 'That code did not work');
  return response.json();
}

export async function removeApp(token: string, password: string, fetcher: Fetch = fetch): Promise<{ enabled: boolean }> {
  const response = await fetcher('/api/v1/me/mfa/totp', { method: 'DELETE', headers: headers(token, true), body: JSON.stringify({ password }) });
  if (!response.ok) throw await failure(response, 'The authenticator app could not be removed');
  return response.json();
}

/** Turns two-step sign-in off: every key, the app and the recovery codes go. */
export async function turnOff(token: string, password: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher('/api/v1/me/mfa', { method: 'DELETE', headers: headers(token, true), body: JSON.stringify({ password }) });
  if (!response.ok) throw await failure(response, 'Two-step sign-in could not be turned off');
}

/** The app's setup key in groups of four, easier to type. */
export const groupedKey = (secret: string) => secret.replace(/(.{4})(?=.)/g, '$1 ');

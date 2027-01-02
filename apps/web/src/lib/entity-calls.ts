import { readApiError } from './api-error';

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

/** One of the entity's own lists, as the API gives it. */
export async function readEntityPart(token: string, entityId: string, path: string): Promise<Record<string, never[]>> {
  const response = await fetch(`/api/v1/entities/${entityId}/${path}`, { headers: auth(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the page');
  return response.json();
}

/** Adds a record to the entity; the answer is the record made. */
export async function addToEntity(token: string, entityId: string, path: string, body: Record<string, unknown>, failed: string): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/v1/entities/${entityId}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth(token) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await readApiError(response, failed);
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

/** A key that lets a form be sent again after a lost reply without making a second record. */
export const newRecordKey = () => globalThis.crypto?.randomUUID?.() ?? `p4-${Date.now()}-${Math.random().toString(36).slice(2)}`;

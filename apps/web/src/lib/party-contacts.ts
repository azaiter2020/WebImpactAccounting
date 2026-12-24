/**
 * The people to deal with at a customer or supplier (API: customers|suppliers/:id/contacts): name,
 * job title, email, phone and a note, one of them at most the main contact. Documents are still emailed
 * to the customer's or supplier's own address.
 */
import { readApiError } from './api-error';
import type { Kind } from './ar-ap';

type Fetch = typeof fetch;

export type PartyContact = { id: string; name: string; jobTitle: string | null; email: string | null; phone: string | null; note: string | null; isPrimary: boolean };
export type ContactForm = { name: string; jobTitle: string; email: string; phone: string; note: string; isPrimary: boolean };
export type ContactProblem = 'name' | 'email';

export const blankContact = (first: boolean): ContactForm => ({ name: '', jobTitle: '', email: '', phone: '', note: '', isPrimary: first });
export const contactForm = (c: PartyContact): ContactForm => ({
  name: c.name, jobTitle: c.jobTitle ?? '', email: c.email ?? '', phone: c.phone ?? '', note: c.note ?? '', isPrimary: c.isPrimary,
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What stops the form being sent, or null. */
export function contactProblem(f: ContactForm): ContactProblem | null {
  if (!f.name.trim()) return 'name';
  if (f.email.trim() && !EMAIL.test(f.email.trim())) return 'email';
  return null;
}

export const contactRequest = (f: ContactForm) => ({
  name: f.name.trim(), jobTitle: f.jobTitle.trim() || null, email: f.email.trim() || null, phone: f.phone.trim() || null,
  note: f.note.trim() || null, isPrimary: f.isPrimary,
});

const path = (entityId: string, kind: Kind, partyId: string, rest = '') =>
  `/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'customers' : 'suppliers'}/${encodeURIComponent(partyId)}/contacts${rest}`;

async function send(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<Response> {
  const response = await fetcher(url, {
    method, cache: 'no-store',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response;
}

export const listContacts = async (token: string | null, entityId: string, kind: Kind, partyId: string, fetcher: Fetch = fetch) =>
  ((await (await send(token, path(entityId, kind, partyId), 'GET', undefined, 'Unable to load the contacts', fetcher)).json()) as { contacts: PartyContact[] }).contacts;

export const saveContact = async (token: string | null, entityId: string, kind: Kind, partyId: string, id: string | null, f: ContactForm, fetcher: Fetch = fetch) =>
  (await (await send(token, path(entityId, kind, partyId, id ? `/${encodeURIComponent(id)}` : ''), id ? 'PUT' : 'POST', contactRequest(f),
    'Unable to save the contact', fetcher)).json()) as PartyContact;

export const removeContact = async (token: string | null, entityId: string, kind: Kind, partyId: string, id: string, fetcher: Fetch = fetch) => {
  await send(token, path(entityId, kind, partyId, `/${encodeURIComponent(id)}`), 'DELETE', undefined, 'Unable to remove the contact', fetcher);
};

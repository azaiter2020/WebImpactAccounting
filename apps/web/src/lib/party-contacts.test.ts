import { describe, expect, it, vi } from 'vitest';
import { blankContact, contactForm, contactProblem, contactRequest, listContacts, removeContact, saveContact } from './party-contacts';

describe('customer and supplier contacts', () => {
  it('needs a name and a sound email, and sends empty fields as none', () => {
    const f = { ...blankContact(true), name: ' Rana Haddad ', email: ' rana@example.com ' };
    expect(contactProblem(f)).toBeNull();
    expect(contactProblem({ ...f, name: '  ' })).toBe('name');
    expect(contactProblem({ ...f, email: 'rana@' })).toBe('email');
    expect(contactRequest(f)).toEqual({ name: 'Rana Haddad', jobTitle: null, email: 'rana@example.com', phone: null, note: null, isPrimary: true });
    expect(blankContact(false).isPrimary).toBe(false);
    expect(contactForm({ id: 'c1', name: 'Sami', jobTitle: null, email: null, phone: '01', note: null, isPrimary: false }))
      .toEqual({ name: 'Sami', jobTitle: '', email: '', phone: '01', note: '', isPrimary: false });
  });

  it('calls the customer or supplier path for each step', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: { method?: string; body?: unknown }) =>
      new Response(JSON.stringify({ contacts: [], id: 'c1', name: 'Rana' }), { status: 200 }));
    const f = fetcher as unknown as typeof fetch;
    await listContacts('tok', 'ent', 'ar', 'p 1', f);
    await saveContact('tok', 'ent', 'ap', 'p1', null, { ...blankContact(false), name: 'Rana' }, f);
    await saveContact('tok', 'ent', 'ap', 'p1', 'c1', { ...blankContact(false), name: 'Rana' }, f);
    await removeContact('tok', 'ent', 'ar', 'p1', 'c1', f);
    expect(fetcher.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
      'GET /api/v1/entities/ent/customers/p%201/contacts',
      'POST /api/v1/entities/ent/suppliers/p1/contacts',
      'PUT /api/v1/entities/ent/suppliers/p1/contacts/c1',
      'DELETE /api/v1/entities/ent/customers/p1/contacts/c1',
    ]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  changedEntityFields, createEntityBody, emptyEntityForm, entityFormProblem, formFromEntity, listAllEntities, monthName, sortEntities, updateEntity,
  type EntityDetail,
} from './entities';

const detail = (over: Partial<EntityDetail> = {}): EntityDetail => ({
  id: 'e1', name: 'Cedar Trading', legalName: 'Cedar Trading SAL', baseCurrency: 'LBP', status: 'ACTIVE', createdAt: '2026-12-01T00:00:00Z',
  registrationNumber: null, taxId: '123', fiscalYearStart: 1, coaTemplate: null, updatedAt: '2026-12-01T00:00:00Z', ...over,
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('legal entities', () => {
  it('checks the form before sending it', () => {
    const form = { ...emptyEntityForm('USD'), name: 'Acme', legalName: 'Acme SAL' };
    expect(entityFormProblem(form)).toBeNull();
    expect(entityFormProblem({ ...form, name: ' ' })?.text).toBe('Give the company a name.');
    expect(entityFormProblem({ ...form, legalName: '' })?.text).toBe('Give its legal name.');
    expect(entityFormProblem({ ...form, baseCurrency: '' })?.text).toBe('Choose the base currency.');
    expect(entityFormProblem({ ...form, fiscalYearStart: '13' })?.text).toMatch(/month/);
    expect(entityFormProblem({ ...form, name: ' ' }, 'ar')?.text).toBe('أدخل اسم الشركة.');
  });

  it('adds a company with only the identifiers given', () => {
    const form = { ...emptyEntityForm('USD'), name: ' Acme ', legalName: 'Acme SAL', taxId: ' 99 ', fiscalYearStart: '4' };
    expect(createEntityBody(form)).toEqual({ name: 'Acme', legalName: 'Acme SAL', taxId: '99', baseCurrency: 'USD', fiscalYearStart: 4 });
  });

  it('sends only what changed, clearing an emptied identifier', () => {
    const entity = detail();
    expect(changedEntityFields(entity, formFromEntity(entity))).toEqual({});
    expect(changedEntityFields(entity, { ...formFromEntity(entity), name: 'Cedar', taxId: '' })).toEqual({ name: 'Cedar', taxId: null });
    expect(changedEntityFields(entity, { ...formFromEntity(entity), fiscalYearStart: '7', baseCurrency: 'USD' }))
      .toEqual({ fiscalYearStart: 7, baseCurrency: 'USD' });
  });

  it('lists active companies first, then by name', () => {
    const list = [detail({ name: 'Zed' }), detail({ name: 'Old', status: 'INACTIVE' }), detail({ name: 'Alpha' })];
    expect(sortEntities(list).map((e) => e.name)).toEqual(['Alpha', 'Zed', 'Old']);
  });

  it('names months in the language', () => {
    expect(monthName(1, 'en')).toBe('January');
    expect(monthName(1, 'ar')).toBe('كانون الثاني');
  });

  it('loads every page, active or not', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { entities: [detail()], nextCursor: 'e1' }))
      .mockResolvedValueOnce(reply(200, { entities: [detail({ id: 'e2', status: 'INACTIVE' })], nextCursor: null }));
    expect((await listAllEntities('tok', fetcher)).map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities?limit=100');
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities?limit=100&cursor=e1');
  });

  it('reports the API\'s reason when a change is refused', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(409, { error: 'The base currency stays LBP: the company already has journals or documents in it' }));
    await expect(updateEntity('tok', 'e1', { baseCurrency: 'USD' }, fetcher)).rejects.toThrow(/stays LBP/);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: '{"baseCurrency":"USD"}' });
  });
});

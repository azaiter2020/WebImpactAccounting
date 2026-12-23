import { describe, expect, it, vi } from 'vitest';
import { changedLines, fillVerification, followUp, nextNumber, type Verification } from './asset-verification';

const sheet = {
  lines: [
    { assetId: 'a1', result: 'FOUND', note: null },
    { assetId: 'a2', result: null, note: null },
  ],
} as unknown as Verification;

describe('asset counts', () => {
  it('sends only what changed, blanks as none', () => {
    expect(changedLines(sheet, {
      a1: { result: 'FOUND', note: ' ' },
      a2: { result: 'MISSING', note: ' Not in the workshop ' },
    })).toEqual([{ assetId: 'a2', result: 'MISSING', note: 'Not in the workshop' }]);
    expect(changedLines(sheet, { a1: { result: '', note: '' } })).toEqual([{ assetId: 'a1', result: null, note: null }]);
  });

  it('numbers a new sheet from its day', () => {
    expect(nextNumber('2026-12-15', [])).toBe('AV-20261215');
    expect(nextNumber('2026-12-15', ['AV-20261215', 'AV-20261215-2'])).toBe('AV-20261215-3');
  });

  it('saves the lines', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    await fillVerification('tok', 'ent', 'v1', [{ assetId: 'a2', result: 'MISSING', note: null }], fetcher as unknown as typeof fetch);
    const [url, init] = (fetcher.mock.calls as unknown as Array<[string, NonNullable<Parameters<typeof fetch>[1]>]>)[0]!;
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
      '/api/v1/entities/ent/asset-verifications/v1/lines', 'PUT', { lines: [{ assetId: 'a2', result: 'MISSING', note: null }] },
    ]);
  });
});

describe('following up a completed count', () => {
  const done = { status: 'COMPLETED' as const };
  it('offers a write-off for missing assets and an impairment for damaged ones with a book value', () => {
    expect(followUp(done, { result: 'MISSING', assetStatus: 'ACTIVE', bookValue: '0' })).toBe('writeOff');
    expect(followUp(done, { result: 'MISSING', assetStatus: 'FULLY_DEPRECIATED', bookValue: '0' })).toBe('writeOff');
    expect(followUp(done, { result: 'DAMAGED', assetStatus: 'ACTIVE', bookValue: '10.0000' })).toBe('impair');
    expect(followUp(done, { result: 'DAMAGED', assetStatus: 'ACTIVE', bookValue: '0.0000' })).toBeNull();
  });
  it('offers nothing before completion, for found assets, or once disposed', () => {
    expect(followUp({ status: 'DRAFT' }, { result: 'MISSING', assetStatus: 'ACTIVE', bookValue: '5' })).toBeNull();
    expect(followUp(done, { result: 'FOUND', assetStatus: 'ACTIVE', bookValue: '5' })).toBeNull();
    expect(followUp(done, { result: 'MISSING', assetStatus: 'DISPOSED', bookValue: '0' })).toBe('disposed');
    expect(followUp(done, { result: 'MISSING', assetStatus: 'DRAFT', bookValue: '5' })).toBeNull();
  });
});

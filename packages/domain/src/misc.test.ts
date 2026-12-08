import { describe, expect, it } from 'vitest';
import { assertEmail, createEmail, isValidEmail } from './email.js';
import { Result, combineResults, partitionResults, toResult } from './result.js';
import {
  assertUuid,
  createUuid,
  createUuidFromString,
  createUuidV4,
  isValidUuid,
  uuidEquals,
} from './uuid.js';
import { convertAmount, createExchangeRate } from './journal.js';
import { createMoney } from './money.js';
import type { CurrencyCode } from './currency.js';

describe('email', () => {
  it('trims and lower-cases valid addresses', () => {
    expect(createEmail('  Ada.Admin@Example.COM ')).toBe('ada.admin@example.com');
  });

  it.each(['', 'no-at-sign', 'a@', '@b.com', 'a b@c.com', `${'a'.repeat(250)}@b.com`])('rejects %j', (value) => {
    expect(isValidEmail(value)).toBe(false);
  });

  it('assertEmail requires a string', () => {
    expect(() => assertEmail(42, 'email')).toThrow('email must be a string');
    expect(assertEmail('x@y.io', 'email')).toBe('x@y.io');
  });
});

describe('uuid', () => {
  it('creates v7 and v4 ids', () => {
    expect(createUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(createUuidV4()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('v7 ids sort by creation time', () => {
    const ids = Array.from({ length: 50 }, () => createUuid());
    expect([...ids].sort()).toEqual(ids);
  });

  it('validates input', () => {
    const id = createUuidV4();
    expect(createUuidFromString(id)).toBe(id);
    expect(isValidUuid('nope')).toBe(false);
    expect(() => createUuidFromString('nope')).toThrow('Invalid UUID');
    expect(() => assertUuid(1, 'id')).toThrow('id must be a valid UUID');
    expect(uuidEquals(id, id)).toBe(true);
  });
});

describe('Result', () => {
  const ok = Result.ok(2);
  const err = Result.err('boom');

  it('maps and chains', () => {
    expect(Result.map(ok, (v) => v * 3)).toEqual({ ok: true, value: 6 });
    expect(Result.map(err, (v: number) => v * 3)).toBe(err);
    expect(Result.mapErr(err, (e) => e.toUpperCase())).toEqual({ ok: false, error: 'BOOM' });
    expect(Result.flatMap(ok, (v) => (v > 1 ? Result.ok(v) : Result.err('small')))).toEqual(ok);
  });

  it('unwraps', () => {
    expect(Result.unwrap(ok)).toBe(2);
    expect(() => Result.unwrap(err)).toThrow();
    expect(Result.unwrapOr(err, 9)).toBe(9);
    expect(Result.match(err, () => 'ok', (e) => `err:${e}`)).toBe('err:boom');
  });

  it('converts promises', async () => {
    expect(await toResult(Promise.resolve(1))).toEqual({ ok: true, value: 1 });
    const rejected = await toResult(Promise.reject(new Error('x')));
    expect(Result.isErr(rejected)).toBe(true);
    expect(await Result.asyncMap(ok, async (v) => v + 1)).toEqual({ ok: true, value: 3 });
  });

  it('combines and partitions', () => {
    expect(combineResults([Result.ok(1), Result.ok(2)])).toEqual({ ok: true, value: [1, 2] });
    expect(combineResults([Result.ok(1), Result.err('e1'), Result.err('e2')])).toEqual({ ok: false, error: 'e1' });
    expect(partitionResults([Result.ok(1), Result.err('e'), Result.ok(2)])).toEqual({ ok: [1, 2], err: ['e'] });
  });
});

describe('exchange rates', () => {
  it('converts amounts at the rate', () => {
    const rate = createExchangeRate(createUuidV4(), 'USD' as CurrencyCode, 'LBP' as CurrencyCode, 89500, '2026-12-07T00:00:00.000Z');
    expect(rate.rateType).toBe('SPOT');
    expect(convertAmount(createMoney(10), rate).toString()).toBe('895000');
    expect(convertAmount(createMoney('0.1'), rate).toString()).toBe('8950');
  });
});

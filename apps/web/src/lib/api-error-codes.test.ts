import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from './i18n';

/**
 * Every refusal code the API sends by name (refusal('code', ...), code: 'code' in the
 * database refusal table, Refused(..., 'code')) has its words in both languages, so a
 * new code never reaches an Arabic screen in English. Codes built from a template
 * (`${kind}_not_found`) are not seen here; their keys are listed below by hand.
 */
const API = join(__dirname, '..', '..', '..', 'api', 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

const TEMPLATED = [
  'customer_not_found', 'supplier_not_found', 'invoice_number_used', 'receipt_number_used', 'payment_number_used',
  'allocation_exceeds_receipt', 'allocation_exceeds_payment', 'customer_code_used', 'supplier_code_used',
  'journal_status_submit', 'journal_status_approve', 'journal_status_reject', 'journal_status_cancel', 'journal_status_post', 'journal_status_edit',
  'line_account_dates', 'line_account_dates_to', 'account_dates', 'account_dates_to',
  'control_account_not_asset', 'control_account_not_liability',
];

describe('API refusal codes', () => {
  const codes = new Set<string>(TEMPLATED);
  for (const file of sources(API)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/refusal\(\s*'([a-z0-9_]+)'/g)) codes.add(m[1]!);
    // refusal(x ? 'a' : 'b', ...)
    for (const m of text.matchAll(/refusal\([^,(]*\? '([a-z0-9]+_[a-z0-9_]+)' : '([a-z0-9]+_[a-z0-9_]+)'/g)) { codes.add(m[1]!); codes.add(m[2]!); }
    // { error: ..., code: 'x' } replies, and the database refusal table's code: 'x'
    for (const m of text.matchAll(/error: [^}]*?\bcode: '([a-z][a-z0-9_]+)'/g)) codes.add(m[1]!);
    if (file.endsWith('database-refusal.ts')) for (const m of text.matchAll(/\bcode: '([a-z][a-z0-9_]+)'/g)) codes.add(m[1]!);
    // new Refused(status, message, 'x', ...)
    for (const m of text.matchAll(/Refused\(\d{3}, `[^`]*`, '([a-z][a-z0-9_]+)'/g)) codes.add(m[1]!);
    // Named problems with a code each (webhooks ENDPOINT_PROBLEMS, document-fx storedRate)
    for (const m of text.matchAll(/^\s+(endpoint_[a-z_]+): '/gm)) codes.add(m[1]!);
    for (const m of text.matchAll(/, code: '([a-z][a-z0-9_]+)' \}/g)) codes.add(m[1]!);
    for (const m of text.matchAll(/\bcode: '([a-z]+_[a-z0-9_]+)', details/g)) codes.add(m[1]!);
    // Validation issues (utils/request-validation.ts): { code: 'validation_x' }
    for (const m of text.matchAll(/\{ code: '(validation_[a-z_]+)'/g)) codes.add(m[1]!);
  }

  it('finds the codes', () => {
    expect(codes.size).toBeGreaterThan(60);
    expect(codes.has('journal_unbalanced')).toBe(true);
    expect(codes.has('line_account_blocked')).toBe(true);
    expect(codes.has('endpoint_private')).toBe(true);
    expect(codes.has('stock_insufficient')).toBe(true);
    expect(codes.has('validation_too_short')).toBe(true);
  });

  it('has English and Arabic words for each', () => {
    const missing = [...codes].filter((code) => {
      const key = `err.${code}` as keyof typeof MESSAGES.en;
      return !(key in MESSAGES.en) || !(key in MESSAGES.ar);
    });
    expect(missing).toEqual([]);
  });
});

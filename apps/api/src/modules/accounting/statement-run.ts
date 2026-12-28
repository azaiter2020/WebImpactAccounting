import { createHash } from 'node:crypto';
import { Money } from '@impact-erp/domain';
import { numberToDecimal } from '../../utils/decimal.js';

// A saved statement run keeps its output and a hash of it, so running it
// again on the same layout version and dates shows whether the ledger still
// gives the same report (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.3).

/** JSON with object keys sorted, so equal values always give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** SHA-256 (hex) of a report's canonical JSON. */
export function outputHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/**
 * The paths where two reports differ ("lines[2].amount",
 * "comparative.cash.closing"), in document order, at most `limit` of them.
 * Array items are matched by position.
 */
/**
 * An amount saved as a JSON number (runs saved before gap G-14) and the same
 * amount as a decimal string (runs since) are the same figure.
 */
function sameAmount(a: unknown, b: unknown): boolean {
  const text = (x: unknown) => (typeof x === 'number' ? numberToDecimal(x) : typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x) ? x : null);
  const [x, y] = [text(a), text(b)];
  return x !== null && y !== null && (typeof a === 'number') !== (typeof b === 'number') && Money.eq(x, y);
}

export function outputDifferences(before: unknown, after: unknown, limit = 50): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (out.length >= limit) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) walk(a[i], b[i], `${path}[${i}]`);
      return;
    }
    const isObject = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
    if (isObject(a) && isObject(b)) {
      const keys = [...new Set([...Object.keys(a as object), ...Object.keys(b as object)])].sort();
      for (const k of keys) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
      return;
    }
    if (canonicalJson(a) !== canonicalJson(b) && !sameAmount(a, b)) out.push(path || '(whole report)');
  };
  walk(before, after, '');
  return out;
}

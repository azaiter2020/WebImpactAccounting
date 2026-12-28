import { describe, expect, it } from 'vitest';
import { samePage } from './AppLink';

describe('a link to the screen already shown loads it again', () => {
  it('compares the path only', () => {
    expect(samePage('/journals?id=1', '/journals')).toBe(true);
    expect(samePage('/periods#fiscal-year-2026', '/periods')).toBe(true);
    expect(samePage('/journals/recurring?id=1', '/journals')).toBe(false);
    expect(samePage('/journals', null)).toBe(false);
  });
});

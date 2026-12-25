import { describe, expect, it } from 'vitest';
import { csvCell } from './routes.js';

describe('audit export cells', () => {
  it('defuses text a spreadsheet would run, and leaves numbers and records as they are', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell({ name: '=x' })).toBe(`"{""name"":""=x""}"`);
    expect(csvCell(null)).toBe('');
  });
});

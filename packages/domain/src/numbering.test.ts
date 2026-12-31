import { describe, expect, it } from 'vitest';
import { SERIES_PREFIX, fiscalYearOf, prefixFor, prefixShowsPeriod, seriesNumber, seriesPeriod, writtenPrefix } from './numbering.js';

describe('numbering series', () => {
  it('counts by fiscal year, month or for ever', () => {
    expect(fiscalYearOf('2027-03-31', 4)).toBe(2026);
    expect(fiscalYearOf('2027-04-01', 4)).toBe(2027);
    expect(['NEVER', 'YEARLY', 'MONTHLY'].map((r) => seriesPeriod(r as 'NEVER', '2027-01-05', 1))).toEqual(['', '2027', '2027-01']);
    expect(seriesPeriod('YEARLY', '2027-01-05', 4)).toBe('2026');
  });

  it('writes the date into the prefix, with the fiscal year when it restarts by year', () => {
    expect(writtenPrefix('INV-{YYYY}-', 'YEARLY', '2027-01-05', 1)).toBe('INV-2027-');
    expect(writtenPrefix('INV-{YYYY}-', 'YEARLY', '2027-01-05', 4)).toBe('INV-2026-');
    expect(writtenPrefix('J{YY}{MM}-', 'MONTHLY', '2027-01-05', 4)).toBe('J2701-');
    expect(seriesNumber('INV-2027-', 7, 5)).toBe('INV-2027-00007');
  });

  it('asks for the period in the prefix, and can put it there', () => {
    expect(prefixShowsPeriod('INV-', 'YEARLY')).toBe(false);
    expect(prefixShowsPeriod('INV-{YYYY}-', 'MONTHLY')).toBe(false);
    expect(prefixShowsPeriod('{YY}{MM}-', 'MONTHLY')).toBe(true);
    expect(prefixFor('INV-', 'YEARLY')).toBe('INV-{YYYY}-');
    expect(prefixFor('INV-{YYYY}-', 'MONTHLY')).toBe('INV-{YYYY}-{MM}-');
    expect(prefixFor('INV-{YYYY}-{MM}-', 'YEARLY')).toBe('INV-{YYYY}-');
    expect(prefixFor('INV-{YYYY}-{MM}-', 'NEVER')).toBe('INV-');
    expect(prefixFor('{YY}/INV', 'YEARLY')).toBe('{YY}/INV');
  });

  it('allows only the known date parts', () => {
    for (const good of ['', 'INV-', 'INV-{YYYY}-{MM}-', '{YY}/']) expect(SERIES_PREFIX.test(good)).toBe(true);
    for (const bad of ['A B', '{DD}', '{YYYY', "a'b", 'a,b']) expect(SERIES_PREFIX.test(bad)).toBe(false);
  });
});

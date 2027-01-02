import { describe, expect, it } from 'vitest';
import { settingsViewOr } from './settings-view';

describe('settingsViewOr', () => {
  it('reads a kept view, and falls back to categories', () => {
    expect(settingsViewOr('extra-large')).toBe('extra-large');
    expect(settingsViewOr('details')).toBe('details');
    for (const other of [null, undefined, '', 'huge']) expect(settingsViewOr(other)).toBe('category');
  });
});

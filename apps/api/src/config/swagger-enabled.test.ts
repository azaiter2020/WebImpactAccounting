import { describe, expect, it } from 'vitest';
import { swaggerEnabled } from './index.js';

describe('swaggerEnabled', () => {
  it('serves the API description by default, except in production', () => {
    expect(swaggerEnabled(undefined, 'development')).toBe(true);
    expect(swaggerEnabled(undefined, 'test')).toBe(true);
    expect(swaggerEnabled(undefined, 'production')).toBe(false);
  });

  it('follows the setting when given, "false" included', () => {
    expect(swaggerEnabled('false', 'development')).toBe(false);
    expect(swaggerEnabled('true', 'production')).toBe(true);
  });
});

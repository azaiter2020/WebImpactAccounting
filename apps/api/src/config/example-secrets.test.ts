import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exampleSecrets } from './index.js';

const example = readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8');
const value = (name: string) => new RegExp(`^${name}=(.+?)\\r?$`, 'm').exec(example)![1]!;
const own = 'a-secret-of-this-installation-only-0123456789';

describe('exampleSecrets', () => {
  // Read from the file itself, so a changed example cannot slip past the check.
  it('names the secrets production would take from .env.example', () => {
    const env = { NODE_ENV: 'production', JWT_SECRET: value('JWT_SECRET'), ENCRYPTION_KEK: value('ENCRYPTION_KEK') };
    expect(exampleSecrets(env)).toEqual(['JWT_SECRET', 'ENCRYPTION_KEK']);
    expect(exampleSecrets({ ...env, JWT_SECRET: own, JWT_SECRET_PREVIOUS: value('JWT_SECRET'), ENCRYPTION_KEK: own })).toEqual(['JWT_SECRET_PREVIOUS']);
    expect(exampleSecrets({ ...env, JWT_SECRET: own, ENCRYPTION_KEK: own })).toEqual([]);
  });

  it('leaves development alone', () => {
    expect(exampleSecrets({ NODE_ENV: 'development', JWT_SECRET: value('JWT_SECRET'), ENCRYPTION_KEK: value('ENCRYPTION_KEK') })).toEqual([]);
  });
});

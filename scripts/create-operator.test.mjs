import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, whoIs } from './create-operator.mjs';

describe('create-operator', () => {
  it('needs an email and reads the names', () => {
    assert.deepEqual(parseArgs(['--email', ' Ada@Example.com ', '--first', 'Ada', '--last', 'L']), { email: 'ada@example.com', first: 'Ada', last: 'L', help: false });
    assert.throws(() => parseArgs([]), /--email/);
    assert.throws(() => parseArgs(['--email', 'ada']), /Not an email/);
    assert.throws(() => parseArgs(['--email', '--first']), /needs a value/);
    assert.throws(() => parseArgs(['--password', 'x']), /Unknown option/);
    assert.equal(parseArgs(['--help']).help, true);
  });

  it('makes a new user or renews an operator, and refuses anyone else', async () => {
    const finds = (rows) => ({ query: async () => ({ rows }) });
    assert.equal(await whoIs(finds([]), 'a@b.c'), 'new');
    assert.equal(await whoIs(finds([{ operator: true }]), 'a@b.c'), 'operator');
    await assert.rejects(whoIs(finds([{ operator: false }]), 'a@b.c'), /already a user/);
  });
});

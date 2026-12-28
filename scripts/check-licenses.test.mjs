import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allowed, checkLock } from './check-licenses.mjs';

const lock = (packages) => ({ lockfileVersion: 3, packages: { '': { name: 'impact-erp' }, ...packages } });

describe('dependency licence check', () => {
  it('reads SPDX expressions: all of an AND, any of an OR', () => {
    assert.equal(allowed('MIT'), true);
    assert.equal(allowed('(MIT OR CC0-1.0)'), true);
    assert.equal(allowed('MIT OR GPL-3.0-only'), true);
    assert.equal(allowed('Apache-2.0 AND MIT'), true);
    assert.equal(allowed('Apache-2.0 AND LGPL-3.0-or-later'), false);
    assert.equal(allowed('GPL-3.0-only'), false);
    assert.equal(allowed('AGPL-3.0-or-later'), false);
    assert.equal(allowed('SSPL-1.0'), false);
  });

  it('passes permissive and reviewed packages, and skips the repository\'s own workspaces', () => {
    const { problems, counts } = checkLock(lock({
      'apps/web': { version: '0.0.0' },
      'node_modules/@impact-erp/web': { link: true, resolved: 'apps/web' },
      'node_modules/fastify': { version: '5.0.0', license: 'MIT' },
      'node_modules/a/node_modules/minimatch': { version: '11.0.0', license: 'BlueOak-1.0.0' },
      'node_modules/@img/sharp-libvips-linux-x64': { version: '1.3.5', license: 'LGPL-3.0-or-later' },
      'node_modules/spawn-command': { version: '0.0.2' },
    }));
    assert.deepEqual(problems, []);
    assert.equal(counts.get('MIT'), 1);
    assert.equal(counts.get('(none)'), 1);
  });

  it('fails on copyleft or unknown licences, and on a reviewed package whose licence changed', () => {
    const { problems } = checkLock(lock({
      'node_modules/gpl-thing': { version: '1.0.0', license: 'GPL-3.0-only' },
      'node_modules/no-licence': { version: '2.0.0' },
      'node_modules/spawndamnit': { version: '4.0.0', license: 'AGPL-3.0-only' },
    }));
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^gpl-thing@1\.0\.0: GPL-3\.0-only is not an allowed licence/);
    assert.match(problems[1], /^no-licence@2\.0\.0: \(none\) is not an allowed licence/);
    assert.match(problems[2], /^spawndamnit@4\.0\.0: licence is now AGPL-3\.0-only, reviewed as SEE LICENSE IN LICENSE/);
  });
});

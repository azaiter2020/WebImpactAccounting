import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EMAIL, SMOKE_TENANT_ID, chooseTenant, isRfcUuid, parseArgs, passwordProblem, safetyProblem } from './dev-user.mjs';

const local = 'postgres://owner@localhost:5432/impact';

describe('dev-user options', () => {
  it('defaults to the smoke user and reads the flags', () => {
    assert.deepEqual(parseArgs([]), { email: DEFAULT_EMAIL, tenant: null, first: null, last: null, allowRemoteDatabase: false });
    const id = '0b6f3c1e-8a52-4c7e-9d1a-3f2b5e6a7c80';
    assert.deepEqual(parseArgs(['--email', ' Me@Impact.local ', '--tenant', id, '--first', 'Ada', '--last', 'L']),
      { email: 'me@impact.local', tenant: id, first: 'Ada', last: 'L', allowRemoteDatabase: false });
    assert.throws(() => parseArgs(['--email']), /needs a value/);
    assert.throws(() => parseArgs(['--email', 'nope']), /Not an email/);
    assert.throws(() => parseArgs(['--tenant', 'x']), /Not a tenant id/);
    assert.throws(() => parseArgs(['--password', 'x']), /Unknown option/);
  });

  it('runs only against a local development database', () => {
    assert.equal(safetyProblem({ DATABASE_URL: local }, false), null);
    assert.equal(safetyProblem({ DATABASE_URL: 'postgres://u@127.0.0.1/db' }, false), null);
    assert.match(safetyProblem({ DATABASE_URL: local, NODE_ENV: 'production' }, true), /production/);
    assert.match(safetyProblem({}, false), /DATABASE_URL is not set/);
    assert.match(safetyProblem({ DATABASE_URL: 'postgres://u@db.example.com/db' }, false), /another machine/);
    assert.equal(safetyProblem({ DATABASE_URL: 'postgres://u@db.example.com/db' }, true), null);
  });

  it('needs a password of at least 12 characters', () => {
    assert.match(passwordProblem(''), /No password/);
    assert.match(passwordProblem('short'), /at least 12/);
    assert.equal(passwordProblem('twelve chars'), null);
  });

  it('chooses the tenant', () => {
    const A = '0b6f3c1e-8a52-4c7e-9d1a-3f2b5e6a7c80';
    const B = '5d2e9c47-1f3a-4b6d-8e0c-7a9b1c2d3e4f';
    const Z = '9f8e7d6c-5b4a-4c3d-9e2f-1a0b9c8d7e6f';
    const a = { id: A, name: 'A' };
    const b = { id: B, name: 'B' };
    const smoke = { id: SMOKE_TENANT_ID, name: 'Smoke' };
    const legacy = { id: '11111111-1111-1111-1111-111111111111', name: 'Legacy' };
    assert.deepEqual(chooseTenant({ requested: A, memberships: [], tenants: [a, smoke] }), { id: A });
    assert.match(chooseTenant({ requested: Z, memberships: [], tenants: [a] }).error, /No tenant has the id/);
    assert.match(chooseTenant({ requested: legacy.id, memberships: [], tenants: [legacy] }).error, /refuses the tenant id/);
    assert.deepEqual(chooseTenant({ requested: null, memberships: [A], tenants: [a, smoke] }), { id: A });
    assert.deepEqual(chooseTenant({ requested: null, memberships: [legacy.id], tenants: [a, legacy] }), { id: A });
    assert.deepEqual(chooseTenant({ requested: null, memberships: [], tenants: [a, legacy] }), { id: A });
    assert.deepEqual(chooseTenant({ requested: null, memberships: [], tenants: [a, smoke] }), { id: SMOKE_TENANT_ID });
    assert.match(chooseTenant({ requested: null, memberships: [], tenants: [legacy] }).error, /no tenant yet/);
    assert.match(chooseTenant({ requested: null, memberships: [A, B], tenants: [a, b] }).error, /--tenant: .*\(A\), .*\(B\)/);
  });

  it('knows the ids the API accepts', () => {
    assert.equal(isRfcUuid(SMOKE_TENANT_ID), true);
    assert.equal(isRfcUuid('11111111-1111-1111-1111-111111111111'), false);
    assert.equal(isRfcUuid('nope'), false);
  });
});

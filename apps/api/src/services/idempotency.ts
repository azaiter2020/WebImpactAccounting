/**
 * Requests that carry the same idempotency key (a retry, a double click) must
 * create one record and all get it back. Checking "does this key exist?" and
 * then inserting is not enough when they arrive together: each check runs
 * before the other's insert commits, and the later inserts fail on the unique
 * key. Taking this lock first, in the transaction that checks and inserts,
 * makes the later requests wait for the first to commit, after which their
 * check finds its record.
 *
 * The lock is released when the transaction ends. Different keys, documents
 * and companies never wait for each other (beyond a rare hash collision).
 */
export async function lockIdempotencyKey(
  client: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  scope: string,
  entityId: string,
  key: string
): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`idempotency:${scope}:${entityId}:${key}`]);
}

/**
 * The same, for a create whose check and insert are not in one transaction:
 * runs `work` holding a session lock on the key, taken and released on the
 * request's own connection. Use it only in a route with a tenant context
 * (requireEntityContext / requireTenantContext), where every fastify.pg query
 * of the request runs on that one connection. If the request is cancelled
 * before `work` ends, the database plugin's end-of-request reset releases the
 * lock (pg_advisory_unlock_all), so a pooled connection never keeps one.
 */
export async function withIdempotencyLock<T>(
  db: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  scope: string,
  entityId: string,
  key: string,
  work: () => Promise<T>
): Promise<T> {
  const name = `idempotency:${scope}:${entityId}:${key}`;
  await db.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [name]);
  try {
    return await work();
  } finally {
    await db.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [name]).catch(() => undefined);
  }
}

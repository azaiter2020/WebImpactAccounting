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

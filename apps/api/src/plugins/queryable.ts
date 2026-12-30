import type { QueryResult, QueryResultRow } from 'pg';

/**
 * Anything that runs SQL: fastify.pg, fastify.pg.system or a transaction's client. Name the
 * row to have it typed (`db.query<{ id: string }>(…)`); left out, its columns are not checked.
 */
export interface Queryable {
  query: {
    (text: string, params?: unknown[]): Promise<QueryResult>;
    <Row extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<Row>>;
  };
}

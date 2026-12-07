import fp from 'fastify-plugin';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResult, types as pgTypes } from 'pg';
import { getEnv } from '../config/index.js';

/**
 * Database access with row-level security.
 *
 * fastify.pg.query / fastify.pg.transaction run as the RLS-restricted app role
 * (DATABASE_APP_URL). Inside a request whose tenant context has been set (see
 * setDbTenantContext, called by requireTenantContext), every query runs on one
 * connection per request with app.current_tenant_id / app.current_entity_id set,
 * so Postgres policies scope rows to that tenant. Without a tenant context the
 * variables are unset and tenant-scoped tables return no rows (fail closed).
 *
 * fastify.pg.system runs as the privileged owner (DATABASE_URL) and bypasses RLS.
 * Use it only for work that is cross-tenant by nature: authentication before a
 * tenant is known, platform administration, and background jobs.
 */

// Return dates and timestamps as strings, matching the API's z.string() schemas.
// DATE stays 'YYYY-MM-DD': converting it to a JS Date puts it at local midnight,
// which shifts accounting dates by a day in timezones east of UTC.
const parseTimestamptz = pgTypes.getTypeParser(pgTypes.builtins.TIMESTAMPTZ);
const toIsoString = (value: unknown, raw: string) => (value instanceof Date ? value.toISOString() : raw);
pgTypes.setTypeParser(pgTypes.builtins.DATE, (value: string) => value);
pgTypes.setTypeParser(pgTypes.builtins.TIMESTAMPTZ, (value: string) => toIsoString(parseTimestamptz(value), value));
// TIMESTAMP without time zone is read as UTC.
pgTypes.setTypeParser(pgTypes.builtins.TIMESTAMP, (value: string) => toIsoString(parseTimestamptz(`${value}+00`), value));

type Queryable = {
  query: (text: string, params?: unknown[]) => Promise<QueryResult>;
  transaction: <T>(callback: (client: PoolClient) => Promise<T>) => Promise<T>;
};

declare module 'fastify' {
  interface FastifyInstance {
    pg: Queryable & { system: Queryable };
  }
}

interface RequestDbState {
  tenantId?: string;
  entityId?: string | null;
  client?: PoolClient | undefined;
  acquiring?: Promise<PoolClient> | undefined;
  applied?: string | undefined;
  txDepth: number;
}

const requestState = new AsyncLocalStorage<RequestDbState>();
const DB_STATE = Symbol('dbState');

/** Scopes this request's queries to a tenant (and optionally a legal entity). */
export function setDbTenantContext(tenantId: string, entityId: string | null): void {
  const state = requestState.getStore();
  if (!state) {
    // Fail closed rather than silently running unscoped queries.
    throw new Error('setDbTenantContext called outside a request');
  }
  state.tenantId = tenantId;
  state.entityId = entityId;
}

async function runTransaction<T>(client: PoolClient, depth: number, callback: (client: PoolClient) => Promise<T>): Promise<T> {
  const savepoint = `sp_${depth}`;
  await client.query(depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
  try {
    const result = await callback(client);
    await client.query(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
    return result;
  } catch (error) {
    await client.query(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}`);
    throw error;
  }
}

function poolQueryable(pool: Pool): Queryable {
  return {
    query: (text, params) => pool.query(text, params),
    transaction: async (callback) => {
      const client = await pool.connect();
      try {
        return await runTransaction(client, 0, callback);
      } finally {
        client.release();
      }
    },
  };
}

async function databasePlugin(fastify: any) {
  const env = getEnv();
  const poolOptions = { max: 20, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 };
  const appPool = new Pool({ connectionString: env.DATABASE_APP_URL, ...poolOptions });
  const systemPool = new Pool({ connectionString: env.DATABASE_URL, ...poolOptions, max: 10 });

  try {
    await systemPool.query('SELECT 1');
    const role = await appPool.query(
      'SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
    );
    const { name, rolsuper, rolbypassrls } = role.rows[0];
    if (rolsuper || rolbypassrls) {
      throw new Error(`DATABASE_APP_URL role "${name}" bypasses row-level security; use a role without SUPERUSER/BYPASSRLS (see scripts/create-api-db-role.sql)`);
    }
    fastify.log.info(`✅ Database connected (app role "${name}", RLS enforced)`);
  } catch (error) {
    fastify.log.error({ err: error }, '❌ Database setup failed');
    await Promise.allSettled([appPool.end(), systemPool.end()]);
    throw error;
  }

  async function scopedClient(state: RequestDbState): Promise<PoolClient> {
    if (!state.client) {
      state.acquiring ??= appPool.connect();
      state.client = await state.acquiring;
    }
    const wanted = `${state.tenantId}|${state.entityId ?? ''}`;
    if (state.applied !== wanted) {
      await state.client.query(
        "SELECT set_config('app.current_tenant_id', $1, false), set_config('app.current_entity_id', $2, false)",
        [state.tenantId, state.entityId ?? '']
      );
      state.applied = wanted;
    }
    return state.client;
  }

  async function releaseRequestClient(state: RequestDbState | undefined) {
    const client = state?.client;
    if (!state || !client) return;
    state.client = undefined;
    state.acquiring = undefined;
    state.applied = undefined;
    if (state.txDepth > 0) {
      client.release(true); // mid-transaction: discard the connection
      return;
    }
    try {
      await client.query(
        "SELECT set_config('app.current_tenant_id', '', false), set_config('app.current_entity_id', '', false)"
      );
      client.release();
    } catch {
      client.release(true); // couldn't clear the tenant: never reuse this connection
    }
  }

  const app = poolQueryable(appPool);

  const db = {
    query: async (text: string, params?: unknown[]) => {
      const state = requestState.getStore();
      if (!state?.tenantId) return app.query(text, params);
      const client = await scopedClient(state);
      return client.query(text, params);
    },
    transaction: async <T>(callback: (client: PoolClient) => Promise<T>): Promise<T> => {
      const state = requestState.getStore();
      if (!state?.tenantId) return app.transaction(callback);
      const client = await scopedClient(state);
      const depth = state.txDepth++;
      try {
        return await runTransaction(client, depth, callback);
      } finally {
        state.txDepth--;
      }
    },
    system: poolQueryable(systemPool),
  };

  fastify.decorate('pg', db);

  // One state object per request; requireTenantContext fills in the tenant.
  // The state is also kept on the request: onResponse/onRequestAbort fire from
  // socket events and may not run inside the request's async context.
  fastify.addHook('onRequest', (request: any, _reply: unknown, done: () => void) => {
    const state: RequestDbState = { txDepth: 0 };
    request[DB_STATE] = state;
    requestState.run(state, done);
  });
  fastify.addHook('onResponse', async (request: any) => {
    await releaseRequestClient(request[DB_STATE]);
  });
  fastify.addHook('onRequestAbort', async (request: any) => {
    await releaseRequestClient(request[DB_STATE]);
  });

  fastify.addHook('onClose', async () => {
    await Promise.allSettled([appPool.end(), systemPool.end()]);
    fastify.log.info('Database pools closed');
  });
}

export default fp(databasePlugin, { name: 'database' });

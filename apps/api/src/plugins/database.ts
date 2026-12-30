import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isIP } from 'node:net';
import { Pool, PoolClient, types as pgTypes } from 'pg';
import { getEnv } from '../config/index.js';
import type { Queryable as QueryRunner } from './queryable.js';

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
 *
 * Audit: database triggers record every change to business tables (see
 * migration 20261207110100). They read the actor and request from the session
 * settings app.current_user_id, app.correlation_id, app.client_ip and
 * app.user_agent, which this plugin sets for both pools inside a request.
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

type Queryable = QueryRunner & {
  transaction: <T>(callback: (client: PoolClient) => Promise<T>) => Promise<T>;
};

/** Who background work (a queued job) acts for: its queries run as a request of that tenant would. */
export interface TenantWork {
  tenantId: string;
  entityId?: string | null;
  userId?: string;
  correlationId?: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    pg: Queryable & {
      system: Queryable;
      /**
       * Runs `work` with fastify.pg.query / transaction scoped to a tenant
       * (RLS) and attributed to a user, as in a request; outside a request
       * they would see no tenant rows. The connection is released after.
       */
      asTenant: <T>(context: TenantWork, work: () => Promise<T>) => Promise<T>;
      /** Connection counts of both pools: `total - idle` connections are checked out. */
      poolStats: () => Record<'app' | 'system', PoolStats>;
    };
  }
}

export interface PoolStats {
  total: number;
  idle: number;
  waiting: number;
  /** The most connections the pool opens. */
  max: number;
}

interface RequestDbState {
  tenantId?: string;
  entityId?: string | null;
  userId?: string | undefined;
  correlationId: string;
  clientIp: string;
  userAgent: string;
  client?: PoolClient | undefined;
  acquiring?: Promise<PoolClient> | undefined;
  applied?: string | undefined;
  txDepth: number;
  /** Set once the request has ended (answered or cancelled): it may not take a connection any more. */
  finished?: boolean;
}

/** A query made after its request ended: it would take a connection nothing gives back. */
export class RequestFinishedError extends Error {
  constructor() {
    super('This request has already ended, so it can no longer use the database');
    this.name = 'RequestFinishedError';
  }
}

const requestState = new AsyncLocalStorage<RequestDbState>();
const DB_STATE = Symbol('dbState');
type RequestWithDbState = FastifyRequest & { [DB_STATE]?: RequestDbState };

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

/** Records the authenticated user as the actor for this request's database writes. */
export function setDbActor(userId: string): void {
  const state = requestState.getStore();
  if (state) state.userId = userId;
}

const SESSION_SETTINGS_SQL =
  "SELECT set_config('app.current_tenant_id', $1, $7), set_config('app.current_entity_id', $2, $7)," +
  " set_config('app.current_user_id', $3, $7), set_config('app.correlation_id', $4, $7)," +
  " set_config('app.client_ip', $5, $7), set_config('app.user_agent', $6, $7)";

// The end-of-request reset: clears the tenant and actor, and releases any session
// advisory lock the request still holds (services/idempotency.ts), in one round trip.
const RESET_SQL = SESSION_SETTINGS_SQL.replace(/^SELECT /, 'SELECT pg_advisory_unlock_all(), ');

function sessionSettings(state: RequestDbState | undefined, local: boolean): unknown[] {
  return [
    state?.tenantId ?? '',
    state?.entityId ?? '',
    state?.userId ?? '',
    state?.correlationId ?? '',
    state?.clientIp ?? '',
    state?.userAgent ?? '',
    local,
  ];
}

type QueryFunction = (...args: unknown[]) => unknown;

/**
 * Makes a connection run its promise queries one after another in JavaScript, as pg
 * already does internally. Code that starts queries side by side on one connection (a
 * request's own connection, a transaction's client in Promise.all) then never hands pg
 * a query while another runs: pg 8 warns about that and pg 9 drops it. Callback and
 * submittable (cursor, stream) calls pass straight through.
 */
export function serializeQueries(client: object): void {
  const target = client as { query: QueryFunction };
  const original = target.query.bind(client) as QueryFunction;
  let tail: Promise<unknown> = Promise.resolve();
  target.query = (...args: unknown[]) => {
    const first = args[0] as { submit?: unknown } | null | undefined;
    if (typeof args[args.length - 1] === 'function' || typeof first?.submit === 'function') return original(...args);
    const run = tail.then(() => original(...args));
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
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

async function databasePlugin(fastify: FastifyInstance) {
  const env = getEnv();
  const poolOptions = { max: 20, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 };
  const appPool = new Pool({ connectionString: env.DATABASE_APP_URL, ...poolOptions });
  const systemPool = new Pool({ connectionString: env.DATABASE_URL, ...poolOptions, max: 10 });
  for (const pool of [appPool, systemPool]) {
    pool.on('connect', serializeQueries);
    // A restart or failover of the database cuts every connection. Unheard, that error would end the
    // process; the pool drops the connection and opens another when one is next needed.
    // Only the message is logged: the error also holds the connection and its settings.
    pool.on('error', (err) => fastify.log.warn({ reason: err.message }, 'Database connection lost')); // while idle in the pool
    pool.on('connect', (client) => client.on('error', (err) => {
      // While in use: the query running on it fails, and says so itself.
      fastify.log.debug({ reason: err.message }, 'Database connection closed with an error');
    }));
  }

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
    if (state.finished) throw new RequestFinishedError();
    if (!state.client) {
      state.acquiring ??= appPool.connect();
      const client = await state.acquiring;
      // The request ended while the connection was on its way: releaseRequestClient gives it back.
      if (state.finished) throw new RequestFinishedError();
      state.client = client;
    }
    const wanted = `${state.tenantId}|${state.entityId ?? ''}|${state.userId ?? ''}`;
    if (state.applied !== wanted) {
      await state.client.query(SESSION_SETTINGS_SQL, sessionSettings(state, false));
      // The request may have ended while the settings were applied: its connection is already
      // back in the pool, so this handler must stop rather than use it.
      if (state.finished || !state.client) throw new RequestFinishedError();
      state.applied = wanted;
    }
    return state.client;
  }

  // Runs once per request, when it is answered or cancelled. A cancelled request's
  // handler may still be running: marking it finished stops it from taking another
  // connection, and a connection still being acquired is waited for and given back.
  async function releaseRequestClient(state: RequestDbState | undefined) {
    if (!state || state.finished) return;
    state.finished = true;
    let client = state.client;
    if (!client && state.acquiring) {
      try {
        client = await state.acquiring;
      } catch {
        client = undefined; // the pool could not connect: nothing to give back
      }
    }
    if (!client) return;
    state.client = undefined;
    state.acquiring = undefined;
    state.applied = undefined;
    if (state.txDepth > 0) {
      client.release(true); // mid-transaction: discard the connection
      return;
    }
    try {
      await client.query(RESET_SQL, sessionSettings(undefined, false));
      client.release();
    } catch {
      client.release(true); // couldn't clear the tenant: never reuse this connection
    }
  }

  const app = poolQueryable(appPool);
  const system = poolQueryable(systemPool);

  // Owner-pool work done for an authenticated user (user admin, platform
  // routes) runs in a transaction with the request's actor settings, so the
  // audit triggers attribute it. Outside such a request it runs as is.
  const auditedSystem: Queryable = {
    query: async (text, params) => {
      const state = requestState.getStore();
      if (!state?.userId) return system.query(text, params);
      return system.transaction(async (client) => {
        await client.query(SESSION_SETTINGS_SQL, sessionSettings(state, true));
        return client.query(text, params);
      });
    },
    transaction: async (callback) => {
      const state = requestState.getStore();
      if (!state?.userId) return system.transaction(callback);
      return system.transaction(async (client) => {
        await client.query(SESSION_SETTINGS_SQL, sessionSettings(state, true));
        return callback(client);
      });
    },
  };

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
    system: auditedSystem,
    poolStats: () => ({
      app: { total: appPool.totalCount, idle: appPool.idleCount, waiting: appPool.waitingCount, max: appPool.options.max ?? 10 },
      system: { total: systemPool.totalCount, idle: systemPool.idleCount, waiting: systemPool.waitingCount, max: systemPool.options.max ?? 10 },
    }),
    asTenant: async <T>(context: TenantWork, work: () => Promise<T>): Promise<T> => {
      const state: RequestDbState = {
        txDepth: 0,
        tenantId: context.tenantId,
        entityId: context.entityId ?? null,
        userId: context.userId,
        correlationId: context.correlationId ?? '',
        clientIp: '',
        userAgent: 'background job',
      };
      try {
        return await requestState.run(state, work);
      } finally {
        await releaseRequestClient(state);
      }
    },
  };

  fastify.decorate('pg', db);

  // One state object per request; requireTenantContext fills in the tenant.
  // The state is also kept on the request: onResponse/onRequestAbort fire from
  // socket events and may not run inside the request's async context.
  fastify.addHook('onRequest', (request: RequestWithDbState, _reply: unknown, done: () => void) => {
    const userAgent = request.headers['user-agent'];
    const state: RequestDbState = {
      txDepth: 0,
      correlationId: String(request.id),
      clientIp: isIP(request.ip) ? request.ip : '',
      userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 500) : '',
    };
    request[DB_STATE] = state;
    requestState.run(state, done);
  });
  fastify.addHook('onResponse', async (request: RequestWithDbState) => {
    await releaseRequestClient(request[DB_STATE]);
  });
  fastify.addHook('onRequestAbort', async (request: RequestWithDbState) => {
    await releaseRequestClient(request[DB_STATE]);
  });

  fastify.addHook('onClose', async () => {
    await Promise.allSettled([appPool.end(), systemPool.end()]);
    fastify.log.info('Database pools closed');
  });
}

export default fp(databasePlugin, { name: 'database' });

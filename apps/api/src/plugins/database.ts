import fp from 'fastify-plugin';
import { Pool, PoolClient, QueryResult } from 'pg';
import { getEnv } from '../config/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    pg: {
      pool: Pool;
      query: (text: string, params?: unknown[]) => Promise<QueryResult>;
      connect: () => Promise<PoolClient>;
      transaction: <T>(callback: (client: PoolClient) => Promise<T>) => Promise<T>;
    };
  }
}

async function databasePlugin(fastify: any) {
  const env = getEnv();
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  // Test connection
  try {
    const client = await pool.connect();
    client.release();
    fastify.log.info('✅ Database connected');
  } catch (error) {
    fastify.log.error('❌ Database connection failed:', error);
    throw error;
  }

  const db = {
    pool,
    query: (text: string, params?: unknown[]) => pool.query(text, params),
    connect: () => pool.connect(),
    transaction: async <T>(callback: (client: PoolClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };

  fastify.decorate('pg', db);

  fastify.addHook('onClose', async () => {
    await pool.end();
    fastify.log.info('Database pool closed');
  });
}

export default fp(databasePlugin, { name: 'database' });
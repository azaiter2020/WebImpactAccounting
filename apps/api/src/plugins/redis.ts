import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { createClient, RedisClientType } from 'redis';
import { getEnv } from '../config/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    redis: RedisClientType;
  }
}

async function redisPlugin(fastify: FastifyInstance) {
  const env = getEnv();
  const client = createClient({
    url: env.REDIS_URL,
  });

  client.on('error', (err) => fastify.log.error('Redis error:', err));
  client.on('connect', () => fastify.log.info('✅ Redis connected'));

  await client.connect();

  fastify.decorate('redis', client);

  fastify.addHook('onClose', async () => {
    await client.quit();
    fastify.log.info('Redis connection closed');
  });
}

export default fp(redisPlugin, { name: 'redis', dependencies: ['database'] });
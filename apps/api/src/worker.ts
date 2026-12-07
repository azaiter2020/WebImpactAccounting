import Fastify from 'fastify';
import { getEnv } from './config/index.js';
import databasePlugin from './plugins/database.js';
import queuePlugin from './plugins/queue.js';

async function main() {
  const env = getEnv();
  const fastify = Fastify({
    logger: {
      level: env.LOG_LEVEL,
    },
  });

  await fastify.register(databasePlugin);
  await fastify.register(queuePlugin);

  fastify.get('/health', async () => ({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    role: 'worker',
  }));

  await fastify.listen({ port: env.PORT + 1, host: env.HOST });
  fastify.log.info(`Worker listening on ${env.HOST}:${env.PORT + 1}`);

  const shutdown = async () => {
    await fastify.close();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((error) => {
  console.error('Failed to start worker:', error);
  process.exit(1);
});

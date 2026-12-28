import { getEnv } from './config/index.js';
import { buildApp } from './app.js';
import { closeOnSignal } from './utils/shutdown.js';
import { sealStoredTotpSecrets } from './modules/identity/totp-secrets.js';

async function main() {
  const env = getEnv();
  const fastify = await buildApp();
  closeOnSignal(fastify);

  try {
    await sealStoredTotpSecrets(fastify);
    await fastify.listen({ port: env.PORT, host: env.HOST });
    fastify.log.info(`🚀 Server listening on ${env.HOST}:${env.PORT}`);
    if (env.SWAGGER_ENABLED) {
      fastify.log.info(`📚 Swagger documentation available at http://${env.HOST}:${env.PORT}/docs`);
    }
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
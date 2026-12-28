import type { FastifyInstance } from 'fastify';

/**
 * Stops the server when the host asks for it (a deploy, Ctrl+C): it takes no new requests,
 * finishes the ones in progress, closes its connections and ends the process.
 */
export function closeOnSignal(fastify: Pick<FastifyInstance, 'close' | 'log' | 'server'>, exit: (code: number) => void = process.exit): void {
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    // A client (the web app's proxy) keeps its connection open after its last answer, for over a
    // minute: drop each one once it is idle, or the host ends the process before it has closed.
    const idle = setInterval(() => fastify.server.closeIdleConnections(), 100);
    try {
      await fastify.close();
      exit(0);
    } catch (error) {
      fastify.log.error(error, 'could not shut down cleanly');
      exit(1);
    } finally {
      clearInterval(idle);
    }
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

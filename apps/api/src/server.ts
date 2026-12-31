import { buildApp } from './app.js';
import { env } from './config/env.js';
import { closePools } from './db/pool.js';
import { closeRedis, initRedis } from './db/redis.js';

async function main() {
  const redisUp = await initRedis();
  console.log(`[api] Redis status: ${redisUp ? 'connected' : 'unavailable (using local Pub/Sub fallback)'}`);

  const app = await buildApp();
  await app.listen({ host: env.API_HOST, port: env.API_PORT });
  console.log(`[api] Listening at http://${env.API_HOST}:${env.API_PORT}`);

  const shutdown = async () => {
    await app.close();
    await closeRedis();
    await closePools();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] Fatal startup error:', err);
  process.exit(1);
});

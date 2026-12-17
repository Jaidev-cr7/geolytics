import { getEnv } from './config/env.js';
import { createApp } from './app.js';
import { prisma } from './lib/db.js';
import { logger } from './lib/logger.js';
import { closeRedis } from './lib/redis.js';
import { seedSystemDefaults } from './modules/providers/seed.js';

async function main(): Promise<void> {
  const env = getEnv();
  await seedSystemDefaults();

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, env: env.NODE_ENV, providerMode: env.PROVIDER_MODE },
      'GEOlytics API server listening',
    );
  });
  server.requestTimeout = 30000;

  const shutdown = async () => {
    logger.info('Shutting down API server...');
    server.close(async () => {
      await prisma.$disconnect();
      await closeRedis();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, 'API failed to start');
  process.exit(1);
});

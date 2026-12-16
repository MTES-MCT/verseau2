import './monitoring/instrument.api';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './api/api.module';
import { frontendStaticLogger } from './api/frontend/frontendStaticLogger.middleware';
import { MigrationService } from './infra/database/migration.service';
import cookieParser from 'cookie-parser';
import { LoggerService } from '@shared/logger/logger.service';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

async function bootstrapServer() {
  const logger = new LoggerService('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    logger,
  });

  app.use(frontendStaticLogger(new LoggerService('FrontendStatic')));

  if (process.env.DISABLE_INDEXING === 'true') {
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    });
  }

  app.use(cookieParser());
  app.set('trust proxy', true);
  // Run migrations before starting the server (with advisory lock for multi-instance safety)
  const migrationService = app.get(MigrationService);
  try {
    await migrationService.runMigrationsIfEnabled();
  } catch (error) {
    logger.error('Migration failed on startup; stopping the API', error);
    process.exit(1);
  }

  // Enable Nest lifecycle hooks on shutdown signals (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  if (process.env.CORS_ORIGIN) {
    app.enableCors({
      origin: process.env.CORS_ORIGIN,
      credentials: true,
    });
  }
  app.setGlobalPrefix('api');

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrapServer();

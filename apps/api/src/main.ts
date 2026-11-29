import * as dotenv from 'dotenv';
dotenv.config();

import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { ZodValidationFilter } from './common/filters/zod-validation.filter';
import { isMetricsEnabled } from '@ridemind/observability';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  // Global filters
  app.useGlobalFilters(new ZodValidationFilter());

  // Startup configuration validation
  if (!process.env.API_KEY_HASH) {
    logger.warn('WARNING: API_KEY_HASH is not defined in environment!');
  }
  if (!process.env.DATABASE_URL) {
    logger.warn('WARNING: DATABASE_URL is not defined in environment!');
  }
  if (!process.env.REDIS_URL) {
    logger.warn('WARNING: REDIS_URL is not defined in environment!');
  }
  logger.log(
    `Metrics endpoint ${isMetricsEnabled() ? 'enabled' : 'disabled'} (METRICS_ENABLED)`,
  );

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  await app.listen(port);
  logger.log(`API running on http://localhost:${port}`);
}

bootstrap();

import * as dotenv from 'dotenv';
dotenv.config();

import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { ZodValidationFilter } from './common/filters/zod-validation.filter';
import { validateStartupConfig } from './common/config/startup-config';
import { registerGracefulShutdown } from './common/shutdown/graceful-shutdown';
import { isMetricsEnabled } from '@ridemind/observability';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  validateStartupConfig(process.env, logger);
  const app = await NestFactory.create(AppModule);

  // Global filters
  app.useGlobalFilters(new ZodValidationFilter());

  logger.log(
    `Metrics endpoint ${isMetricsEnabled() ? 'enabled' : 'disabled'} (METRICS_ENABLED)`,
  );

  const configuredDrainMs = Number.parseInt(
    process.env.SHUTDOWN_DRAIN_TIMEOUT_MS ?? '5000',
    10,
  );
  registerGracefulShutdown(app, logger, {
    timeoutMs:
      Number.isFinite(configuredDrainMs) && configuredDrainMs >= 0
        ? configuredDrainMs
        : 5000,
  });

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  await app.listen(port);
  logger.log(`API running on http://localhost:${port}`);
}

bootstrap();

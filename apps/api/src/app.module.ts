import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { isMetricsEnabled } from '@ridemind/observability';
import { HealthModule } from './health/health.module';
import { InvestigationsModule } from './investigations/investigations.module';
import { MetricsModule } from './metrics/metrics.module';
import { RequestLoggingMiddleware } from './common/middleware/request-logging.middleware';

@Module({
  imports: [
    HealthModule,
    InvestigationsModule,
    ...(isMetricsEnabled() ? [MetricsModule] : []),
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLoggingMiddleware).forRoutes('*');
  }
}

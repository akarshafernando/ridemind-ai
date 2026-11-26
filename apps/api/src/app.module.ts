import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module';
import { InvestigationsModule } from './investigations/investigations.module';

@Module({
  imports: [HealthModule, InvestigationsModule],
})
export class AppModule {}

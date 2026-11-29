import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { prismaClientProvider } from '../common/database/prisma-client.provider';

@Module({
  controllers: [HealthController],
  providers: [prismaClientProvider],
})
export class HealthModule {}

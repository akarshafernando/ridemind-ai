import { Module } from '@nestjs/common';
import { InvestigationsController } from './investigations.controller';
import { InvestigationsService } from './investigations.service';
import { prismaClientProvider } from '../common/database/prisma-client.provider';

@Module({
  controllers: [InvestigationsController],
  providers: [InvestigationsService, prismaClientProvider],
  exports: [InvestigationsService],
})
export class InvestigationsModule {}

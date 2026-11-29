import { Provider } from '@nestjs/common';
import { getPrismaClient, PrismaClient } from '@ridemind/database';

/** Injectable Prisma boundary so destructive E2E tests can supply ridemind_test. */
export const PRISMA_CLIENT = 'PRISMA_CLIENT';

export const prismaClientProvider: Provider<PrismaClient> = {
  provide: PRISMA_CLIENT,
  useFactory: (): PrismaClient => getPrismaClient(),
};

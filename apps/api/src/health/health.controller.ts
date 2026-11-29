import { Controller, Get, HttpStatus, Inject, Optional, Res } from '@nestjs/common';
import { Response } from 'express';
import { getPrismaClient, PrismaClient } from '@ridemind/database';
import { PRISMA_CLIENT } from '../common/database/prisma-client.provider';
import Redis from 'ioredis';

@Controller('health')
export class HealthController {
  constructor(
    @Optional() @Inject(PRISMA_CLIENT) private readonly prisma?: PrismaClient,
  ) {}

  @Get()
  async getHealth(@Res() res: Response) {
    let dbStatus = 'disconnected';
    let redisStatus = 'disconnected';

    // Check PostgreSQL
    try {
      const prisma = this.prisma ?? getPrismaClient();
      await prisma.$queryRaw`SELECT 1`;
      dbStatus = 'connected';
    } catch {
      dbStatus = 'disconnected';
    }

    // Check Redis
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    let redis: Redis | undefined;
    try {
      redis = new Redis(redisUrl, {
        connectTimeout: 2000,
        maxRetriesPerRequest: 1,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      await redis.connect();
      const pong = await redis.ping();
      if (pong === 'PONG') {
        redisStatus = 'connected';
      }
    } catch {
      redisStatus = 'disconnected';
    } finally {
      if (redis) {
        try {
          await redis.quit();
        } catch {
          redis.disconnect();
        }
      }
    }

    const isHealthy = dbStatus === 'connected' && redisStatus === 'connected';

    return res.status(isHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status: isHealthy ? 'healthy' : 'unhealthy',
      services: {
        database: dbStatus,
        redis: redisStatus,
      },
      timestamp: new Date().toISOString(),
    });
  }
}

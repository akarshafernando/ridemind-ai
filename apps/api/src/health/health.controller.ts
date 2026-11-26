import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { Response } from 'express';
import { getPrismaClient } from '@ridemind/database';
import Redis from 'ioredis';

@Controller('health')
export class HealthController {
  @Get()
  async getHealth(@Res() res: Response) {
    let dbStatus = 'disconnected';
    let redisStatus = 'disconnected';

    // Check PostgreSQL
    try {
      const prisma = getPrismaClient();
      await prisma.$queryRaw`SELECT 1`;
      dbStatus = 'connected';
    } catch {
      dbStatus = 'disconnected';
    }

    // Check Redis
    try {
      const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
      const redis = new Redis(redisUrl, {
        connectTimeout: 2000,
        maxRetriesPerRequest: 1,
        lazyConnect: true,
      });
      await redis.connect();
      const pong = await redis.ping();
      if (pong === 'PONG') {
        redisStatus = 'connected';
      }
      await redis.quit();
    } catch {
      redisStatus = 'disconnected';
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

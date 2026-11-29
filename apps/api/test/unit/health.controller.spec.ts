import { Response } from 'express';
import { HealthController } from '../../src/health/health.controller';

const mockGetPrismaClient = jest.fn();
jest.mock('@ridemind/database', () => ({
  getPrismaClient: () => mockGetPrismaClient(),
}));

type MockRedisInstance = {
  connect: jest.Mock;
  ping: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  status: string;
};

const redisInstances: MockRedisInstance[] = [];

jest.mock('ioredis', () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => {
      const inst: MockRedisInstance = {
        connect: jest.fn().mockRejectedValue(new Error('connect fail')),
        ping: jest.fn().mockResolvedValue('PONG'),
        quit: jest.fn().mockResolvedValue('OK'),
        disconnect: jest.fn(),
        status: 'end',
      };
      redisInstances.push(inst);
      return inst;
    }),
  };
});

function mockRes() {
  const res: Partial<Response> = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res as Response;
}

describe('HealthController Redis cleanup', () => {
  beforeEach(() => {
    redisInstances.length = 0;
    mockGetPrismaClient.mockReturnValue({
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    });
    process.env.REDIS_URL = 'redis://localhost:6379';
  });

  it('repeated failed probes leave no open clients', async () => {
    const controller = new HealthController();

    for (let i = 0; i < 5; i++) {
      await controller.getHealth(mockRes());
    }

    expect(redisInstances).toHaveLength(5);
    for (const inst of redisInstances) {
      const closed = inst.quit.mock.calls.length + inst.disconnect.mock.calls.length;
      expect(closed).toBeGreaterThanOrEqual(1);
    }
  });
});

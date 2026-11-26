import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import { ApiKeyGuard } from '../../src/common/guards/api-key.guard';

describe('ApiKeyGuard', () => {
  let guard: ApiKeyGuard;
  const originalEnv = process.env;
  const rawKey = 'rm_test_secret_key';
  const validHash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');

  beforeEach(() => {
    guard = new ApiKeyGuard();
    process.env = { ...originalEnv, API_KEY_HASH: validHash };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  const createMockContext = (headerValue?: string) => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: headerValue ? { 'x-api-key': headerValue } : {},
        }),
      }),
    } as unknown as ExecutionContext;
  };

  it('should allow request with valid x-api-key', () => {
    const context = createMockContext(rawKey);
    expect(guard.canActivate(context)).toBe(true);
  });

  it('should throw UnauthorizedException when header is missing', () => {
    const context = createMockContext(undefined);
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });

  it('should throw UnauthorizedException when header is invalid', () => {
    const context = createMockContext('wrong_key');
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });
});

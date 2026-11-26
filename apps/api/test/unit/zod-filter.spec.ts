import { ArgumentsHost, HttpStatus } from '@nestjs/common';
import { ZodValidationFilter } from '../../src/common/filters/zod-validation.filter';
import { z } from 'zod';

describe('ZodValidationFilter', () => {
  let filter: ZodValidationFilter;

  beforeEach(() => {
    filter = new ZodValidationFilter();
  });

  it('should format ZodError into NestJS standard exception envelope', () => {
    const schema = z.object({
      pickup_latitude: z.number().min(-90).max(90),
    });

    let zodError: z.ZodError | null = null;
    try {
      schema.parse({ pickup_latitude: 100 });
    } catch (err) {
      zodError = err as z.ZodError;
    }

    expect(zodError).not.toBeNull();

    const mockResponse = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
      }),
    } as unknown as ArgumentsHost;

    filter.catch(zodError!, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(mockResponse.json).toHaveBeenCalledWith({
      statusCode: 400,
      message: [expect.stringContaining('pickup_latitude')],
      error: 'Bad Request',
    });
  });
});

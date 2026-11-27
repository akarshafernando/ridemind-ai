import { z } from 'zod';

export const TraceIdSchema = z.string().min(1).max(128).optional();
export const LatitudeSchema = z.number().min(-90).max(90);
export const LongitudeSchema = z.number().min(-180).max(180);
export const IsoUtcDatetimeSchema = z.string().datetime({ offset: true });

export const MAX_DATE_RANGE_DAYS = 31;
export const MAX_DATE_RANGE_MS = MAX_DATE_RANGE_DAYS * 24 * 60 * 60 * 1000;

export const DateRangeSchema = z
  .object({
    startDate: IsoUtcDatetimeSchema,
    endDate: IsoUtcDatetimeSchema,
  })
  .refine(
    (d) => Date.parse(d.startDate) < Date.parse(d.endDate),
    { message: 'startDate must be strictly before endDate' },
  )
  .refine(
    (d) => Date.parse(d.endDate) - Date.parse(d.startDate) <= MAX_DATE_RANGE_MS,
    { message: `Date range must not exceed ${MAX_DATE_RANGE_DAYS} days` },
  );

export const PaginationSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).default(0),
});

export const FareFilterSchema = z
  .object({
    minFare: z.number().min(0).optional(),
    maxFare: z.number().min(0).optional(),
  })
  .refine(
    (f) => f.minFare === undefined || f.maxFare === undefined || f.minFare <= f.maxFare,
    { message: 'minFare must be <= maxFare' },
  );

export const McpToolErrorCodeSchema = z.enum([
  'UPSTREAM_TIMEOUT',
  'UPSTREAM_5XX',
  'UPSTREAM_4XX',
  'VALIDATION_ERROR',
  'RESPONSE_VALIDATION_ERROR',
  'DB_ERROR',
  'INTERNAL_ERROR',
]);

export const McpToolErrorSchema = z.object({
  code: McpToolErrorCodeSchema,
  retryable: z.boolean(),
  statusCode: z.number().int().optional(),
  message: z.string(),
});

export type McpToolErrorCode = z.infer<typeof McpToolErrorCodeSchema>;
export type McpToolError = z.infer<typeof McpToolErrorSchema>;

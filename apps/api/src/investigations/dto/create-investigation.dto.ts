import { z } from 'zod';

export const createInvestigationSchema = z.object({
  pickup_longitude: z.number().min(-180).max(180),
  pickup_latitude: z.number().min(-90).max(90),
  dropoff_longitude: z.number().min(-180).max(180),
  dropoff_latitude: z.number().min(-90).max(90),
  pickup_datetime: z
    .string()
    .datetime({
      offset: true,
      message: 'pickup_datetime must be a valid ISO 8601 datetime string with offset',
    })
    .transform((value) => new Date(value).toISOString()),
  passenger_count: z.number().int().min(1).max(8),
});

export type CreateInvestigationDto = z.infer<typeof createInvestigationSchema>;

import { z } from 'zod';

export const createInvestigationSchema = z.object({
  pickup_longitude: z.number().min(-180).max(180),
  pickup_latitude: z.number().min(-90).max(90),
  dropoff_longitude: z.number().min(-180).max(180),
  dropoff_latitude: z.number().min(-90).max(90),
  pickup_datetime: z.string().datetime({ message: 'pickup_datetime must be a valid ISO 8601 datetime string' }),
  passenger_count: z.number().int().positive().max(10),
});

export type CreateInvestigationDto = z.infer<typeof createInvestigationSchema>;

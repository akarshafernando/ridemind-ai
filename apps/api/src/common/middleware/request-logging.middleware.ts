import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { createLogger, metrics } from '@ridemind/observability';

type RoutedRequest = Request & {
  route?: { path?: string | string[] };
};

/** API ingress logging and the sole producer of the API request metrics. */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  private readonly logger = createLogger('api');

  use(req: Request, res: Response, next: NextFunction): void {
    const requestIdHeader = req.headers['x-request-id'];
    const requestId =
      typeof requestIdHeader === 'string' && requestIdHeader.length > 0
        ? requestIdHeader
        : randomUUID();
    res.setHeader('x-request-id', requestId);

    const startedAt = process.hrtime.bigint();
    res.once('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const route = routeTemplate(req as RoutedRequest);
      const httpStatus = res.statusCode;

      this.logger.info(`${req.method} ${route}`, {
        request_id: requestId,
        http_status: httpStatus,
        duration_ms: Math.round(durationMs * 100) / 100,
        status: httpStatus >= 400 ? 'failed' : 'completed',
      });
      metrics.increment('rm_api_requests_total', {
        route,
        status: String(httpStatus),
      });
      metrics.observe('rm_api_request_duration_ms', durationMs, { route });
    });

    next();
  }
}

/** Bounded route template only — raw IDs and query strings never become labels. */
function routeTemplate(req: RoutedRequest): string {
  const routePath = req.route?.path;
  if (typeof routePath === 'string' && routePath.length > 0) {
    return `${req.baseUrl}${routePath}`;
  }
  return 'unmatched';
}

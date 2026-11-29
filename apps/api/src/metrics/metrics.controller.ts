import {
  Controller,
  Get,
  NotFoundException,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { isMetricsEnabled, metrics } from '@ridemind/observability';
import { ApiKeyGuard } from '../common/guards/api-key.guard';

@Controller('api/v1/metrics')
@UseGuards(ApiKeyGuard)
export class MetricsController {
  @Get()
  getMetrics(@Res() res: Response): void {
    if (!isMetricsEnabled()) {
      throw new NotFoundException();
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(metrics.render());
  }
}

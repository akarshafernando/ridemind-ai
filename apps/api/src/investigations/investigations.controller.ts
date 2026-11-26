import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Headers,
  UseGuards,
  Res,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiKeyGuard } from '../common/guards/api-key.guard';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import {
  CreateInvestigationDto,
  createInvestigationSchema,
} from './dto/create-investigation.dto';
import { InvestigationsService } from './investigations.service';

@Controller('api/v1/investigations')
@UseGuards(ApiKeyGuard)
export class InvestigationsController {
  constructor(private readonly investigationsService: InvestigationsService) {}

  @Post()
  async createInvestigation(
    @Body(new ZodValidationPipe(createInvestigationSchema))
    body: CreateInvestigationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res() res: Response,
  ) {
    const { statusCode, data } =
      await this.investigationsService.createInvestigation(body, idempotencyKey);
    return res.status(statusCode).json(data);
  }

  @Get(':id')
  async getInvestigation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ) {
    const data = await this.investigationsService.getInvestigationById(id);
    return res.status(HttpStatus.OK).json(data);
  }
}

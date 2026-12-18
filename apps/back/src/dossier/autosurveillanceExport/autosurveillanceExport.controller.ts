import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import {
  downloadAutosurveillanceExport,
  getAutosurveillanceExportStatus,
  getExportRights,
  listAutosurveillanceExports,
  submitAutosurveillanceExport,
  type RouteBody,
  type RouteParams,
  type RouteQuery,
  type RouteResponse,
} from '@lib/dossier';
import { MeGuard } from '@authentication/me.guard';
import type { CustomRequest } from '@shared/constants/customRequest';
import { LoggerService } from '@shared/logger/logger.service';
import { ZodValidationPipe } from '@shared/schema/zodValidation.pipe';
import { AutosurveillanceExportService } from './autosurveillanceExport.service';

@Controller('depot/exports')
@UseGuards(MeGuard)
export class AutosurveillanceExportController {
  constructor(
    private readonly exports: AutosurveillanceExportService,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(AutosurveillanceExportController.name);
  }

  @Get('droits')
  async rights(@Req() req: CustomRequest): Promise<RouteResponse<typeof getExportRights>> {
    const { canExportQualified } = await this.exports.currentAccess(req);
    return { canExportQualified };
  }

  @Get()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  list(
    @Req() req: CustomRequest,
    @Query(new ZodValidationPipe(listAutosurveillanceExports.query))
    query: RouteQuery<typeof listAutosurveillanceExports>,
  ): Promise<RouteResponse<typeof listAutosurveillanceExports>> {
    return this.exports.list(req, query);
  }

  @Post()
  @HttpCode(202)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  submit(
    @Req() req: CustomRequest,
    @Body(new ZodValidationPipe(submitAutosurveillanceExport.body))
    body: RouteBody<typeof submitAutosurveillanceExport>,
  ): Promise<RouteResponse<typeof submitAutosurveillanceExport>> {
    return this.exports.submit(req, body);
  }

  @Get(':exportId/status')
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  getStatus(
    @Req() req: CustomRequest,
    @Param(new ZodValidationPipe(getAutosurveillanceExportStatus.params))
    { exportId }: RouteParams<typeof getAutosurveillanceExportStatus>,
  ): Promise<RouteResponse<typeof getAutosurveillanceExportStatus>> {
    return this.exports.getStatus(req, exportId);
  }

  @Get(':exportId/file')
  @Throttle({ default: { ttl: 60_000, limit: 8 } })
  async download(
    @Req() req: CustomRequest,
    @Param(new ZodValidationPipe(downloadAutosurveillanceExport.params))
    { exportId }: RouteParams<typeof downloadAutosurveillanceExport>,
    @Res() res: Response,
  ): Promise<void> {
    if (res.destroyed) {
      return;
    }
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    try {
      const { stream, filename, type } = await this.exports.download(req, exportId, abort.signal);
      res.attachment(filename);
      res.type(type);
      res.set('Access-Control-Expose-Headers', 'Content-Disposition');
      try {
        await pipeline(stream, res, { signal: abort.signal });
      } catch {
        if (!abort.signal.aborted) {
          this.logger.warn('Le flux de téléchargement de l’export Verseau a été interrompu.');
        }
      }
    } finally {
      res.off('close', onClose);
    }
  }
}

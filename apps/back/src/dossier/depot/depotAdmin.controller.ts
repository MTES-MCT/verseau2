import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import { DepotService } from './depot.service';
import { sendDepotDownload } from './depotDownload';
import type { Response } from 'express';
import { IsAdminGuard } from '@authentication/isAdmin.guard';
import type { RouteParams, RouteResponse } from '@lib/dossier';
import { listAllDepots, downloadAdminRapport, downloadAdminXml } from '@lib/dossier';
import { ZodValidationPipe } from '@shared/schema/zodValidation.pipe';
import { mapDepotEntityToDepotDto } from './depot.mapper';

@UseGuards(IsAdminGuard)
@Controller('admin/depot')
export class DepotAdminController {
  constructor(private readonly depotService: DepotService) {}

  @Get()
  async listDepots(): Promise<RouteResponse<typeof listAllDepots>> {
    const depots = await this.depotService.findAllByAdmin();
    return depots.map((depot) => mapDepotEntityToDepotDto(depot));
  }

  // TODO : utiliser une URL signée pour sécuriser l'accès au rapport pouré éviter le back de faire passe plat
  @Get(':id/rapport')
  async downloadRapportFile(
    @Param(new ZodValidationPipe(downloadAdminRapport['params'])) { id }: RouteParams<typeof downloadAdminRapport>,
    @Res() res: Response,
  ): Promise<void> {
    await sendDepotDownload(res, (signal) => this.depotService.downloadRapport(id, signal), 'application/pdf');
  }

  @Get(':id/xml')
  async downloadXmlFile(
    @Param(new ZodValidationPipe(downloadAdminXml['params'])) { id }: RouteParams<typeof downloadAdminXml>,
    @Res() res: Response,
  ): Promise<void> {
    await sendDepotDownload(res, (signal) => this.depotService.downloadXml(id, signal), 'application/xml');
  }
}

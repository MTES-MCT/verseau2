import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ControleSandreStatus, ControleStatus, DepotStatus, DepotStep, EtapeMetier } from '@lib/dossier';
import type { CreateDepotModel, DepotModel } from './depot.model';
import { DepotGateway } from './depot.gateway';
import { S3 } from '@infra/s3/s3';
import { LoggerService } from '@shared/logger/logger.service';
import { canDownloadAnalyzedXml } from './antivirusAnalysis.model';

@Injectable()
export class DepotService {
  constructor(
    @Inject(DepotGateway) private readonly depotGateway: DepotGateway,
    @Inject(S3) private readonly s3: S3,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(DepotService.name);
  }

  async create(depotData: CreateDepotModel): Promise<DepotModel> {
    const newDepot = await this.depotGateway.createDepot({
      ...depotData,
    });

    return newDepot;
  }

  async findById(id: string): Promise<DepotModel> {
    const depot = await this.depotGateway.findDepotById(id);
    if (!depot) {
      throw new NotFoundException(`Depot with id ${id} not found`);
    }
    return depot;
  }

  async findDepotByIdWithUser(id: string): Promise<DepotModel> {
    const depot = await this.depotGateway.findDepotById(id);
    if (!depot) {
      throw new NotFoundException(`Depot with id ${id} not found`);
    }
    return depot;
  }

  async findAllByAdmin(): Promise<DepotModel[]> {
    return await this.depotGateway.findAllDepotsByAdmin();
  }

  async findByUserId(userId: string): Promise<DepotModel[]> {
    return await this.depotGateway.findByUserId(userId);
  }

  async findByItvCdn(itvCdn: number): Promise<DepotModel[]> {
    return await this.depotGateway.findByItvCdn(itvCdn);
  }

  async update(id: string, updateData: Partial<Omit<DepotModel, 'id' | 'createdAt'>>): Promise<DepotModel> {
    const depot = await this.depotGateway.findDepotById(id);
    if (!depot) {
      throw new NotFoundException(`Depot with id ${id} not found`);
    }
    const updatedDepot = await this.depotGateway.updateDepot(id, updateData);
    if (!updatedDepot) {
      throw new NotFoundException(`Depot with id ${id} not found`);
    }
    return updatedDepot;
  }

  async startFileProcessing(id: string, filePath: string): Promise<boolean> {
    const updatedDepot = await this.depotGateway.updateDepot(
      id,
      {
        status: DepotStatus.EN_COURS_DE_TRAITEMENT,
        step: DepotStep.CONTROLE_IN_PROGRESS,
        etapeMetier: EtapeMetier.CONTROLE_REFERENTIEL,
        controleStatus: ControleStatus.PENDING,
        controleSandreStatus: ControleSandreStatus.PENDING,
      },
      filePath,
    );
    return updatedDepot !== null;
  }

  async downloadRapport(depotId: string, signal?: AbortSignal) {
    const depot = await this.findById(depotId);

    if (!depot.rapportPath) {
      throw new NotFoundException(`Rapport not found for depot: ${depotId}`);
    }
    try {
      return { ...(await this.s3.downloadStream(depot.rapportPath, signal)), filename: `rapport-${depot.id}.pdf` };
    } catch (error) {
      this.logger.error(`Failed to download rapport for depot ${depotId} from path ${depot.rapportPath}`, error);
      throw new NotFoundException(`Rapport not found in storage for depot: ${depotId}`);
    }
  }

  async downloadXml(depotId: string, signal?: AbortSignal) {
    const depot = await this.findById(depotId);

    if (!canDownloadAnalyzedXml(depot.path, depot.antivirusAnalysis)) {
      throw new ForbiddenException('Fichier XML indisponible : contrôle antivirus non validé.');
    }

    if (!depot.path) {
      throw new NotFoundException(`XML file not found for depot: ${depotId}`);
    }

    try {
      return { ...(await this.s3.downloadStream(depot.path, signal)), filename: depot.nomOriginalFichier };
    } catch {
      this.logger.warn('XML download refused or unavailable', { depotId });
      throw new NotFoundException(`XML file not found in storage for depot: ${depotId}`);
    }
  }
}

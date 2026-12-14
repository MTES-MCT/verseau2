import { Injectable } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { DepotEntity } from './depot.entity';
import { DepotModel, UpdateDepotModel } from './depot.model';
import { DepotGateway } from './depot.gateway';
import { AntivirusStatus, DepotStep, isAntivirusAccepted } from '@lib/dossier';
import { mapDepotEntityToModel } from './depot.mapper';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';

@Injectable()
export class DepotRepository extends Repository<DepotEntity> implements DepotGateway {
  constructor(private dataSource: DataSource) {
    super(DepotEntity, dataSource.createEntityManager());
  }

  async createDepot(depot: Partial<DepotModel>): Promise<DepotModel> {
    const { antivirusAnalysis: _analysis, ...data } = depot;
    const newDepot = this.create(data);
    newDepot.updateStep(DepotStep.PENDING);
    const savedDepot = await this.save(newDepot);
    return mapDepotEntityToModel(savedDepot);
  }

  async findDepotById(id: string): Promise<DepotModel | null> {
    const entity = await this.findOne({
      where: { id },
      relations: { user: true, masa: true, antivirusAnalysis: true },
    });
    return entity ? mapDepotEntityToModel(entity) : null;
  }

  async findDepotByIdWithUser(id: string): Promise<DepotModel | null> {
    return await this.findDepotById(id);
  }

  async findAllDepotsByAdmin(): Promise<DepotModel[]> {
    const entities = await this.find({
      relations: { user: true, masa: true, antivirusAnalysis: true },
      order: {
        createdAt: 'DESC',
      },
    });
    return entities.map(mapDepotEntityToModel);
  }
  async updateDepot(id: string, updateData: UpdateDepotModel, processingFilePath?: string): Promise<DepotModel | null> {
    return await this.manager.transaction(async (manager) => {
      const entity = await manager.findOne(DepotEntity, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });

      if (entity) {
        // Load separately: PostgreSQL cannot lock the nullable side of an outer join.
        const analysis = await manager.findOne(AntivirusAnalysisEntity, { where: { depotId: id } });
        entity.antivirusAnalysis = analysis;
        if (processingFilePath !== undefined) {
          // Both scan finalization and the parser's first step lock the parent row.
          // A quarantine committed while process_file was queued must still block it.
          if (entity.path !== processingFilePath) {
            return null;
          }
          // Jobs queued before the antivirus rollout can have no analysis, or have been
          // backfilled as legacy_unverified after they started.
          if (
            analysis &&
            (analysis.filePath !== processingFilePath ||
              (!isAntivirusAccepted(analysis.status) && analysis.status !== AntivirusStatus.LEGACY_UNVERIFIED))
          ) {
            return null;
          }
        }
        if (updateData.step !== undefined) {
          entity.updateStep(updateData.step);
        }
        // Only DepotAntivirusGateway can modify verdicts; old full-model updates cannot reset them.
        const { antivirusAnalysis: _analysis, ...data } = updateData as Partial<DepotEntity>;
        Object.assign(entity, data);

        await manager.save(entity);
        return mapDepotEntityToModel(entity);
      }
      return null;
    });
  }

  async findByUserId(userId: string): Promise<DepotModel[]> {
    const entities = await this.find({
      where: { user: { id: userId } },
      relations: { masa: true, antivirusAnalysis: true },
      order: {
        createdAt: 'DESC',
      },
    });
    return entities.map(mapDepotEntityToModel);
  }

  async findByItvCdn(itvCdn: number): Promise<DepotModel[]> {
    const entities = await this.find({
      where: { itvCdn },
      relations: { masa: true, antivirusAnalysis: true },
      order: {
        createdAt: 'DESC',
      },
    });
    return entities.map(mapDepotEntityToModel);
  }
}

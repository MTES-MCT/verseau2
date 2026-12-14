import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DepotStatus, DepotStep } from '@lib/dossier';
import { QueueGateway, type Queue } from '@queue/queue';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotEntity } from './depot.entity';
import { normalizeAntivirusAnalysis } from './antivirusAnalysis.model';
import { DepotAntivirusGateway, DepotAntivirusTransaction } from './depotAntivirus.gateway';

@Injectable()
export class DepotAntivirusRepository implements DepotAntivirusGateway {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(QueueGateway) private readonly queue: Queue,
  ) {}

  async withLockedDepot<T>(
    depotId: string,
    operation: (transaction: DepotAntivirusTransaction) => Promise<T>,
  ): Promise<T | undefined> {
    return this.dataSource.transaction(async (manager) => {
      // Lock the parent first, even when no analysis exists yet.
      const depot = await manager.findOne(DepotEntity, {
        where: { id: depotId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!depot) {
        return;
      }

      const previous = await manager.findOne(AntivirusAnalysisEntity, { where: { depotId } });
      const { path, status, step } = depot;
      return operation({
        depot: { path, status, step, antivirusAnalysis: normalizeAntivirusAnalysis(depotId, previous) },
        saveAnalysis: async (data) => {
          const analysis = previous ?? new AntivirusAnalysisEntity();
          Object.assign(analysis, { depotId, ...data });
          await manager.save(analysis);
        },
        rejectDepot: async (error) => {
          depot.error = error;
          depot.status = DepotStatus.REJETE;
          depot.updateStep(DepotStep.CONTROLE_FAILED);
          await manager.save(depot);
        },
        send: async (name, data, options) => {
          const id = await this.queue.send(name, data, {
            ...options,
            db: { executeSql: async (sql, values) => ({ rows: await manager.query<object[]>(sql, values) }) },
          });
          if (!id) {
            throw new Error(`Failed to enqueue ${name}`);
          }
          return id;
        },
      });
    });
  }
}

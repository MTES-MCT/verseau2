import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, LessThanOrEqual, MoreThan } from 'typeorm';
import { QueueGateway, QueueName, type Queue } from '@queue/queue';
import { AutosurveillanceExportEntity } from './autosurveillanceExport.entity';
import type {
  AutosurveillanceExportGateway,
  ExportJob,
  ExportJobData,
  ExportListCriteria,
  ExportOwner,
  ExportProgress,
  ExportRequest,
} from './autosurveillanceExport.gateway';

const CLEANUP_GRACE_MS = 5 * 60 * 1_000;

@Injectable()
export class AutosurveillanceExportRepository implements AutosurveillanceExportGateway {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(QueueGateway) private readonly queue: Queue,
  ) {}

  async reserve({ owner, ...job }: ExportRequest, now: Date): Promise<ExportJob> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AutosurveillanceExportEntity);
      const request = { ...owner, requestId: job.requestId };
      await repository.delete({ ...request, expiresAt: LessThanOrEqual(now) });
      const queueJobId = randomUUID();
      await repository
        .createQueryBuilder()
        .insert()
        .values({ ...owner, ...job, queueJobId })
        .orIgnore()
        .execute();
      const row = await repository.findOneByOrFail(request);
      if (row.id === job.id) {
        const send = this.sendInTransaction(manager);
        const data = { exportId: job.id };
        await send<ExportJobData>(QueueName.start_export_xml, data, { id: queueJobId });
        await send<ExportJobData>(QueueName.cleanup_export_xml, data, {
          startAfter: new Date(job.expiresAt.getTime() + CLEANUP_GRACE_MS),
        });
      }
      return this.toJob(row);
    });
  }

  async listOwned({ owner, agCdn, canExportQualified, steuCodes, sclCodes, now, page, pageSize }: ExportListCriteria) {
    return this.dataSource
      .getRepository(AutosurveillanceExportEntity)
      .createQueryBuilder('job')
      .select(['job.id', 'job.form', 'job.status', 'job.expiresAt'])
      .where({ ...owner, expiresAt: MoreThan(now) })
      .andWhere("(job.form->>'agCdn' IS NULL OR job.form->>'agCdn' = :agCdn)", { agCdn: String(agCdn) })
      .andWhere("(:canExportQualified OR job.form->>'typeFlux' <> 'qualifie')", { canExportQualified })
      .andWhere(
        `NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(job.form->'ouvrages') AS ouvrage
          WHERE (
            (ouvrage->>'typeOuvrage' = 'steu' AND ouvrage->>'codeSandre' = ANY(:steuCodes))
            OR (ouvrage->>'typeOuvrage' = 'scl' AND ouvrage->>'codeSandre' = ANY(:sclCodes))
          ) IS NOT TRUE
        )`,
        { steuCodes, sclCodes },
      )
      .orderBy('job.expiresAt', 'DESC')
      .addOrderBy('job.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();
  }

  async findOwned(id: string, owner: ExportOwner, now: Date): Promise<ExportJob | null> {
    const row = await this.dataSource
      .getRepository(AutosurveillanceExportEntity)
      .findOneBy({ id, ...owner, expiresAt: MoreThan(now) });
    return row && this.toJob(row);
  }

  async advance(
    id: string,
    jobId: string,
    operation: (job: ExportJob, send: Queue['send']) => Promise<ExportProgress>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AutosurveillanceExportEntity);
      // Serialize attempts for an export and ignore redeliveries after a committed handoff.
      const row = await repository.findOne({
        where: { id, queueJobId: jobId, status: 'pending' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.expiresAt.getTime() <= Date.now()) {
        return;
      }
      const progress = await operation(this.toJob(row), this.sendInTransaction(manager));
      await repository.update(id, progress);
    });
  }

  async expire(id: string, removeFile: () => Promise<void>): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AutosurveillanceExportEntity);
      const row = await repository.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (row && row.expiresAt.getTime() > Date.now()) {
        throw new Error('Export cleanup scheduled before expiration');
      }
      // Remove even if a repeated request replaced the expired row, or the upload succeeded before a rollback.
      await removeFile();
      await repository.delete(id);
    });
  }

  private sendInTransaction(manager: EntityManager): Queue['send'] {
    return async (name, data, options) => {
      const id = await this.queue.send(name, data, {
        ...options,
        db: { executeSql: async (sql, values) => ({ rows: await manager.query<object[]>(sql, values) }) },
      });
      if (!id) {
        throw new Error(`Failed to enqueue ${name}`);
      }
      return id;
    };
  }

  private toJob({ cerbereId, itvCdn, principalId, ...job }: AutosurveillanceExportEntity): ExportJob {
    return { ...job, owner: { cerbereId, itvCdn, principalId } };
  }
}

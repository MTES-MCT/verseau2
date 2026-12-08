import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { AutosurveillanceExportEntity } from './autosurveillanceExport.entity';
import type { AutosurveillanceExportGateway, ExportJob, ExportOwner } from './autosurveillanceExport.gateway';

@Injectable()
export class AutosurveillanceExportRepository implements AutosurveillanceExportGateway {
  constructor(
    @InjectRepository(AutosurveillanceExportEntity)
    private readonly repository: Repository<AutosurveillanceExportEntity>,
  ) {}

  async reserve({ owner, ...job }: ExportJob, now: Date): Promise<ExportJob> {
    await this.repository.delete({ expiresAt: LessThanOrEqual(now) });
    await this.repository
      .createQueryBuilder()
      .insert()
      .into(AutosurveillanceExportEntity)
      .values({ ...owner, ...job })
      .orIgnore()
      .execute();
    const row = await this.repository.findOneByOrFail({ ...owner, requestId: job.requestId });
    return this.toJob(row);
  }

  async markSubmitted(id: string): Promise<void> {
    await this.repository.update(id, { submitted: true });
  }

  async findSubmitted(id: string, owner: ExportOwner, now: Date): Promise<ExportJob | null> {
    const row = await this.repository.findOneBy({ id, ...owner, submitted: true, expiresAt: MoreThan(now) });
    return row && this.toJob(row);
  }

  private toJob({ cerbereId, itvCdn, principalId, ...job }: AutosurveillanceExportEntity): ExportJob {
    return { ...job, owner: { cerbereId, itvCdn, principalId } };
  }
}

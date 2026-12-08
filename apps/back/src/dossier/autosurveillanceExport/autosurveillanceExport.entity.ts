import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { ExportJob, ExportProgress } from './autosurveillanceExport.gateway';

@Entity('autosurveillance_export')
@Index('uq_autosurveillance_export_request', ['cerbereId', 'itvCdn', 'principalId', 'requestId'], { unique: true })
export class AutosurveillanceExportEntity {
  @PrimaryColumn('uuid')
  id: string;

  @Column('text', { name: 'cerbere_id' })
  cerbereId: string;

  @Column('integer', { name: 'itv_cdn' })
  itvCdn: number;

  @Column('integer', { name: 'principal_id' })
  principalId: number;

  @Column('uuid', { name: 'request_id' })
  requestId: string;

  @Column('jsonb')
  form: ExportJob['form'];

  @Index('ix_autosurveillance_export_expiry')
  @Column('timestamptz', { name: 'expires_at' })
  expiresAt: Date;

  @Column('varchar', { default: 'pending' })
  status: ExportProgress['status'];

  @Column('uuid', { name: 'queue_job_id', nullable: true })
  queueJobId: string | null;

  @Column('jsonb', { nullable: true })
  file: ExportProgress['file'];
}

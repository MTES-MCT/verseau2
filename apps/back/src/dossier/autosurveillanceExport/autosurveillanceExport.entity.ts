import { BaseEntity } from '@shared/repository/base-entity';
import { UserEntity } from '@user/user.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { ExportJob, ExportProgress } from './autosurveillanceExport.gateway';

@Entity('autosurveillance_export')
@Index('uq_autosurveillance_export_request', ['userId', 'requestId'], { unique: true })
@Index('uq_autosurveillance_export_verseau_id', ['verseauExportId'], { unique: true })
export class AutosurveillanceExportEntity extends BaseEntity {
  @Column('uuid', { name: 'verseau_export_id' })
  verseauExportId: string;

  @Column('varchar', { name: 'user_id' })
  userId: string;

  @ManyToOne(() => UserEntity, { nullable: false })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'fk_autosurveillance_export_user' })
  user?: UserEntity;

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

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAutosurveillanceExport1796688000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.autosurveillance_export (
        id uuid PRIMARY KEY,
        cerbere_id text NOT NULL,
        itv_cdn integer NOT NULL,
        principal_id integer NOT NULL,
        request_id uuid NOT NULL,
        form jsonb NOT NULL,
        expires_at timestamptz NOT NULL,
        submitted boolean NOT NULL DEFAULT false
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_autosurveillance_export_request
      ON public.autosurveillance_export (cerbere_id, itv_cdn, principal_id, request_id)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_autosurveillance_export_expiry
      ON public.autosurveillance_export (expires_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE public.autosurveillance_export');
  }
}

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAutosurveillanceExport1796688000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.autosurveillance_export (
        id varchar PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        verseau_export_id uuid NOT NULL,
        user_id varchar NOT NULL CONSTRAINT fk_autosurveillance_export_user REFERENCES public."user" (id),
        request_id uuid NOT NULL,
        form jsonb NOT NULL,
        expires_at timestamptz NOT NULL,
        submitted boolean NOT NULL DEFAULT false
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_autosurveillance_export_request
      ON public.autosurveillance_export (user_id, request_id)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_autosurveillance_export_verseau_id
      ON public.autosurveillance_export (verseau_export_id)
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

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProcessAutosurveillanceExportsInWorker1796774400000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE public.autosurveillance_export
        ADD COLUMN IF NOT EXISTS status varchar NOT NULL DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS queue_job_id uuid,
        ADD COLUMN IF NOT EXISTS file jsonb
    `);
    // Legacy requests have neither a durable job nor a stored file. Let users start a new export.
    await queryRunner.query(`
      UPDATE public.autosurveillance_export
        SET status = 'failed'
        WHERE status = 'pending' AND queue_job_id IS NULL
    `);
    await queryRunner.query('ALTER TABLE public.autosurveillance_export DROP COLUMN IF EXISTS submitted');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE public.autosurveillance_export
        ADD COLUMN submitted boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query("UPDATE public.autosurveillance_export SET submitted = true WHERE status = 'ready'");
    await queryRunner.query(`
      ALTER TABLE public.autosurveillance_export
        DROP COLUMN status,
        DROP COLUMN queue_job_id,
        DROP COLUMN file
    `);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAntivirusAnalysis1794268800000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "antivirus_analysis" (
        "id" varchar CONSTRAINT "PK_antivirus_analysis" PRIMARY KEY,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "depot_id" varchar NOT NULL,
        "file_path" varchar,
        "status" varchar NOT NULL DEFAULT 'pending',
        "scanned_at" timestamptz,
        "sha256" varchar(64),
        "engine_version" varchar(256),
        "signature_version" varchar(256),
        "signature_updated_at" timestamptz,
        "detection" varchar(256),
        "error_code" varchar(256),
        "retryable" boolean,
        CONSTRAINT "UQ_antivirus_analysis_depot_id" UNIQUE ("depot_id"),
        CONSTRAINT "FK_antivirus_analysis_depot" FOREIGN KEY ("depot_id") REFERENCES "depot" ("id") ON DELETE CASCADE
      )
    `);

    // TRUNCATE leaves the development table's old status and mandatory scanner metadata checks in place.
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis"
        DROP CONSTRAINT IF EXISTS "CHK_antivirus_analysis_status",
        DROP CONSTRAINT IF EXISTS "CHK_antivirus_analysis_verdict_metadata",
        DROP CONSTRAINT IF EXISTS "CHK_antivirus_analysis_sha256",
        ADD CONSTRAINT "CHK_antivirus_analysis_status"
          CHECK ("status" IN ('pending', 'clean', 'rejected', 'error', 'ignored', 'infected', 'legacy_unverified')),
        ADD CONSTRAINT "CHK_antivirus_analysis_verdict_metadata"
          CHECK ("status" NOT IN ('clean', 'rejected', 'infected', 'ignored') OR "file_path" IS NOT NULL)
    `);

    for (const reason of [
      'ANTIVIRUS_REJECTED',
      'ANTIVIRUS_INFECTED',
      'ANTIVIRUS_RETRY_EXHAUSTED',
      'ANTIVIRUS_TECHNICAL_FAILURE',
      'XML_INVALID',
      'FILE_PROCESSING_TECHNICAL_FAILURE',
    ]) {
      await queryRunner.query(`ALTER TYPE "depot_error_enum" ADD VALUE IF NOT EXISTS '${reason}'`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('antivirus_analysis');
    // Existing depots can still refer to the added error labels.
  }
}

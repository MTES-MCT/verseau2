import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddLegacyUnverifiedAntivirusStatus1794009600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis"
        DROP CONSTRAINT "CHK_antivirus_analysis_status",
        ADD CONSTRAINT "CHK_antivirus_analysis_status"
          CHECK (status IN ('pending', 'clean', 'infected', 'error', 'ignored', 'legacy_unverified'))
    `);
    // Take a one-time snapshot of deposits that reached the old processing workflow.
    // Antivirus rejection can set CONTROLE_FAILED without starting the business controls.
    await queryRunner.query(`
      INSERT INTO "antivirus_analysis" ("id", "depot_id", "file_path", "status")
      SELECT 'av_legacy_' || depot."id", depot."id", depot."path", 'legacy_unverified'
      FROM "depot" AS depot
      WHERE NULLIF(depot."path", '') IS NOT NULL
        AND depot."step" IS DISTINCT FROM 'PENDING'
        AND depot."step" IS DISTINCT FROM 'UPLOADING_TO_S3'
        AND (
          depot."controle_status" IS NOT NULL
          OR depot."controle_sandre_status" IS NOT NULL
          OR 'CONTROLE_IN_PROGRESS' = ANY(depot."step_history")
          OR depot."step" IN (
            'CONTROLE_IN_PROGRESS', 'CONTROLE_COMPLETED',
            'CONTROLE_SANDRE_IN_PROGRESS', 'CONTROLE_SANDRE_COMPLETED', 'CONTROLE_SANDRE_FAILED',
            'PARSER_SANDRE_IN_PROGRESS', 'PARSER_SANDRE_FAILED',
            'READY_FOR_SFTP', 'SFTP_IN_PROGRESS', 'SFTP_FAILED', 'SFTP_COMPLETED',
            'MASA_CALLED_ENPOINT', 'SEND_TO_AGENCE_DE_L_EAU', 'SEND_EMAIL_TO_DEPOSANT'
          )
          OR depot."status" IN ('INTEGRE', 'INTEGRE_PARTIELLEMENT')
        )
        AND COALESCE(depot."error"::text, '') NOT LIKE 'ANTIVIRUS%'
      ON CONFLICT ("depot_id") DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis" DROP CONSTRAINT "CHK_antivirus_analysis_status"
    `);
    await queryRunner.query(`
      DELETE FROM "antivirus_analysis" WHERE status = 'legacy_unverified'
    `);
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis" ADD CONSTRAINT "CHK_antivirus_analysis_status"
        CHECK (status IN ('pending', 'clean', 'infected', 'error', 'ignored'))
    `);
  }
}

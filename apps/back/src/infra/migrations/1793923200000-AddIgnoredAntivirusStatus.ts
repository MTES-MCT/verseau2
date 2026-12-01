import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddIgnoredAntivirusStatus1793923200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis"
        DROP CONSTRAINT "CHK_antivirus_analysis_status",
        ADD CONSTRAINT "CHK_antivirus_analysis_status"
          CHECK (status IN ('pending', 'clean', 'infected', 'error', 'ignored'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The first ALTER locks the table for the migration transaction.
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis" DROP CONSTRAINT "CHK_antivirus_analysis_status"
    `);
    // Bypassed analyses have no scan evidence and must stop granting access on rollback.
    await queryRunner.query(`
      UPDATE "antivirus_analysis"
      SET status = 'pending', retryable = NULL
      WHERE status = 'ignored'
    `);
    await queryRunner.query(`
      ALTER TABLE "antivirus_analysis" ADD CONSTRAINT "CHK_antivirus_analysis_status"
        CHECK (status IN ('pending', 'clean', 'infected', 'error'))
    `);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDepotErrorValues1794096000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const error of [
      'ANTIVIRUS_INFECTED',
      'ANTIVIRUS_RETRY_EXHAUSTED',
      'ANTIVIRUS_TECHNICAL_FAILURE',
      'XML_INVALID',
      'FILE_PROCESSING_TECHNICAL_FAILURE',
    ]) {
      await queryRunner.query(`ALTER TYPE "depot_error_enum" ADD VALUE IF NOT EXISTS '${error}'`);
    }
  }

  async down(): Promise<void> {
    // Keep the added labels on rollback so existing rejection reasons are preserved.
  }
}

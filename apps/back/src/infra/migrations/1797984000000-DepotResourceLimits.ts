import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DepotResourceLimits1797984000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "depot_error_enum" ADD VALUE IF NOT EXISTS 'XML_PARSE_BUDGET_EXCEEDED'`);
    await queryRunner.query(`ALTER TYPE "depot_error_enum" ADD VALUE IF NOT EXISTS 'CONTROLE_LIMIT_EXCEEDED'`);
  }

  down(): Promise<void> {
    // PostgreSQL cannot remove enum values in use by historical deposits.
    return Promise.resolve();
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExportAutosurveillance1796916103352 implements MigrationInterface {
  name = 'ExportAutosurveillance1796916103352';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "autosurveillance_export" (
                "id" character varying NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "verseau_export_id" uuid NOT NULL,
                "user_id" character varying NOT NULL,
                "request_id" uuid NOT NULL,
                "form" jsonb NOT NULL,
                "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "status" character varying NOT NULL DEFAULT 'pending',
                "queue_job_id" uuid,
                "file" jsonb,
                CONSTRAINT "PK_ff4d785fcd861272a5fad4f5035" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_autosurveillance_export_expiry" ON "autosurveillance_export" ("expires_at")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "uq_autosurveillance_export_verseau_id" ON "autosurveillance_export" ("verseau_export_id")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "uq_autosurveillance_export_request" ON "autosurveillance_export" ("user_id", "request_id")
        `);
    await queryRunner.query(`
            ALTER TABLE "autosurveillance_export"
            ADD CONSTRAINT "fk_autosurveillance_export_user" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "autosurveillance_export" DROP CONSTRAINT "fk_autosurveillance_export_user"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."uq_autosurveillance_export_request"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."uq_autosurveillance_export_verseau_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_autosurveillance_export_expiry"
        `);
    await queryRunner.query(`
            DROP TABLE "autosurveillance_export"
        `);
  }
}

import { CreateAntivirusAnalysis1794268800000 } from '@infra/migrations/1794268800000-CreateAntivirusAnalysis';
import { DataSource } from 'typeorm';
import { getPostgresConnectionUri, startPostgresContainer, stopPostgresContainer } from '../testcontainer.config';

describe('CreateAntivirusAnalysis migration', () => {
  let db: DataSource;

  beforeEach(async () => {
    await startPostgresContainer({ new: true });
    db = await new DataSource({
      type: 'postgres',
      url: getPostgresConnectionUri(),
      migrations: [CreateAntivirusAnalysis1794268800000],
    }).initialize();
    await db.query(`CREATE TYPE depot_error_enum AS ENUM ('UPLOAD_FAILED')`);
    await db.query(`CREATE TABLE depot (id varchar PRIMARY KEY, error depot_error_enum)`);
    await db.query(`INSERT INTO depot (id) VALUES ('dep_test')`);
  });

  afterEach(async () => {
    if (db?.isInitialized) {
      await db.destroy();
    }
  });

  afterAll(stopPostgresContainer);

  it('creates the table once, accepts verdicts without scanner metadata, and rolls back', async () => {
    await expect(db.runMigrations()).resolves.toHaveLength(1);
    await expect(db.runMigrations()).resolves.toEqual([]);
    await db.query(`UPDATE depot SET error = 'ANTIVIRUS_REJECTED' WHERE id = 'dep_test'`);
    await db.query(`INSERT INTO antivirus_analysis (id, depot_id) VALUES ('av_test', 'dep_test')`);
    expect(await db.query('SELECT status FROM antivirus_analysis')).toEqual([{ status: 'pending' }]);
    await db.query(`UPDATE antivirus_analysis SET status = 'clean', file_path = 'processing/test.xml'`);
    await db.query(`UPDATE antivirus_analysis SET status = 'rejected'`);
    await expect(
      db.query(`INSERT INTO antivirus_analysis (id, depot_id) VALUES ('av_duplicate', 'dep_test')`),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
    await db.query(`DELETE FROM depot WHERE id = 'dep_test'`);
    expect(await db.query('SELECT id FROM antivirus_analysis')).toEqual([]);
    await db.undoLastMigration();
    expect(await db.query(`SELECT to_regclass('antivirus_analysis') AS name`)).toEqual([{ name: null }]);
  });

  it('replaces the old constraints on an existing empty development table', async () => {
    const migration = new CreateAntivirusAnalysis1794268800000();
    const runner = db.createQueryRunner();
    try {
      await migration.up(runner);
      await runner.query(`
        ALTER TABLE antivirus_analysis
          DROP CONSTRAINT "CHK_antivirus_analysis_status",
          DROP CONSTRAINT "CHK_antivirus_analysis_verdict_metadata",
          ADD CONSTRAINT "CHK_antivirus_analysis_status" CHECK (status IN ('pending', 'clean', 'infected', 'error')),
          ADD CONSTRAINT "CHK_antivirus_analysis_verdict_metadata" CHECK (status <> 'clean' OR file_path IS NOT NULL)
      `);

      await expect(db.runMigrations()).resolves.toHaveLength(1);
      await db.query(`INSERT INTO depot (id) VALUES ('dep_dev')`);
      await db.query(`
        INSERT INTO antivirus_analysis (id, depot_id, status, file_path)
        VALUES ('av_dev', 'dep_dev', 'clean', 'processing/dev.xml')
      `);
      await db.query(`UPDATE antivirus_analysis SET status = 'rejected' WHERE id = 'av_dev'`);
    } finally {
      await runner.release();
    }
  });
});

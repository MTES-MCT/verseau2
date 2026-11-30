import { AddAntivirusAnalysis1793836800000 } from '@infra/migrations/1793836800000-AddAntivirusAnalysis';
import { AddIgnoredAntivirusStatus1793923200000 } from '@infra/migrations/1793923200000-AddIgnoredAntivirusStatus';
import { DataSource, Table } from 'typeorm';
import { getPostgresConnectionUri, startPostgresContainer, stopPostgresContainer } from '../testcontainer.config';

describe('Antivirus analysis migrations (PostgreSQL)', () => {
  const migrations = [AddAntivirusAnalysis1793836800000, AddIgnoredAntivirusStatus1793923200000];
  const statusViolation = { driverError: { code: '23514', constraint: 'CHK_antivirus_analysis_status' } };
  let dataSource: DataSource;

  async function connect(activeMigrations = migrations) {
    dataSource = new DataSource({ type: 'postgres', url: getPostgresConnectionUri(), migrations: activeMigrations });
    await dataSource.initialize();
  }

  async function insertAnalysis(status: string) {
    await dataSource
      .createQueryBuilder()
      .insert()
      .into('antivirus_analysis')
      .values({ id: 'av_depot', depot_id: 'dep_test', status, file_path: 'processing/test.xml', retryable: false })
      .execute();
  }

  beforeEach(async () => {
    await startPostgresContainer({ new: true });
  });

  afterEach(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  afterAll(stopPostgresContainer);

  async function seedExistingDepot() {
    // Only the referenced primary key is needed; the analysis table must come from migrations.
    const runner = dataSource.createQueryRunner();
    try {
      await runner.createTable(
        new Table({ name: 'depot', columns: [{ name: 'id', type: 'varchar', isPrimary: true }] }),
      );
    } finally {
      await runner.release();
    }
    await dataSource.createQueryBuilder().insert().into('depot').values({ id: 'dep_test' }).execute();
  }

  it('upgrades a previously migrated database and rolls bypass evidence back to pending', async () => {
    await connect([AddAntivirusAnalysis1793836800000]);
    await seedExistingDepot();
    await dataSource.runMigrations({ transaction: 'each' });
    await expect(insertAnalysis('ignored')).rejects.toMatchObject(statusViolation);
    await dataSource.destroy();

    await connect();
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    expect(applied.map(({ name }) => name)).toEqual([AddIgnoredAntivirusStatus1793923200000.name]);
    await insertAnalysis('ignored');

    await dataSource.undoLastMigration({ transaction: 'each' });
    const row = await dataSource
      .createQueryBuilder()
      .select(['status', 'retryable', 'file_path', 'scanned_at', 'sha256'])
      .from('antivirus_analysis', 'analysis')
      .getRawOne<Record<string, unknown>>();
    expect(row).toEqual({
      status: 'pending',
      retryable: null,
      file_path: 'processing/test.xml',
      scanned_at: null,
      sha256: null,
    });
    await expect(
      dataSource.createQueryBuilder().update('antivirus_analysis').set({ status: 'ignored' }).execute(),
    ).rejects.toMatchObject(statusViolation);
  });

  it('allows ignored on a fresh migration chain and still requires metadata for clean verdicts', async () => {
    await connect();
    await seedExistingDepot();
    await dataSource.runMigrations({ transaction: 'each' });
    await expect(insertAnalysis('clean')).rejects.toMatchObject({
      driverError: { code: '23514', constraint: 'CHK_antivirus_analysis_verdict_metadata' },
    });
    await insertAnalysis('ignored');
  });
});

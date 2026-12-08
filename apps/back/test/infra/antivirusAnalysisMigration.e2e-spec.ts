import { AddAntivirusAnalysis1793836800000 } from '@infra/migrations/1793836800000-AddAntivirusAnalysis';
import { AddIgnoredAntivirusStatus1793923200000 } from '@infra/migrations/1793923200000-AddIgnoredAntivirusStatus';
import { AddLegacyUnverifiedAntivirusStatus1794009600000 } from '@infra/migrations/1794009600000-AddLegacyUnverifiedAntivirusStatus';
import { AddDepotErrorValues1794096000000 } from '@infra/migrations/1794096000000-AddDepotErrorValues';
import { DepotError } from '@dossier/depot/depotError';
import { AntivirusStatus, ControleSandreStatus, ControleStatus, DepotStatus, DepotStep } from '@lib/dossier';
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

  async function insertAnalysis(status: string, depotId = 'dep_test') {
    await dataSource
      .createQueryBuilder()
      .insert()
      .into('antivirus_analysis')
      .values({ id: `av_${depotId}`, depot_id: depotId, status, file_path: 'processing/test.xml', retryable: false })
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

  async function createDepotTable(errors = Object.values(DepotError)) {
    const runner = dataSource.createQueryRunner();
    try {
      await runner.createTable(
        new Table({
          name: 'depot',
          columns: [
            { name: 'id', type: 'varchar', isPrimary: true },
            { name: 'path', type: 'varchar', isNullable: true },
            { name: 'step', type: 'enum', enum: Object.values(DepotStep), isNullable: true },
            { name: 'step_history', type: 'enum', enum: Object.values(DepotStep), isArray: true, isNullable: true },
            {
              name: 'status',
              type: 'enum',
              enum: Object.values(DepotStatus),
              default: "'EN_COURS_DE_TRAITEMENT'",
            },
            { name: 'error', type: 'enum', enum: errors, isNullable: true },
            { name: 'controle_status', type: 'enum', enum: Object.values(ControleStatus), isNullable: true },
            {
              name: 'controle_sandre_status',
              type: 'enum',
              enum: Object.values(ControleSandreStatus),
              isNullable: true,
            },
          ],
        }),
      );
    } finally {
      await runner.release();
    }
  }

  async function seedExistingDepot() {
    await createDepotTable();
    await dataSource.createQueryBuilder().insert().into('depot').values({ id: 'dep_test' }).execute();
  }

  it('accepts new rejection reasons after upgrading an empty pre-antivirus depot table', async () => {
    await connect([...migrations, AddLegacyUnverifiedAntivirusStatus1794009600000, AddDepotErrorValues1794096000000]);
    // Freeze the old labels so this fixture does not already contain the values being migrated.
    await createDepotTable([
      DepotError.UPLOAD_FAILED,
      DepotError.ENQUEUE_FAILED,
      DepotError.DROITS_INSUFFISANTS,
      DepotError.FLUX_QUALIFIE_INTERDIT,
      DepotError.SANDRE_UPLOAD_FAILED,
      DepotError.SANDRE_POLL_TIMEOUT,
      DepotError.SANDRE_POLL_FAILED,
      DepotError.CONTROLE_METIER_TECHNICAL_FAILURE,
    ]);
    await dataSource.runMigrations({ transaction: 'each' });

    const errors = Object.values(DepotError).sort();
    await dataSource
      .createQueryBuilder()
      .insert()
      .into('depot', ['id', 'status', 'error'])
      .values(errors.map((error) => ({ id: `dep_${error}`, status: DepotStatus.REJETE, error })))
      .execute();
    const rows = await dataSource
      .createQueryBuilder()
      .select('error')
      .from('depot', 'depot')
      .getRawMany<{ error: DepotError }>();
    expect(rows.map(({ error }) => error).sort()).toEqual(errors);
  });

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

  it('backfills legacy_unverified only for historical XML that reached processing without analysis', async () => {
    await connect();
    await seedExistingDepot();

    const path = 'processing/test.xml';
    const pending = { step: DepotStep.PENDING, path };
    const rejected = { step: DepotStep.CONTROLE_FAILED, status: DepotStatus.REJETE, path };
    const processed = { step: DepotStep.CONTROLE_COMPLETED, controle_status: ControleStatus.SUCCESS, path };
    for (const row of [
      { id: 'historical_processed', ...processed },
      { id: 'historical_rejected', ...rejected, step_history: [DepotStep.CONTROLE_IN_PROGRESS, rejected.step] },
      { id: 'historical_integrated', path, status: DepotStatus.INTEGRE },
      { id: 'historical_sftp', path, step: DepotStep.SFTP_COMPLETED },
      { id: 'historical_pending', ...pending },
      { id: 'no_xml', ...processed, path: null },
      { id: 'unproven_rejection', ...rejected },
    ]) {
      await dataSource.createQueryBuilder().insert().into('depot').values(row).execute();
    }
    await dataSource.runMigrations({ transaction: 'each' });

    for (const row of [
      {
        id: 'scan_failed_without_analysis',
        ...rejected,
        step_history: [DepotStep.UPLOADING_TO_S3, DepotStep.PENDING, rejected.step],
        error: DepotError.ANTIVIRUS_TECHNICAL_FAILURE,
      },
      { id: 'has_analysis', ...processed },
    ]) {
      await dataSource.createQueryBuilder().insert().into('depot').values(row).execute();
    }
    await insertAnalysis('pending', 'has_analysis');
    await expect(insertAnalysis(AntivirusStatus.LEGACY_UNVERIFIED, 'historical_pending')).rejects.toMatchObject(
      statusViolation,
    );
    await dataSource.destroy();

    await connect([...migrations, AddLegacyUnverifiedAntivirusStatus1794009600000]);
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    expect(applied.map(({ name }) => name)).toEqual([AddLegacyUnverifiedAntivirusStatus1794009600000.name]);
    await dataSource
      .createQueryBuilder()
      .insert()
      .into('depot')
      .values({ id: 'new_upload', ...processed })
      .execute();
    await dataSource.createQueryBuilder().update('depot').set(processed).where({ id: 'historical_pending' }).execute();

    const getAnalyses = () =>
      dataSource
        .createQueryBuilder()
        .select(['depot_id', 'status', 'file_path', 'scanned_at', 'sha256'])
        .from('antivirus_analysis', 'analysis')
        .orderBy('depot_id')
        .getRawMany<{
          depot_id: string;
          status: string;
          file_path: string;
          scanned_at: Date | null;
          sha256: string | null;
        }>();
    const legacyAnalysis = {
      status: AntivirusStatus.LEGACY_UNVERIFIED,
      file_path: path,
      scanned_at: null,
      sha256: null,
    };
    const existingAnalysis = { ...legacyAnalysis, depot_id: 'has_analysis', status: AntivirusStatus.PENDING };
    expect(await getAnalyses()).toEqual([
      existingAnalysis,
      { ...legacyAnalysis, depot_id: 'historical_integrated' },
      { ...legacyAnalysis, depot_id: 'historical_processed' },
      { ...legacyAnalysis, depot_id: 'historical_rejected' },
      { ...legacyAnalysis, depot_id: 'historical_sftp' },
    ]);

    await dataSource
      .createQueryBuilder()
      .update('antivirus_analysis')
      .set({ status: AntivirusStatus.IGNORED, retryable: false })
      .where({ depot_id: 'historical_processed' })
      .execute();
    await dataSource.undoLastMigration({ transaction: 'each' });
    expect(await getAnalyses()).toEqual([
      existingAnalysis,
      { ...legacyAnalysis, depot_id: 'historical_processed', status: AntivirusStatus.IGNORED },
    ]);
    await expect(insertAnalysis(AntivirusStatus.LEGACY_UNVERIFIED, 'historical_pending')).rejects.toMatchObject(
      statusViolation,
    );
  });
});

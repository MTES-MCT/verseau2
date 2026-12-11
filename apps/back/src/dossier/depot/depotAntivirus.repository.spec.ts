/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { DataSource, EntityManager } from 'typeorm';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { DepotEntity } from './depot.entity';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotAntivirusRepository } from './depotAntivirus.repository';
import { DepotError } from './depotError';
import { mapDepotEntityToModel, mapDepotEntityToDepotDto } from './depot.mapper';
import type { AntivirusCompletionResult, OnAntivirusAccepted } from './depotAntivirus.gateway';

describe('DepotAntivirusRepository', () => {
  const filePath = 'processing/frozen.xml';
  const depotId = 'dep_test';
  const job = { depotId, filePath, utilisateur: { id: 'u1', nom: 'N', prenom: 'P' } };
  const clean = { verdict: 'clean' } as const;
  const rejected = { verdict: 'rejected' } as const;
  const transient = { verdict: 'error', retryable: true } as const;
  const permanent = { verdict: 'error', retryable: false } as const;
  let manager: ReturnType<typeof createMock<EntityManager>>;
  let dataSource: ReturnType<typeof createMock<DataSource>>;
  let repository: DepotAntivirusRepository;
  let depot: DepotEntity;
  let analysis: AntivirusAnalysisEntity | null;
  const onAccepted = jest.fn<ReturnType<OnAntivirusAccepted>, Parameters<OnAntivirusAccepted>>();

  beforeEach(() => {
    manager = createMock<EntityManager>();
    dataSource = createMock<DataSource>();
    dataSource.transaction.mockImplementation(async (...args) => {
      const operation = args.find((arg) => typeof arg === 'function');
      if (typeof operation !== 'function') {
        throw new Error('Expected transaction callback');
      }
      return operation(manager);
    });
    depot = Object.assign(new DepotEntity(), {
      id: depotId,
      path: filePath,
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      step: DepotStep.PENDING,
    });
    analysis = null;
    manager.findOne.mockImplementation((target) => Promise.resolve(target === DepotEntity ? depot : analysis));
    manager.save.mockImplementation((value) => {
      if (value instanceof AntivirusAnalysisEntity) {
        analysis = value;
      }
      return Promise.resolve(value);
    });
    onAccepted.mockReset().mockResolvedValue(undefined);
    repository = new DepotAntivirusRepository(dataSource);
  });

  it('normalizes missing evidence as pending in the model and public DTO', () => {
    for (const value of [undefined, null]) {
      depot.antivirusAnalysis = value;
      const model = mapDepotEntityToModel(depot);
      expect(model.antivirusAnalysis).toMatchObject({ status: 'pending', sha256: null, filePath: null });
      expect(mapDepotEntityToDepotDto(model).antivirusStatus).toBe('pending');
    }
  });

  it.each([null, AntivirusStatus.LEGACY_UNVERIFIED])(
    'replaces %s with clean evidence and calls the handoff once',
    async (status) => {
      if (status) {
        analysis = Object.assign(new AntivirusAnalysisEntity(), { depotId, filePath, status });
      }
      await repository.finishScan(job, clean, 'retry', onAccepted);
      expect(manager.findOne).toHaveBeenCalledTimes(2);
      expect(manager.findOne).toHaveBeenNthCalledWith(1, DepotEntity, {
        where: { id: depotId },
        lock: { mode: 'pessimistic_write' },
      });
      expect(manager.findOne).toHaveBeenNthCalledWith(2, AntivirusAnalysisEntity, { where: { depotId } });
      expect(analysis).toMatchObject({
        depotId,
        filePath,
        status: 'clean',
        sha256: null,
        scannedAt: expect.any(Date) as unknown,
        engineVersion: null,
        signatureVersion: null,
        signatureUpdatedAt: null,
        detection: null,
        errorCode: null,
        retryable: false,
      });
      expect(onAccepted).toHaveBeenCalledWith({ executeSql: expect.any(Function) as unknown });
      const [db] = onAccepted.mock.calls[0];
      manager.query.mockResolvedValue([{ id: 'job-id' }]);
      await expect(db.executeSql('SELECT $1', ['value'])).resolves.toEqual({ rows: [{ id: 'job-id' }] });
      expect(manager.query).toHaveBeenCalledWith('SELECT $1', ['value']);

      await repository.finishScan(job, clean, 'retry', onAccepted);
      await repository.finishScan(job, transient, 'retry', onAccepted);
      await repository.finishScan(job, transient, 'last', onAccepted);
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(onAccepted).toHaveBeenCalledTimes(1);
    },
  );

  it('records bypass without fabricating scanner evidence, and never repeats the handoff', async () => {
    await repository.finishScan(job, transient, 'retry', onAccepted);
    await repository.finishScan(job, { verdict: 'ignored' }, 'last', onAccepted);
    expect(analysis).toMatchObject({
      status: 'ignored',
      filePath,
      scannedAt: null,
      sha256: null,
      engineVersion: null,
      signatureVersion: null,
      signatureUpdatedAt: null,
      detection: null,
      errorCode: null,
      retryable: false,
    });
    await repository.finishScan(job, { verdict: 'ignored' }, 'retry', onAccepted);
    await repository.finishScan(job, transient, 'retry', onAccepted);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('updates the same analysis from temporary failure to clean on retry', async () => {
    await expect(repository.finishScan(job, transient, 'retry', onAccepted)).resolves.toBe('ANTIVIRUS_RETRY');
    expect(analysis).toMatchObject({ status: 'error', errorCode: null, retryable: true });
    expect(depot.status).toBe(DepotStatus.EN_COURS_DE_TRAITEMENT);
    expect(onAccepted).not.toHaveBeenCalled();
    const previous = analysis;
    await repository.finishScan(job, clean, 'retry', onAccepted);
    expect(analysis).toBe(previous);
    expect(analysis).toMatchObject({ status: 'clean', errorCode: null, retryable: false });
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it.each([
    [rejected, 'retry', DepotError.ANTIVIRUS_REJECTED],
    [permanent, 'retry', DepotError.ANTIVIRUS_TECHNICAL_FAILURE],
    [transient, 'last', DepotError.ANTIVIRUS_RETRY_EXHAUSTED],
  ] as const)('persists %j and rejects with %s/%s in the same transaction', async (result, attempt, error) => {
    await expect(repository.finishScan(job, result, attempt, onAccepted)).resolves.toBeUndefined();
    expect(analysis).toMatchObject({ status: result.verdict });
    expect(depot).toMatchObject({
      status: DepotStatus.REJETE,
      step: DepotStep.CONTROLE_FAILED,
      stepHistory: [DepotStep.CONTROLE_FAILED],
      error,
    });
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    await repository.finishScan(job, clean, 'retry', onAccepted);
    await repository.finishScan(job, { verdict: 'ignored' }, 'last', onAccepted);
    expect(manager.save).toHaveBeenCalledTimes(2);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it.each([{ verdict: 'ignored' }, clean] as const)(
    'applies a late rejection after a %s verdict while still pending',
    async (result) => {
      await repository.finishScan(job, result, 'retry', onAccepted);
      await repository.finishScan(job, rejected, 'retry', onAccepted);
      expect(analysis).toMatchObject({ status: 'rejected', detection: null });
      expect(depot.error).toBe(DepotError.ANTIVIRUS_REJECTED);
      expect(onAccepted).toHaveBeenCalledTimes(1);
    },
  );

  it('reconciles an infection persisted before the dépôt was rejected', async () => {
    analysis = Object.assign(new AntivirusAnalysisEntity(), { depotId, filePath, status: AntivirusStatus.INFECTED });
    await repository.finishScan(job, { verdict: 'ignored' }, 'last', onAccepted);
    expect(depot.error).toBe(DepotError.ANTIVIRUS_INFECTED);
    expect(manager.save).toHaveBeenCalledTimes(1);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('refuses a stale job', async () => {
    await repository.finishScan({ ...job, filePath: 'stale.xml' }, clean, 'retry', onAccepted);
    expect(manager.save).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('invalidates clean evidence that was saved against an older processing key', async () => {
    analysis = Object.assign(new AntivirusAnalysisEntity(), {
      depotId,
      filePath: 'old.xml',
      status: AntivirusStatus.CLEAN,
    });
    await repository.finishScan(job, undefined, 'last', onAccepted);
    expect(analysis).toMatchObject({ status: 'error', errorCode: null, retryable: false });
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('does not write or call the handoff for a missing or advanced dépôt', async () => {
    manager.findOne.mockResolvedValueOnce(null);
    await repository.finishScan(job, clean, 'last', onAccepted);
    depot.step = DepotStep.CONTROLE_IN_PROGRESS;
    await repository.finishScan(job, transient, 'last', onAccepted);
    expect(manager.save).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('rejects unknown verdicts before attempting persistence', async () => {
    await expect(repository.finishScan(job, {} as AntivirusCompletionResult, 'last', onAccepted)).rejects.toThrow();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([{ verdict: 'ignored' }, clean] satisfies AntivirusCompletionResult[])(
    'fails finalization when the handoff rejects for %j',
    async (result) => {
      onAccepted.mockRejectedValueOnce(new Error('queue unavailable'));
      await expect(repository.finishScan(job, result, 'retry', onAccepted)).rejects.toThrow('queue unavailable');
    },
  );
});

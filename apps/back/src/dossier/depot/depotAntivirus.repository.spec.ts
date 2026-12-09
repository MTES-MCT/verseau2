/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { DataSource, EntityManager } from 'typeorm';
import { AntivirusStatus, DepotStatus, DepotStep, type AntivirusScanResponse } from '@lib/dossier';
import { QueueName, type Queue } from '@queue/queue';
import { cleanScan } from '../../../test/fixtures/antivirus';
import { DepotEntity } from './depot.entity';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotAntivirusRepository } from './depotAntivirus.repository';
import { DepotError } from './depotError';
import { mapDepotEntityToModel, mapDepotEntityToDepotDto } from './depot.mapper';
import type { AntivirusCompletionResult } from './depotAntivirus.gateway';

describe('DepotAntivirusRepository', () => {
  const filePath = 'processing/frozen.xml';
  const depotId = 'dep_test';
  const job = { depotId, filePath, utilisateur: { id: 'u1', nom: 'N', prenom: 'P' } };
  const clean = cleanScan(Buffer.from('<root/>'));
  const infected: AntivirusScanResponse = { ...clean, verdict: 'infected', detection: 'Win.Test.EICAR_HDB-1' };
  const transient = { verdict: 'error', errorCode: 'CLAMD_UNAVAILABLE', retryable: true } as const;
  const limited = { verdict: 'unscannable', errorCode: 'SCAN_LIMIT_EXCEEDED', retryable: false } as const;
  const exhausted = { verdict: 'error', errorCode: 'SCANNER_JOB_EXHAUSTED', retryable: false } as const;
  let manager: ReturnType<typeof createMock<EntityManager>>;
  let dataSource: ReturnType<typeof createMock<DataSource>>;
  let repository: DepotAntivirusRepository;
  let depot: DepotEntity;
  let analysis: AntivirusAnalysisEntity | null;
  let queue: ReturnType<typeof createMock<Queue>>;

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
    queue = createMock<Queue>();
    queue.send.mockResolvedValue('job-id');
    repository = new DepotAntivirusRepository(dataSource, queue);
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
    'replaces %s with clean evidence and enqueues once',
    async (status) => {
      if (status) {
        analysis = Object.assign(new AntivirusAnalysisEntity(), { depotId, filePath, status });
      }
      await repository.finishScan(job, clean, 'retry');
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
        sha256: clean.sha256,
        scannedAt: new Date(clean.scannedAt),
        engineVersion: clean.engineVersion,
        signatureVersion: clean.signatureVersion,
        signatureUpdatedAt: new Date(clean.signatureUpdatedAt),
        detection: null,
        errorCode: null,
        retryable: false,
      });
      expect(queue.send).toHaveBeenCalledWith(QueueName.process_file, job, {
        db: { executeSql: expect.any(Function) as unknown },
      });
      const db = queue.send.mock.calls[0][2]!.db!;
      manager.query.mockResolvedValue([{ id: 'job-id' }]);
      await expect(db.executeSql('SELECT $1', ['value'])).resolves.toEqual({ rows: [{ id: 'job-id' }] });
      expect(manager.query).toHaveBeenCalledWith('SELECT $1', ['value']);

      await repository.finishScan(job, clean, 'retry');
      await repository.finishScan(job, transient, 'retry');
      await repository.finishScan(job, exhausted, 'exhausted');
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(queue.send).toHaveBeenCalledTimes(1);
    },
  );

  it('records bypass without fabricating scanner evidence, and never repeats the handoff', async () => {
    await repository.finishScan(job, transient, 'retry');
    await repository.finishScan(job, { verdict: 'ignored' }, 'last');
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
    await repository.finishScan(job, { verdict: 'ignored' }, 'retry');
    await repository.finishScan(job, transient, 'retry');
    expect(queue.send).toHaveBeenCalledTimes(1);
  });

  it('updates the same analysis from temporary failure to clean on retry', async () => {
    await expect(repository.finishScan(job, transient, 'retry')).resolves.toBe(transient.errorCode);
    expect(analysis).toMatchObject({ status: 'error', errorCode: transient.errorCode, retryable: true });
    expect(depot.status).toBe(DepotStatus.EN_COURS_DE_TRAITEMENT);
    expect(queue.send).not.toHaveBeenCalled();
    const previous = analysis;
    await repository.finishScan(job, clean, 'retry');
    expect(analysis).toBe(previous);
    expect(analysis).toMatchObject({ status: 'clean', errorCode: null, retryable: false });
    expect(queue.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    [infected, 'retry', DepotError.ANTIVIRUS_INFECTED],
    [limited, 'retry', DepotError.ANTIVIRUS_TECHNICAL_FAILURE],
    [transient, 'last', DepotError.ANTIVIRUS_RETRY_EXHAUSTED],
    [exhausted, 'exhausted', DepotError.ANTIVIRUS_RETRY_EXHAUSTED],
  ] as const)('persists %j and rejects with %s/%s in the same transaction', async (result, attempt, error) => {
    await expect(repository.finishScan(job, result, attempt)).resolves.toBeUndefined();
    expect(analysis).toMatchObject({ status: result.verdict === 'infected' ? 'infected' : 'error' });
    expect(depot).toMatchObject({
      status: DepotStatus.REJETE,
      step: DepotStep.CONTROLE_FAILED,
      stepHistory: [DepotStep.CONTROLE_FAILED],
      error,
    });
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    await repository.finishScan(job, clean, 'retry');
    await repository.finishScan(job, { verdict: 'ignored' }, 'last');
    expect(manager.save).toHaveBeenCalledTimes(2);
    expect(queue.send).not.toHaveBeenCalled();
  });

  it.each([{ verdict: 'ignored' }, clean] as const)(
    'rejects a late infection after a %s verdict while still pending',
    async (result) => {
      await repository.finishScan(job, result, 'retry');
      await repository.finishScan(job, infected, 'retry');
      expect(analysis).toMatchObject({ status: 'infected', detection: infected.detection });
      expect(depot.error).toBe(DepotError.ANTIVIRUS_INFECTED);
      expect(queue.send).toHaveBeenCalledTimes(1);
    },
  );

  it('reconciles an infection persisted before the dépôt was rejected', async () => {
    analysis = Object.assign(new AntivirusAnalysisEntity(), { depotId, filePath, status: AntivirusStatus.INFECTED });
    await repository.finishScan(job, { verdict: 'ignored' }, 'last');
    expect(depot.error).toBe(DepotError.ANTIVIRUS_INFECTED);
    expect(manager.save).toHaveBeenCalledTimes(1);
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('refuses a stale job and invalidates clean evidence bound to a different object or digest', async () => {
    await repository.finishScan({ ...job, filePath: 'stale.xml' }, clean, 'retry');
    expect(manager.save).not.toHaveBeenCalled();
    await repository.finishScan(job, clean, 'retry');
    await repository.finishScan(job, { ...clean, sha256: 'b'.repeat(64) }, 'retry');
    expect(analysis).toMatchObject({ status: 'error', errorCode: 'SCANNER_DIGEST_CHANGED', retryable: false });
    expect(depot.error).toBe(DepotError.ANTIVIRUS_TECHNICAL_FAILURE);
    expect(queue.send).toHaveBeenCalledTimes(1);
  });

  it('invalidates clean evidence that was saved against an older processing key', async () => {
    analysis = Object.assign(new AntivirusAnalysisEntity(), {
      depotId,
      filePath: 'old.xml',
      status: AntivirusStatus.CLEAN,
    });
    await repository.finishScan(job, undefined, 'last');
    expect(analysis).toMatchObject({ status: 'error', errorCode: 'SCANNER_OBJECT_CHANGED', retryable: false });
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('does not write or publish for a missing or advanced dépôt', async () => {
    manager.findOne.mockResolvedValueOnce(null);
    await repository.finishScan(job, clean, 'last');
    depot.step = DepotStep.CONTROLE_IN_PROGRESS;
    await repository.finishScan(job, exhausted, 'exhausted');
    expect(manager.save).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('rejects incomplete success before attempting persistence', async () => {
    await expect(repository.finishScan(job, { verdict: 'clean' } as AntivirusScanResponse, 'last')).rejects.toThrow();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([{ verdict: 'ignored' }, clean] satisfies AntivirusCompletionResult[])(
    'fails finalization on a null or rejected enqueue for %j',
    async (result) => {
      queue.send.mockResolvedValueOnce(null);
      await expect(repository.finishScan(job, result, 'retry')).rejects.toThrow('Failed to enqueue');
      analysis = null;
      queue.send.mockRejectedValueOnce(new Error('queue unavailable'));
      await expect(repository.finishScan(job, result, 'retry')).rejects.toThrow('queue unavailable');
    },
  );
});

/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { DepotModel } from '@dossier/depot/depot.model';
import { DepotAntivirusGateway, type DepotAntivirusTransaction } from '@dossier/depot/depotAntivirus.gateway';
import { DepotError } from '@dossier/depot/depotError';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { S3 } from '@infra/s3/s3';
import { AntivirusGateway } from '@infra/antivirus/antivirus.gateway';
import { QueueName } from '@queue/queue';
import { AntivirusProcessorService } from './antivirusProcessor.service';
import { cleanAnalysis } from '../../../test/fixtures/antivirus';

describe('AntivirusProcessorService', () => {
  const job = { depotId: 'dep_1', filePath: 'depots/dep_1/file.xml', utilisateur: { id: 'u1', nom: 'N', prenom: 'P' } };
  const fileName = 'Bilan été.xml';
  const buffer = Buffer.from('<root/>');
  const nonFinalJob = { ...job, isFinalAttempt: false };
  const transient = { filePath: job.filePath, status: AntivirusStatus.ERROR, retryable: true };

  function setup(bypass = 'false', timeoutMs = 150_000) {
    const depot = {
      id: job.depotId,
      path: job.filePath,
      nomOriginalFichier: fileName,
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      step: DepotStep.PENDING,
    } as DepotModel;
    const depots = createMock<DepotGateway>();
    depots.findDepotById.mockResolvedValue(depot);
    const scanner = createMock<AntivirusGateway>();
    scanner.scanStream.mockResolvedValue({ verdict: 'clean' } as const);
    const evidence = createMock<DepotAntivirusGateway>();
    const tx = createMock<DepotAntivirusTransaction>({ depot });
    tx.send.mockResolvedValue('job-id');
    tx.saveAnalysis.mockResolvedValue(undefined);
    tx.rejectDepot.mockResolvedValue(undefined);
    evidence.withLockedDepot.mockImplementation((_id, operation) => operation(tx));
    const s3 = createMock<S3>();
    const source = Readable.from([buffer]);
    s3.downloadStream.mockResolvedValue({ stream: source, size: buffer.length });
    const config = new ConfigService({ ANTIVIRUS_BYPASS: bypass, ANTIVIRUS_TIMEOUT_MS: timeoutMs });
    const service = new AntivirusProcessorService(depots, s3, scanner, evidence, config);
    return { service, scanner, evidence, tx, s3, depot, source };
  }

  afterEach(() => jest.restoreAllMocks());

  it('streams the frozen object under the same deadline and only finalizes after the scanner answers', async () => {
    const { service, scanner, evidence, tx, s3, source } = setup();
    const scanJob = { ...job, correlationId: '01abc2345' };
    const result = { verdict: 'clean' } as const;
    let started!: () => void;
    const scanning = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const verdict = new Promise<typeof result>((resolve) => {
      release = () => resolve(result);
    });
    scanner.scanStream.mockImplementation(() => {
      started();
      return verdict;
    });

    const processing = service.process({ ...scanJob, isFinalAttempt: false });
    await scanning;
    const deadline = s3.downloadStream.mock.calls[0][1];
    expect(deadline).toBeInstanceOf(AbortSignal);
    expect(scanner.scanStream).toHaveBeenCalledWith(source, buffer.length, deadline, {
      fileName,
      correlationId: scanJob.correlationId,
    });
    expect(s3.download).not.toHaveBeenCalled();
    expect(evidence.withLockedDepot).not.toHaveBeenCalled();
    expect(tx.send).not.toHaveBeenCalled();
    release();
    await processing;
    expect(tx.saveAnalysis).toHaveBeenCalledWith({ filePath: job.filePath, status: 'clean', retryable: false });
    expect(tx.send).toHaveBeenCalledTimes(1);
    expect(tx.send).toHaveBeenCalledWith(QueueName.process_file, scanJob);
    expect(source.destroyed).toBe(true);
  });

  it.each([undefined, AntivirusStatus.ERROR])('bypasses scanning when the previous state is %s', async (status) => {
    const { service, scanner, tx, s3, depot } = setup('true');
    if (status) {
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath), status, retryable: false };
    }
    await service.process(nonFinalJob);
    expect(tx.saveAnalysis).toHaveBeenCalledWith({ filePath: job.filePath, status: 'ignored', retryable: false });
    expect(tx.send).toHaveBeenCalledWith(QueueName.process_file, job);
    expect(s3.downloadStream).not.toHaveBeenCalled();
    expect(scanner.scanStream).not.toHaveBeenCalled();
  });

  it.each([AntivirusStatus.CLEAN, AntivirusStatus.IGNORED])(
    'skips a previously handed-off %s upload',
    async (status) => {
      const { service, evidence, tx, s3, depot } = setup();
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath), status };
      await service.process(job);
      expect(s3.downloadStream).not.toHaveBeenCalled();
      expect(evidence.withLockedDepot).not.toHaveBeenCalled();
      expect(tx.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    [AntivirusStatus.INFECTED, 'true', job.filePath, DepotError.ANTIVIRUS_INFECTED],
    [AntivirusStatus.REJECTED, 'true', job.filePath, DepotError.ANTIVIRUS_REJECTED],
    [AntivirusStatus.ERROR, 'false', job.filePath, DepotError.ANTIVIRUS_TECHNICAL_FAILURE],
    [AntivirusStatus.CLEAN, 'false', 'processing/old.xml', DepotError.ANTIVIRUS_TECHNICAL_FAILURE],
  ] as const)('reconciles an old %s analysis without reading the XML', async (status, bypass, filePath, error) => {
    const { service, tx, s3, depot } = setup(bypass);
    depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, filePath), status, retryable: false };
    await service.process(job);
    expect(s3.downloadStream).not.toHaveBeenCalled();
    expect(tx.rejectDepot).toHaveBeenCalledWith(error);
    expect(tx.send).not.toHaveBeenCalled();
    if (filePath !== job.filePath) {
      expect(tx.saveAnalysis).toHaveBeenCalledWith({ ...transient, retryable: false });
    } else {
      expect(tx.saveAnalysis).not.toHaveBeenCalled();
    }
  });

  it.each([{ path: 'stale.xml' }, { status: DepotStatus.REJETE }, { step: DepotStep.CONTROLE_IN_PROGRESS }])(
    'does not reopen an ineligible dépôt (%j)',
    async (state) => {
      const { service, evidence, s3, depot } = setup();
      Object.assign(depot, state);
      await service.process(job);
      expect(s3.downloadStream).not.toHaveBeenCalled();
      expect(evidence.withLockedDepot).not.toHaveBeenCalled();
    },
  );

  it.each([{ path: 'changed.xml' }, { step: DepotStep.CONTROLE_IN_PROGRESS }])(
    'discards the scan if the locked depot changed (%j)',
    async (change) => {
      const { service, tx, depot } = setup();
      tx.depot = { ...depot, ...change };
      await service.process(job);
      expect(tx.saveAnalysis).not.toHaveBeenCalled();
      expect(tx.send).not.toHaveBeenCalled();
      expect(tx.rejectDepot).not.toHaveBeenCalled();
    },
  );

  it.each([AntivirusStatus.CLEAN, AntivirusStatus.IGNORED])(
    'avoids a second handoff but allows a late rejection after concurrent %s evidence',
    async (status) => {
      const { service, tx, scanner, depot } = setup();
      tx.depot = { ...depot, antivirusAnalysis: { ...cleanAnalysis(job.depotId, job.filePath), status } };
      await service.process(job);
      expect(tx.saveAnalysis).not.toHaveBeenCalled();
      scanner.scanStream.mockResolvedValueOnce({ verdict: 'rejected' });
      await service.process(nonFinalJob);
      expect(tx.saveAnalysis).toHaveBeenCalledWith({ filePath: job.filePath, status: 'rejected', retryable: false });
      expect(tx.rejectDepot).toHaveBeenCalledWith(DepotError.ANTIVIRUS_REJECTED);
      expect(tx.send).not.toHaveBeenCalled();
    },
  );

  it('rejects permanent errors even when retries remain', async () => {
    const { service, scanner, tx } = setup();
    scanner.scanStream.mockResolvedValueOnce({ verdict: 'error', retryable: false });
    await service.process(nonFinalJob);
    expect(tx.saveAnalysis).toHaveBeenCalledWith({ ...transient, retryable: false });
    expect(tx.rejectDepot).toHaveBeenCalledWith(DepotError.ANTIVIRUS_TECHNICAL_FAILURE);
    expect(tx.send).not.toHaveBeenCalled();
  });

  it('rejects malformed scanner responses before persistence', async () => {
    const { service, scanner, evidence } = setup();
    scanner.scanStream.mockResolvedValueOnce({} as never);
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(evidence.withLockedDepot).not.toHaveBeenCalled();
  });

  it('fails the queue attempt only when finalization commits a retry', async () => {
    const { service, scanner, tx, depot } = setup();
    const failure = { verdict: 'error', retryable: true } as const;
    scanner.scanStream.mockResolvedValue(failure);
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
    tx.depot = { ...depot, antivirusAnalysis: cleanAnalysis(job.depotId, job.filePath) };
    await expect(service.process(nonFinalJob)).resolves.toBeUndefined(); // a concurrent accepted handoff
    expect(tx.saveAnalysis).toHaveBeenCalledTimes(1);
    expect(tx.rejectDepot).not.toHaveBeenCalled();
    expect(tx.send).not.toHaveBeenCalled();
  });

  it.each([true, undefined])('finalizes without retry when isFinalAttempt is %s', async (isFinalAttempt) => {
    const { service, scanner, tx } = setup();
    const failure = { verdict: 'error', retryable: true } as const;
    scanner.scanStream.mockResolvedValue(failure);
    await service.process({ ...job, isFinalAttempt });
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
    expect(tx.rejectDepot).toHaveBeenCalledWith(DepotError.ANTIVIRUS_RETRY_EXHAUSTED);
  });

  it.each([false, true])(
    'sanitizes DB failures, including final-attempt cleanup (final: %s)',
    async (isFinalAttempt) => {
      const { service, evidence } = setup();
      evidence.withLockedDepot.mockRejectedValue(new Error('private.xml PRIVATE_TOKEN'));
      await expect(service.process({ ...job, isFinalAttempt })).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
      expect(evidence.withLockedDepot).toHaveBeenCalledTimes(isFinalAttempt ? 2 : 1);
    },
  );

  it('records exhaustion after a final S3 failure and still fails the queue job', async () => {
    const { service, s3, tx } = setup();
    s3.downloadStream.mockRejectedValueOnce(new Error('private storage exception'));
    await expect(service.process(job)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
    expect(tx.rejectDepot).toHaveBeenCalledWith(DepotError.ANTIVIRUS_RETRY_EXHAUSTED);
    expect(tx.send).not.toHaveBeenCalled();
  });

  it('retries when the transactional handoff throws', async () => {
    const { service, tx } = setup();
    tx.send.mockRejectedValueOnce(new Error('queue unavailable'));
    await expect(service.process(nonFinalJob)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
    expect(tx.rejectDepot).not.toHaveBeenCalled();
  });

  it('does not accept a clean verdict received after the deadline', async () => {
    const { service, scanner, tx, source } = setup();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    scanner.scanStream.mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ verdict: 'clean' } as const);
    });
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
    expect(source.destroyed).toBe(true);
  });

  it('starts the scan deadline before the initial S3 response', async () => {
    const { service, scanner, tx, s3 } = setup('false', 20);
    s3.downloadStream.mockImplementation(
      (_key, deadline) =>
        new Promise((_resolve, reject) => {
          deadline!.addEventListener('abort', () => reject(new Error('S3 interrupted')), { once: true });
        }),
    );
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
    expect(scanner.scanStream).not.toHaveBeenCalled();
  });

  it('releases an S3 body that arrives after cancellation', async () => {
    const { service, scanner, tx, s3, source } = setup();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    s3.downloadStream.mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ stream: source, size: buffer.length });
    });
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(source.destroyed).toBe(true);
    expect(scanner.scanStream).not.toHaveBeenCalled();
    expect(tx.saveAnalysis).toHaveBeenCalledWith(transient);
  });
});

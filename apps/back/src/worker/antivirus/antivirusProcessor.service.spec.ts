/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { DepotModel } from '@dossier/depot/depot.model';
import { DepotAntivirusGateway, type OnAntivirusAccepted } from '@dossier/depot/depotAntivirus.gateway';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { S3 } from '@infra/s3/s3';
import { AntivirusGateway } from '@infra/antivirus/antivirus.gateway';
import { QueueName, type Queue } from '@queue/queue';
import { AntivirusProcessorService } from './antivirusProcessor.service';
import { cleanAnalysis } from '../../../test/fixtures/antivirus';

describe('AntivirusProcessorService', () => {
  const job = { depotId: 'dep_1', filePath: 'depots/dep_1/file.xml', utilisateur: { id: 'u1', nom: 'N', prenom: 'P' } };
  const fileName = 'Bilan été.xml';
  const buffer = Buffer.from('<root/>');
  const nonFinalJob = { ...job, isFinalAttempt: false };
  const acceptedCallback = expect.any(Function) as unknown;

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
    evidence.finishScan.mockResolvedValue(undefined);
    const queue = createMock<Queue>();
    queue.send.mockResolvedValue('job-id');
    const db = createMock<Parameters<OnAntivirusAccepted>[0]>();
    const acceptScan = () => {
      evidence.finishScan.mockImplementationOnce(async (_file, _result, _attempt, onAccepted) => {
        await onAccepted(db);
        return undefined;
      });
    };
    const s3 = createMock<S3>();
    const source = Readable.from([buffer]);
    s3.downloadStream.mockResolvedValue({ stream: source, size: buffer.length });
    const config = new ConfigService({ ANTIVIRUS_BYPASS: bypass, ANTIVIRUS_TIMEOUT_MS: timeoutMs });
    const service = new AntivirusProcessorService(depots, s3, scanner, evidence, queue, config);
    return { service, scanner, evidence, queue, db, acceptScan, s3, depot, source };
  }

  afterEach(() => jest.restoreAllMocks());

  it('streams the frozen object under the same deadline and only finalizes after the scanner answers', async () => {
    const { service, scanner, evidence, queue, db, acceptScan, s3, source } = setup();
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
    acceptScan();

    const processing = service.process({ ...scanJob, isFinalAttempt: false });
    await scanning;
    const deadline = s3.downloadStream.mock.calls[0][1];
    expect(deadline).toBeInstanceOf(AbortSignal);
    expect(scanner.scanStream).toHaveBeenCalledWith(source, buffer.length, deadline, {
      fileName,
      correlationId: scanJob.correlationId,
    });
    expect(s3.download).not.toHaveBeenCalled();
    expect(evidence.finishScan).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
    release();
    await processing;
    expect(evidence.finishScan).toHaveBeenCalledWith(scanJob, result, 'retry', acceptedCallback);
    expect(queue.send).toHaveBeenCalledTimes(1);
    expect(queue.send).toHaveBeenCalledWith(QueueName.process_file, scanJob, { db });
    expect(source.destroyed).toBe(true);
  });

  it.each([undefined, AntivirusStatus.ERROR])('bypasses scanning when the previous state is %s', async (status) => {
    const { service, scanner, evidence, queue, db, acceptScan, s3, depot } = setup('true');
    if (status) {
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath, buffer), status, retryable: false };
    }
    acceptScan();
    await service.process(nonFinalJob);
    expect(evidence.finishScan).toHaveBeenCalledWith(job, { verdict: 'ignored' }, 'retry', acceptedCallback);
    expect(queue.send).toHaveBeenCalledWith(QueueName.process_file, job, { db });
    expect(s3.downloadStream).not.toHaveBeenCalled();
    expect(scanner.scanStream).not.toHaveBeenCalled();
  });

  it.each([AntivirusStatus.CLEAN, AntivirusStatus.IGNORED])(
    'skips a previously handed-off %s upload',
    async (status) => {
      const { service, evidence, queue, s3, depot } = setup();
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath, buffer), status };
      await service.process(job);
      expect(s3.downloadStream).not.toHaveBeenCalled();
      expect(evidence.finishScan).not.toHaveBeenCalled();
      expect(queue.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    [AntivirusStatus.INFECTED, 'true', job.filePath],
    [AntivirusStatus.ERROR, 'false', job.filePath],
    [AntivirusStatus.CLEAN, 'false', 'processing/old.xml'],
  ])('reconciles an old %s analysis without reading the XML', async (status, bypass, filePath) => {
    const { service, evidence, s3, depot } = setup(bypass);
    depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, filePath, buffer), status, retryable: false };
    await service.process(job);
    expect(s3.downloadStream).not.toHaveBeenCalled();
    expect(evidence.finishScan).toHaveBeenCalledWith(job, undefined, 'last', acceptedCallback);
  });

  it.each([{ path: 'stale.xml' }, { status: DepotStatus.REJETE }, { step: DepotStep.CONTROLE_IN_PROGRESS }])(
    'does not reopen an ineligible dépôt (%j)',
    async (state) => {
      const { service, evidence, s3, depot } = setup();
      Object.assign(depot, state);
      await service.process(job);
      expect(s3.downloadStream).not.toHaveBeenCalled();
      expect(evidence.finishScan).not.toHaveBeenCalled();
    },
  );

  it('fails the queue attempt only when finalization commits a retry', async () => {
    const { service, scanner, evidence, queue } = setup();
    const failure = { verdict: 'error', retryable: true } as const;
    scanner.scanStream.mockResolvedValue(failure);
    evidence.finishScan.mockResolvedValueOnce('ANTIVIRUS_RETRY');
    await expect(service.process(nonFinalJob)).rejects.toThrow('ANTIVIRUS_RETRY');
    expect(evidence.finishScan).toHaveBeenCalledWith(job, failure, 'retry', acceptedCallback);
    await expect(service.process(nonFinalJob)).resolves.toBeUndefined(); // a concurrent accepted handoff
    expect(queue.send).not.toHaveBeenCalled();
  });

  it.each([true, undefined])('finalizes without retry when isFinalAttempt is %s', async (isFinalAttempt) => {
    const { service, scanner, evidence } = setup();
    const failure = { verdict: 'error', retryable: true } as const;
    scanner.scanStream.mockResolvedValue(failure);
    await service.process({ ...job, isFinalAttempt });
    expect(evidence.finishScan).toHaveBeenCalledWith(job, failure, 'last', acceptedCallback);
  });

  it.each([false, true])(
    'sanitizes DB failures, including final-attempt cleanup (final: %s)',
    async (isFinalAttempt) => {
      const { service, evidence } = setup();
      evidence.finishScan.mockRejectedValue(new Error('private.xml PRIVATE_TOKEN'));
      await expect(service.process({ ...job, isFinalAttempt })).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
      expect(evidence.finishScan).toHaveBeenCalledTimes(isFinalAttempt ? 2 : 1);
    },
  );

  it('records exhaustion after a final S3 failure and still fails the queue job', async () => {
    const { service, s3, evidence, queue } = setup();
    s3.downloadStream.mockRejectedValueOnce(new Error('private storage exception'));
    await expect(service.process(job)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
    expect(evidence.finishScan).toHaveBeenCalledWith(
      job,
      { verdict: 'error', retryable: true } as const,
      'last',
      acceptedCallback,
    );
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('retries when the transactional handoff returns no job ID or throws', async () => {
    const { service, queue, acceptScan } = setup();
    queue.send.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('queue unavailable'));

    acceptScan();
    await expect(service.process(nonFinalJob)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
    acceptScan();
    await expect(service.process(nonFinalJob)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
  });

  it('does not accept a clean verdict received after the deadline', async () => {
    const { service, scanner, evidence, source } = setup();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    scanner.scanStream.mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ verdict: 'clean' } as const);
    });
    await service.process(nonFinalJob);
    expect(evidence.finishScan).toHaveBeenCalledWith(
      job,
      { verdict: 'error', retryable: true } as const,
      'retry',
      acceptedCallback,
    );
    expect(source.destroyed).toBe(true);
  });

  it('starts the scan deadline before the initial S3 response', async () => {
    const { service, scanner, evidence, s3 } = setup('false', 20);
    s3.downloadStream.mockImplementation(
      (_key, deadline) =>
        new Promise((_resolve, reject) => {
          deadline!.addEventListener('abort', () => reject(new Error('S3 interrupted')), { once: true });
        }),
    );
    await service.process(nonFinalJob);
    expect(evidence.finishScan).toHaveBeenCalledWith(
      job,
      { verdict: 'error', retryable: true } as const,
      'retry',
      acceptedCallback,
    );
    expect(scanner.scanStream).not.toHaveBeenCalled();
  });

  it('releases an S3 body that arrives after cancellation', async () => {
    const { service, scanner, evidence, s3, source } = setup();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    s3.downloadStream.mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ stream: source, size: buffer.length });
    });
    await service.process(nonFinalJob);
    expect(source.destroyed).toBe(true);
    expect(scanner.scanStream).not.toHaveBeenCalled();
    expect(evidence.finishScan).toHaveBeenCalledWith(
      job,
      { verdict: 'error', retryable: true } as const,
      'retry',
      acceptedCallback,
    );
  });
});

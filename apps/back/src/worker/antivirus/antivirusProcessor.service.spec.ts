/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { DepotModel } from '@dossier/depot/depot.model';
import { DepotAntivirusGateway } from '@dossier/depot/depotAntivirus.gateway';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { S3 } from '@infra/s3/s3';
import { AntivirusGateway, scanFailure } from '@infra/antivirus/antivirus.gateway';
import { AntivirusProcessorService } from './antivirusProcessor.service';
import { cleanAnalysis, cleanScan } from '../../../test/fixtures/antivirus';

describe('AntivirusProcessorService', () => {
  const job = { depotId: 'dep_1', filePath: 'depots/dep_1/file.xml', utilisateur: { id: 'u1', nom: 'N', prenom: 'P' } };
  const fileName = 'Bilan été.xml';
  const buffer = Buffer.from('<root/>');
  const retry = { retryCount: 0, retryLimit: 3 };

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
    scanner.scanStream.mockResolvedValue(cleanScan(buffer));
    const evidence = createMock<DepotAntivirusGateway>();
    evidence.finishScan.mockResolvedValue(undefined);
    const s3 = createMock<S3>();
    const source = Readable.from([buffer]);
    s3.downloadStream.mockResolvedValue({ stream: source, size: buffer.length });
    const config = new ConfigService({ ANTIVIRUS_BYPASS: bypass, ANTIVIRUS_TIMEOUT_MS: timeoutMs });
    const service = new AntivirusProcessorService(depots, s3, scanner, evidence, config);
    return { service, scanner, evidence, s3, depot, source };
  }

  afterEach(() => jest.restoreAllMocks());

  it('streams the frozen object under the same deadline and only finalizes after the scanner answers', async () => {
    const { service, scanner, evidence, s3, source } = setup();
    const scanJob = { ...job, correlationId: '01abc2345' };
    const result = cleanScan(buffer);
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

    const processing = service.process(scanJob, retry);
    await scanning;
    const deadline = s3.downloadStream.mock.calls[0][1];
    expect(deadline).toBeInstanceOf(AbortSignal);
    expect(scanner.scanStream).toHaveBeenCalledWith(source, buffer.length, deadline, {
      fileName,
      correlationId: scanJob.correlationId,
    });
    expect(s3.download).not.toHaveBeenCalled();
    expect(evidence.finishScan).not.toHaveBeenCalled();
    release();
    await processing;
    expect(evidence.finishScan).toHaveBeenCalledWith(scanJob, result, 'retry');
    expect(source.destroyed).toBe(true);
  });

  it.each([undefined, AntivirusStatus.ERROR])('bypasses scanning when the previous state is %s', async (status) => {
    const { service, scanner, evidence, s3, depot } = setup('true');
    if (status) {
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath, buffer), status, retryable: false };
    }
    await service.process(job, retry);
    expect(evidence.finishScan).toHaveBeenCalledWith(job, { verdict: 'ignored' }, 'retry');
    expect(s3.downloadStream).not.toHaveBeenCalled();
    expect(scanner.scanStream).not.toHaveBeenCalled();
  });

  it.each([AntivirusStatus.CLEAN, AntivirusStatus.IGNORED])(
    'skips a previously handed-off %s upload',
    async (status) => {
      const { service, evidence, s3, depot } = setup();
      depot.antivirusAnalysis = { ...cleanAnalysis(job.depotId, job.filePath, buffer), status };
      await service.process(job);
      expect(s3.downloadStream).not.toHaveBeenCalled();
      expect(evidence.finishScan).not.toHaveBeenCalled();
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
    expect(evidence.finishScan).toHaveBeenCalledWith(job, undefined, 'last');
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
    const { service, scanner, evidence } = setup();
    const failure = scanFailure('BUSY', true);
    scanner.scanStream.mockResolvedValue(failure);
    evidence.finishScan.mockResolvedValueOnce('BUSY');
    await expect(service.process(job, { retryCount: 3, retryLimit: 4 })).rejects.toThrow('BUSY');
    expect(evidence.finishScan).toHaveBeenCalledWith(job, failure, 'retry');
    await expect(service.process(job, retry)).resolves.toBeUndefined(); // a concurrent accepted handoff
  });

  it.each([{ retryCount: 3, retryLimit: 3 }, {}, { retryCount: Number.NaN, retryLimit: 3 }])(
    'finalizes without retry on the last attempt (%j)',
    async (attempt) => {
      const { service, scanner, evidence } = setup();
      const failure = scanFailure('BUSY', true);
      scanner.scanStream.mockResolvedValue(failure);
      await service.process(job, attempt);
      expect(evidence.finishScan).toHaveBeenCalledWith(job, failure, 'last');
    },
  );

  it('does not include storage or DB exception text in queue failures', async () => {
    const { service, evidence } = setup();
    evidence.finishScan.mockRejectedValue(new Error('private.xml PRIVATE_TOKEN'));
    await expect(service.process(job, retry)).rejects.toThrow(/^ANTIVIRUS_RETRY$/);
    await expect(service.exhausted(job)).rejects.toThrow(/^ANTIVIRUS_FINALIZATION_FAILED$/);
  });

  it('finalizes a dead letter without contacting storage or the scanner', async () => {
    const { service, scanner, evidence, s3 } = setup();
    await service.exhausted(job);
    expect(evidence.finishScan).toHaveBeenCalledWith(job, scanFailure('SCANNER_JOB_EXHAUSTED'), 'exhausted');
    expect(scanner.scanStream).not.toHaveBeenCalled();
    expect(s3.downloadStream).not.toHaveBeenCalled();
  });

  it('does not accept a clean verdict received after the deadline', async () => {
    const { service, scanner, evidence, source } = setup();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    scanner.scanStream.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(cleanScan(buffer));
    });
    await service.process(job, retry);
    expect(evidence.finishScan).toHaveBeenCalledWith(job, scanFailure('SCANNER_TIMEOUT', true), 'retry');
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
    await service.process(job, retry);
    expect(evidence.finishScan).toHaveBeenCalledWith(job, scanFailure('SCANNER_TIMEOUT', true), 'retry');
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
    await service.process(job, retry);
    expect(source.destroyed).toBe(true);
    expect(scanner.scanStream).not.toHaveBeenCalled();
    expect(evidence.finishScan).toHaveBeenCalledWith(job, scanFailure('SCANNER_TIMEOUT', true), 'retry');
  });
});

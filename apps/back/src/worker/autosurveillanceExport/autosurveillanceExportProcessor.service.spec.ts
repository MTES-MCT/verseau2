import { createMock } from '@golevelup/ts-jest';
import {
  EXPORT_TTL_MS,
  type AutosurveillanceExportGateway,
  type ExportJob,
  type ExportProgress,
} from '@dossier/autosurveillanceExport/autosurveillanceExport.gateway';
import type { VerseauExportProvider } from '@dossier/autosurveillanceExport/verseauExport.provider';
import { QueueName, type Queue } from '@queue/queue';
import type { S3 } from '@s3/s3';
import { LoggerServiceMock } from '@shared/logger/logger.mock';
import { AutosurveillanceExportProcessorService } from './autosurveillanceExportProcessor.service';

describe(AutosurveillanceExportProcessorService.name, () => {
  const createdAt = new Date('2026-12-10T15:00:00Z');
  const deadline = Date.parse('2026-12-10T16:00:00Z');
  const request: ExportJob = {
    id: 'export-id',
    verseauExportId: '4ac04089-9b9a-4af5-98a6-90064c038f1a',
    requestId: 'request-id',
    userId: 'user-id',
    createdAt,
    expiresAt: new Date(createdAt.getTime() + EXPORT_TTL_MS),
    form: {
      agCdn: 42,
      libelle: 'Export de test',
      typeFlux: 'brut',
      dateDebutPeriode: '2025-01-01',
      dateFinPeriode: '2025-12-31',
      ouvrages: [{ typeOuvrage: 'steu', codeSandre: 'STEU1' }],
      autosurveillance: true,
      rsde: false,
    },
    status: 'pending',
    queueJobId: 'job-id',
    file: null,
  };
  const failed: ExportProgress = { status: 'failed', queueJobId: null, file: null };

  function setup(now = createdAt.getTime()) {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const exports = createMock<AutosurveillanceExportGateway>();
    const verseau = createMock<VerseauExportProvider>();
    const submit = jest.spyOn(verseau, 'submit').mockResolvedValue('accepted');
    const getStatus = jest.spyOn(verseau, 'getStatus').mockResolvedValue('pending');
    const send = jest.fn<ReturnType<Queue['send']>, Parameters<Queue['send']>>().mockResolvedValue('next-job');
    const save = jest.fn<void, [ExportProgress]>();
    exports.advance.mockImplementation(async (_exportId, _jobId, operation) => {
      save(await operation(request, send));
    });
    const processor = new AutosurveillanceExportProcessorService(
      exports,
      verseau,
      createMock<S3>(),
      new LoggerServiceMock(),
    );

    return { clock, submit, getStatus, send, save, processor };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('schedules the first poll 15 seconds after submission', async () => {
    const { processor, submit, send } = setup();

    await processor.process(QueueName.start_export_xml, {
      id: 'job-id',
      name: QueueName.start_export_xml,
      data: { exportId: request.id },
    });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      QueueName.poll_export_xml,
      { exportId: request.id, pollCount: 0 },
      expect.objectContaining({ startAfter: new Date('2026-12-10T15:00:15Z') }),
    );
  });

  it('marks a rejected submission as failed without scheduling a poll', async () => {
    const { processor, submit, send, save } = setup();
    submit.mockResolvedValue('rejected');

    await processor.process(QueueName.start_export_xml, {
      id: 'job-id',
      name: QueueName.start_export_xml,
      data: { exportId: request.id },
    });

    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(failed);
  });

  it('only marks a technical submission failure as failed on the final attempt', async () => {
    const { processor, submit, send, save } = setup();
    const error = new Error('Verseau unavailable');
    submit.mockRejectedValue(error);

    const job = { id: 'job-id', name: QueueName.start_export_xml, data: { exportId: request.id } };
    await expect(processor.process(QueueName.start_export_xml, job, false)).rejects.toBe(error);
    expect(save).not.toHaveBeenCalled();

    await expect(processor.process(QueueName.start_export_xml, job, true)).rejects.toBe(error);
    expect(save).toHaveBeenCalledWith(failed);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { pollCount: undefined, retryCount: 0, expectedCount: 1 },
    { pollCount: 5, retryCount: 2, expectedCount: 8 },
  ])('carries the poll count and retries into the next poll', async ({ pollCount, retryCount, expectedCount }) => {
    const { processor, getStatus, send } = setup(Date.parse('2026-12-10T15:30:00Z'));

    await processor.process(QueueName.poll_export_xml, {
      id: 'job-id',
      name: QueueName.poll_export_xml,
      data: { exportId: request.id, pollCount },
      retryCount,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      QueueName.poll_export_xml,
      { exportId: request.id, pollCount: expectedCount },
      expect.objectContaining({ startAfter: new Date('2026-12-10T15:30:15Z') }),
    );
  });

  it.each([
    { retryCount: 0, expectedCalls: 1 },
    { retryCount: 1, expectedCalls: 0 },
  ])('never polls more than 240 times, including retries', async ({ retryCount, expectedCalls }) => {
    const { processor, getStatus, send, save } = setup();

    await processor.process(QueueName.poll_export_xml, {
      id: 'job-id',
      name: QueueName.poll_export_xml,
      data: { exportId: request.id, pollCount: 239 },
      retryCount,
    });

    expect(getStatus).toHaveBeenCalledTimes(expectedCalls);
    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(failed);
  });

  it('wakes up at the one-hour deadline without polling again', async () => {
    const { processor, clock, getStatus, send, save } = setup(deadline - 5_000);
    const pollJob = {
      id: 'job-id',
      name: QueueName.poll_export_xml,
      data: { exportId: request.id, pollCount: 100 },
    };

    await processor.process(QueueName.poll_export_xml, pollJob);
    expect(send).toHaveBeenCalledWith(
      QueueName.poll_export_xml,
      { exportId: request.id, pollCount: 101 },
      expect.objectContaining({ startAfter: new Date(deadline) }),
    );

    clock.mockReturnValue(deadline);
    await processor.process(QueueName.poll_export_xml, {
      ...pollJob,
      id: 'next-job',
      data: { exportId: request.id, pollCount: 101 },
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenLastCalledWith(failed);
  });

  it('does not reschedule a pending response received after the deadline', async () => {
    const { processor, clock, getStatus, send, save } = setup(deadline - 5_000);
    getStatus.mockImplementationOnce(() => {
      clock.mockReturnValue(deadline);
      return Promise.resolve('pending');
    });

    await processor.process(QueueName.poll_export_xml, {
      id: 'job-id',
      name: QueueName.poll_export_xml,
      data: { exportId: request.id },
    });

    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(failed);
  });

  it('fails a submission job delayed past the deadline without calling Verseau', async () => {
    const { processor, submit, send, save } = setup(deadline);

    await processor.process(QueueName.start_export_xml, {
      id: 'job-id',
      name: QueueName.start_export_xml,
      data: { exportId: request.id },
    });

    expect(submit).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(failed);
  });
});

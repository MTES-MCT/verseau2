import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AutosurveillanceExportGateway,
  type ExportJob,
  type ExportJobData,
  type ExportProgress,
} from '@dossier/autosurveillanceExport/autosurveillanceExport.gateway';
import { VerseauExportProvider } from '@dossier/autosurveillanceExport/verseauExport.provider';
import { QueueName, type Queue, type QueueJob } from '@queue/queue';
import { S3 } from '@s3/s3';
import { LoggerService } from '@shared/logger/logger.service';

type ExportQueue =
  | QueueName.start_export_xml
  | QueueName.poll_export_xml
  | QueueName.finalize_export_xml_failure
  | QueueName.cleanup_export_xml;

const FAILED: ExportProgress = { status: 'failed', queueJobId: null, file: null };
const POLL_INTERVAL_MS = 15_000;
const MAX_POLL_DURATION_MS = 60 * 60 * 1_000;
const MAX_POLL_COUNT = 240;

@Injectable()
export class AutosurveillanceExportProcessorService {
  constructor(
    @Inject(AutosurveillanceExportGateway) private readonly exports: AutosurveillanceExportGateway,
    @Inject(VerseauExportProvider) private readonly verseauExportProvider: VerseauExportProvider,
    @Inject(S3) private readonly s3: S3,
    private readonly logger: LoggerService,
  ) {
    this.logger.setContext(AutosurveillanceExportProcessorService.name);
  }

  async process(queue: ExportQueue, job: QueueJob<ExportJobData>): Promise<void> {
    const { exportId } = job.data;
    const objectKey = `autosurveillance-exports/${exportId}`;
    const timeout = AbortSignal.timeout(120_000);
    const signal = job.signal ? AbortSignal.any([timeout, job.signal]) : timeout;
    if (queue === QueueName.cleanup_export_xml) {
      await this.exports.expire(exportId, () => this.s3.delete(objectKey, signal));
      return;
    }

    const jobId = queue === QueueName.finalize_export_xml_failure ? job.sourceId : job.id;
    if (!jobId) {
      throw new Error('Missing source job for failed XML export');
    }
    await this.exports.advance(exportId, jobId, async (request, send) => {
      signal.throwIfAborted();
      if (Date.now() >= this.pollDeadline(request)) {
        return FAILED;
      }

      switch (queue) {
        case QueueName.finalize_export_xml_failure:
          return FAILED;
        case QueueName.start_export_xml:
          return this.start(request, send, signal);
        case QueueName.poll_export_xml: {
          // A retry can repeat the upstream status request, so it counts toward the same limit.
          const pollNumber = (job.data.pollCount ?? 0) + (job.retryCount ?? 0) + 1;
          return this.poll(request, objectKey, send, signal, pollNumber);
        }
      }
    });
  }

  private async start(job: ExportJob, send: Queue['send'], signal: AbortSignal): Promise<ExportProgress> {
    const { agCdn, ...form } = job.form;
    if (agCdn === undefined) {
      return FAILED;
    }
    try {
      await this.verseauExportProvider.submit(job.verseauExportId, agCdn, form, signal);
    } catch (error) {
      if (error instanceof UnprocessableEntityException) {
        return FAILED;
      }
      throw error;
    }
    return this.schedulePoll(job, send, signal);
  }

  private async poll(
    job: ExportJob,
    objectKey: string,
    send: Queue['send'],
    signal: AbortSignal,
    pollNumber: number,
  ): Promise<ExportProgress> {
    if (pollNumber > MAX_POLL_COUNT) {
      return FAILED;
    }

    const status = await this.verseauExportProvider.getStatus(job.verseauExportId, signal);
    signal.throwIfAborted();
    this.logger.log('État de l’export XML renvoyé par Verseau', {
      queueName: QueueName.poll_export_xml,
      exportId: job.id,
      verseauExportId: job.verseauExportId,
      status,
      pollNumber,
    });
    if (status === 'failed') {
      return FAILED;
    }
    if (status === 'pending') {
      return this.schedulePoll(job, send, signal, pollNumber);
    }

    const { stream, filename, type } = await this.verseauExportProvider.download(job.verseauExportId, signal);
    try {
      await this.s3.uploadStream(objectKey, stream, type, signal);
    } finally {
      stream.destroy();
    }
    signal.throwIfAborted();
    return { status: 'ready', queueJobId: null, file: { objectKey, filename, type } };
  }

  private async schedulePoll(
    job: ExportJob,
    send: Queue['send'],
    signal: AbortSignal,
    pollCount = 0,
  ): Promise<ExportProgress> {
    signal.throwIfAborted();
    const now = Date.now();
    const deadline = this.pollDeadline(job);
    if (pollCount >= MAX_POLL_COUNT || now >= deadline) {
      return FAILED;
    }

    const queueJobId = randomUUID();
    await send<ExportJobData>(
      QueueName.poll_export_xml,
      { exportId: job.id, pollCount },
      { id: queueJobId, startAfter: new Date(Math.min(now + POLL_INTERVAL_MS, deadline)) },
    );
    signal.throwIfAborted();
    return { status: 'pending', queueJobId, file: null };
  }

  private pollDeadline(job: ExportJob): number {
    return Math.min(job.createdAt.getTime() + MAX_POLL_DURATION_MS, job.expiresAt.getTime());
  }
}

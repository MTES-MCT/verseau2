import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AutosurveillanceExportGateway,
  EXPORT_TTL_MS,
  type ExportJob,
  type ExportJobData,
  type ExportProgress,
} from '@dossier/autosurveillanceExport/autosurveillanceExport.gateway';
import { VerseauExportProvider } from '@dossier/autosurveillanceExport/verseauExport.provider';
import { QueueName, type Queue, type QueueJob } from '@queue/queue';
import { S3 } from '@s3/s3';

type ExportQueue =
  | QueueName.start_export_xml
  | QueueName.poll_export_xml
  | QueueName.finalize_export_xml_failure
  | QueueName.cleanup_export_xml;

const FAILED: ExportProgress = { status: 'failed', queueJobId: null, file: null };
const FAST_POLL_PERIOD_MS = 5 * 60 * 1_000;
const FAST_POLL_INTERVAL_MS = 5_000;
const SLOW_POLL_INTERVAL_MS = 60_000;

@Injectable()
export class AutosurveillanceExportProcessorService {
  constructor(
    @Inject(AutosurveillanceExportGateway) private readonly exports: AutosurveillanceExportGateway,
    @Inject(VerseauExportProvider) private readonly verseauExportProvider: VerseauExportProvider,
    @Inject(S3) private readonly s3: S3,
  ) {}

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
      switch (queue) {
        case QueueName.finalize_export_xml_failure:
          return FAILED;
        case QueueName.start_export_xml:
          return this.start(request, send, signal);
        case QueueName.poll_export_xml:
          return this.poll(request, objectKey, send, signal);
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
  ): Promise<ExportProgress> {
    const status = await this.verseauExportProvider.getStatus(job.verseauExportId, signal);
    signal.throwIfAborted();
    if (status === 'failed') {
      return FAILED;
    }
    if (status === 'pending') {
      return this.schedulePoll(job, send, signal);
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

  private async schedulePoll(job: ExportJob, send: Queue['send'], signal: AbortSignal): Promise<ExportProgress> {
    signal.throwIfAborted();
    const now = Date.now();
    const expiresAt = job.expiresAt.getTime();
    const elapsed = now - (expiresAt - EXPORT_TTL_MS);
    const delay = elapsed < FAST_POLL_PERIOD_MS ? FAST_POLL_INTERVAL_MS : SLOW_POLL_INTERVAL_MS;
    const queueJobId = randomUUID();
    await send<ExportJobData>(
      QueueName.poll_export_xml,
      { exportId: job.id },
      { id: queueJobId, startAfter: new Date(Math.min(now + delay, expiresAt)) },
    );
    signal.throwIfAborted();
    return { status: 'pending', queueJobId, file: null };
  }
}

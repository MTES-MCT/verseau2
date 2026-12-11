import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import { AntivirusStatus, isAntivirusAccepted, type AntivirusScanResponse } from '@lib/dossier';
import {
  DepotAntivirusGateway,
  isAwaitingAntivirus,
  type AntivirusCompletionResult,
} from '@dossier/depot/depotAntivirus.gateway';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { FichierDeDepot } from '@dossier/depot/file/file';
import { AntivirusGateway, scanFailure, type ScanLogMetadata } from '@infra/antivirus/antivirus.gateway';
import { isAntivirusBypassed, resolveAntivirusTimeoutMs } from '@infra/antivirus/antivirus.config';
import { S3 } from '@infra/s3/s3';
import { QueueGateway, QueueName, type Queue, type QueueJob } from '@queue/queue';
import type { AsyncTask } from '@worker/asyncTask';

@Injectable()
export class AntivirusProcessorService implements AsyncTask<FichierDeDepot> {
  constructor(
    @Inject(DepotGateway) private readonly depots: DepotGateway,
    @Inject(S3) private readonly s3: S3,
    @Inject(AntivirusGateway) private readonly antivirus: AntivirusGateway,
    @Inject(DepotAntivirusGateway) private readonly evidence: DepotAntivirusGateway,
    @Inject(QueueGateway) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async process(
    job: FichierDeDepot & { correlationId?: string },
    { retryCount = 0, retryLimit = 0 }: Pick<QueueJob, 'retryCount' | 'retryLimit'> = {},
  ) {
    let retryReason: string | undefined;
    try {
      const depot = await this.depots.findDepotById(job.depotId);
      if (!depot || !isAwaitingAntivirus(depot, job.filePath)) {
        return;
      }

      const analysis = depot.antivirusAnalysis;
      const accepted = isAntivirusAccepted(analysis?.status);
      if (accepted && analysis?.filePath === job.filePath) {
        return;
      }

      let result: AntivirusCompletionResult | undefined;
      // Reconcile legacy analyses that were saved separately from the dépôt state.
      if (!accepted && analysis?.status !== AntivirusStatus.INFECTED) {
        if (isAntivirusBypassed(this.config)) {
          result = { verdict: 'ignored' };
        } else if (analysis?.status !== AntivirusStatus.ERROR || analysis.retryable !== false) {
          result = await this.scanFile(job.filePath, {
            fileName: depot.nomOriginalFichier,
            correlationId: job.correlationId,
          });
        }
      }
      retryReason = await this.evidence.finishScan(
        job,
        result,
        retryCount < retryLimit ? 'retry' : 'last',
        async (db) => {
          const id = await this.queue.send(QueueName.process_file, job, { db });
          if (!id) {
            throw new Error('Failed to enqueue process_file');
          }
        },
      );
    } catch {
      // The queue retries operational failures; never log raw SDK/client exceptions.
      throw new Error('ANTIVIRUS_RETRY');
    }
    if (retryReason) {
      throw new Error(retryReason);
    }
  }

  private async scanFile(filePath: string, logMetadata: ScanLogMetadata): Promise<AntivirusScanResponse> {
    const deadline = AbortSignal.timeout(
      resolveAntivirusTimeoutMs(this.config.get<string | number>('ANTIVIRUS_TIMEOUT_MS')),
    );
    let source: Readable | undefined;
    try {
      const download = await this.s3.downloadStream(filePath, deadline);
      source = download.stream;
      deadline.throwIfAborted();
      const result = await this.antivirus.scanStream(source, download.size, deadline, logMetadata);
      deadline.throwIfAborted();
      return result;
    } catch (error: unknown) {
      if (deadline.aborted) {
        return scanFailure('SCANNER_TIMEOUT', true);
      }
      throw error;
    } finally {
      source?.destroy();
    }
  }
}

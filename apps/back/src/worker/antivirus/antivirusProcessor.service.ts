import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import { AntivirusStatus, isAntivirusAccepted } from '@lib/dossier';
import {
  DepotAntivirusGateway,
  isAwaitingAntivirus,
  type AntivirusAttempt,
  type AntivirusCompletionResult,
} from '@dossier/depot/depotAntivirus.gateway';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { FichierDeDepot } from '@dossier/depot/file/file';
import { AntivirusGateway, type AntivirusScanOutcome, type ScanLogMetadata } from '@infra/antivirus/antivirus.gateway';
import { isAntivirusBypassed, resolveAntivirusTimeoutMs } from '@infra/antivirus/antivirus.config';
import { S3 } from '@infra/s3/s3';
import { QueueGateway, QueueName, type Queue } from '@queue/queue';
import type { AsyncTask } from '@worker/asyncTask';

type AntivirusScanJob = FichierDeDepot & {
  correlationId?: string;
  isFinalAttempt?: boolean;
};

@Injectable()
export class AntivirusProcessorService implements AsyncTask<AntivirusScanJob> {
  constructor(
    @Inject(DepotGateway) private readonly depots: DepotGateway,
    @Inject(S3) private readonly s3: S3,
    @Inject(AntivirusGateway) private readonly antivirus: AntivirusGateway,
    @Inject(DepotAntivirusGateway) private readonly evidence: DepotAntivirusGateway,
    @Inject(QueueGateway) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async process({ isFinalAttempt = true, ...job }: AntivirusScanJob): Promise<void> {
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
      if (!accepted && analysis?.status !== AntivirusStatus.INFECTED && analysis?.status !== AntivirusStatus.REJECTED) {
        if (isAntivirusBypassed(this.config)) {
          result = { verdict: 'ignored' };
        } else if (analysis?.status !== AntivirusStatus.ERROR || analysis.retryable !== false) {
          result = await this.scanFile(job.filePath, {
            fileName: depot.nomOriginalFichier,
            correlationId: job.correlationId,
          });
        }
      }
      retryReason = await this.finishScan(job, result, isFinalAttempt ? 'last' : 'retry');
    } catch {
      if (isFinalAttempt) {
        try {
          await this.finishScan(job, { verdict: 'error', retryable: true }, 'last');
        } catch {
          // Persistence may still be unavailable. Keep its raw exception out of the queue.
        }
      }
      throw new Error('ANTIVIRUS_RETRY');
    }
    if (retryReason) {
      throw new Error(retryReason);
    }
  }

  private finishScan(job: FichierDeDepot, result: AntivirusCompletionResult | undefined, attempt: AntivirusAttempt) {
    return this.evidence.finishScan(job, result, attempt, async (db) => {
      const id = await this.queue.send(QueueName.process_file, job, { db });
      if (!id) {
        throw new Error('Failed to enqueue process_file');
      }
    });
  }

  private async scanFile(filePath: string, logMetadata: ScanLogMetadata): Promise<AntivirusScanOutcome> {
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
        return { verdict: 'error', retryable: true };
      }
      throw error;
    } finally {
      source?.destroy();
    }
  }
}

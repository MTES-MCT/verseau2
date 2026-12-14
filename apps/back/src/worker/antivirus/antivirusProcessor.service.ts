import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import {
  AntivirusStatus,
  DepotStatus,
  DepotStep,
  antivirusScanResponseSchema,
  isAntivirusAccepted,
} from '@lib/dossier';
import { DepotAntivirusGateway } from '@dossier/depot/depotAntivirus.gateway';
import type { AntivirusAnalysisModel } from '@dossier/depot/antivirusAnalysis.model';
import type { DepotModel } from '@dossier/depot/depot.model';
import { DepotError } from '@dossier/depot/depotError';
import { DepotGateway } from '@dossier/depot/depot.gateway';
import type { FichierDeDepot } from '@dossier/depot/file/file';
import { AntivirusGateway, type AntivirusScanOutcome, type ScanLogMetadata } from '@infra/antivirus/antivirus.gateway';
import { isAntivirusBypassed, resolveAntivirusTimeoutMs } from '@infra/antivirus/antivirus.config';
import { S3 } from '@infra/s3/s3';
import { QueueName } from '@queue/queue';
import type { AsyncTask } from '@worker/asyncTask';

type AntivirusCompletionResult = AntivirusScanOutcome | { verdict: 'ignored' };

const verdictStatus = {
  clean: AntivirusStatus.CLEAN,
  ignored: AntivirusStatus.IGNORED,
  rejected: AntivirusStatus.REJECTED,
  error: AntivirusStatus.ERROR,
};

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
    private readonly config: ConfigService,
  ) {}

  async process({ isFinalAttempt = true, ...job }: AntivirusScanJob): Promise<void> {
    let retryReason: string | undefined;
    try {
      const depot = await this.depots.findDepotById(job.depotId);
      if (!depot || !this.isAwaitingAntivirus(depot, job.filePath)) {
        return;
      }

      const analysis = depot.antivirusAnalysis;
      if (isAntivirusAccepted(analysis?.status) && analysis?.filePath === job.filePath) {
        return;
      }

      const result = await this.getScanResult(depot, job);
      retryReason = await this.finishScan(job, result, isFinalAttempt);
    } catch {
      if (isFinalAttempt) {
        try {
          await this.finishScan(job, { verdict: 'error', retryable: true }, true);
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

  private isAwaitingAntivirus(depot: Pick<DepotModel, 'path' | 'status' | 'step'>, filePath: string): boolean {
    return (
      !!filePath &&
      depot.path === filePath &&
      depot.status === DepotStatus.EN_COURS_DE_TRAITEMENT &&
      depot.step === DepotStep.PENDING
    );
  }

  private async getScanResult(
    depot: DepotModel,
    job: AntivirusScanJob,
  ): Promise<AntivirusCompletionResult | undefined> {
    const analysis = depot.antivirusAnalysis;
    const status = analysis?.status;
    // Reconcile existing evidence without downloading the file again.
    if (isAntivirusAccepted(status) || status === AntivirusStatus.INFECTED || status === AntivirusStatus.REJECTED) {
      return;
    }
    if (isAntivirusBypassed(this.config)) {
      return { verdict: 'ignored' };
    }
    if (analysis?.status === AntivirusStatus.ERROR && analysis.retryable === false) {
      return;
    }
    const result = await this.scanFile(job.filePath, {
      fileName: depot.nomOriginalFichier,
      correlationId: job.correlationId,
    });
    antivirusScanResponseSchema.parse(result);
    return result;
  }

  private finishScan(job: FichierDeDepot, result: AntivirusCompletionResult | undefined, isFinalAttempt: boolean) {
    return this.evidence.withLockedDepot(job.depotId, async (tx) => {
      const { filePath } = job;
      if (!this.isAwaitingAntivirus(tx.depot, filePath)) {
        return;
      }

      const previous = tx.depot.antivirusAnalysis;
      const next = this.resolveVerdict(previous, result, filePath);
      let status = previous?.status;
      const retryable = next?.verdict === 'error' && next.retryable;
      if (next) {
        status = verdictStatus[next.verdict];
        await tx.saveAnalysis({ filePath, status, retryable });
        if (isAntivirusAccepted(status)) {
          await tx.send(QueueName.process_file, job);
          return;
        }
        if (retryable && !isFinalAttempt) {
          return 'ANTIVIRUS_RETRY' as const;
        }
      }

      const error = this.getRejectionError(status, retryable);
      if (error) {
        await tx.rejectDepot(error);
      }
    });
  }

  private resolveVerdict(
    previous: AntivirusAnalysisModel | undefined,
    result: AntivirusCompletionResult | undefined,
    filePath: string,
  ): AntivirusCompletionResult | undefined {
    if (previous?.status === AntivirusStatus.INFECTED || previous?.status === AntivirusStatus.REJECTED) {
      return;
    }
    if (result?.verdict === 'rejected') {
      return result;
    }
    if (previous && isAntivirusAccepted(previous.status)) {
      // A late failure cannot undo an accepted handoff for the same object.
      return previous.filePath === filePath ? undefined : { verdict: 'error', retryable: false };
    }
    if (previous?.status === AntivirusStatus.ERROR && previous.retryable === false && result?.verdict !== 'ignored') {
      return;
    }
    return result;
  }

  private getRejectionError(status: AntivirusStatus | undefined, retryable: boolean): DepotError | undefined {
    switch (status) {
      case AntivirusStatus.INFECTED:
        return DepotError.ANTIVIRUS_INFECTED;
      case AntivirusStatus.REJECTED:
        return DepotError.ANTIVIRUS_REJECTED;
      case AntivirusStatus.ERROR:
        return retryable ? DepotError.ANTIVIRUS_RETRY_EXHAUSTED : DepotError.ANTIVIRUS_TECHNICAL_FAILURE;
    }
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

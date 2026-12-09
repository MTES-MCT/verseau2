import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import { AntivirusStatus, DepotStatus, DepotStep, isAntivirusAccepted, type AntivirusScanResult } from '@lib/dossier';
import { DepotService } from '@dossier/depot/depot.service';
import type { DepotModel } from '@dossier/depot/depot.model';
import { DepotAntivirusGateway, type AntivirusCompletionResult } from '@dossier/depot/depotAntivirus.gateway';
import { DepotUploadGateway } from '@dossier/depot/depotUpload.gateway';
import { DepotError } from '@dossier/depot/depotError';
import type { FichierDeDepot } from '@dossier/depot/file/file';
import { S3 } from '@infra/s3/s3';
import { AntivirusGateway } from '@infra/antivirus/antivirus.gateway';
import { AntivirusScanError, AntivirusTransientError } from '@infra/antivirus/antivirus.errors';
import { isAntivirusBypassed, resolveAntivirusTimeoutMs } from '@infra/antivirus/antivirus.config';
import type { AsyncTask } from '@worker/asyncTask';
import { FileProcessingError, type FileProcessingAttempt } from '@worker/fileProcessingAttempt';

@Injectable()
export class AntivirusProcessorService implements AsyncTask<FichierDeDepot> {
  constructor(
    private readonly depotService: DepotService,
    @Inject(S3) private readonly s3: S3,
    @Inject(AntivirusGateway) private readonly antivirus: AntivirusGateway,
    @Inject(DepotAntivirusGateway) private readonly evidence: DepotAntivirusGateway,
    @Inject(DepotUploadGateway) private readonly lifecycle: DepotUploadGateway,
    private readonly config: ConfigService,
  ) {}

  async process(job: FichierDeDepot, { retryCount = 0, retryLimit = 0 }: FileProcessingAttempt = {}): Promise<void> {
    const { depotId, filePath } = job;
    const canRetry = retryCount < retryLimit;
    try {
      const depot = await this.depotService.findById(depotId);
      if (!this.isPending(depot, filePath)) {
        return;
      }
      const analysis = depot.antivirusAnalysis;
      if (analysis?.status === AntivirusStatus.INFECTED) {
        await this.reject(job, DepotError.ANTIVIRUS_INFECTED);
        return;
      }
      const bypassed = isAntivirusBypassed(this.config);
      if (!bypassed && analysis?.status === AntivirusStatus.ERROR && analysis.retryable === false) {
        await this.reject(job, DepotError.ANTIVIRUS_TECHNICAL_FAILURE);
        return;
      }
      let response: AntivirusCompletionResult | undefined;
      if (bypassed) {
        response = { verdict: 'ignored' };
      } else if (!isAntivirusAccepted(analysis?.status)) {
        const scan = await this.scanFile(filePath);
        if (scan instanceof AntivirusScanError) {
          const reuseSavedVerdict = await this.handleScanFailure(job, scan, canRetry);
          if (!reuseSavedVerdict) {
            return;
          }
        } else {
          response = scan;
        }
      }
      // The verdict and process_file publication commit together under the depot row lock.
      const saved = await this.evidence.completeScan(job, response);
      if (!saved) {
        return;
      }
      if (saved.antivirusAnalysis?.status === AntivirusStatus.INFECTED) {
        await this.reject(job, DepotError.ANTIVIRUS_INFECTED);
        return;
      }
      if (!isAntivirusAccepted(saved.antivirusAnalysis?.status)) {
        throw new FileProcessingError('ANTIVIRUS_CLEAN_NOT_PERSISTED');
      }
    } catch (error: unknown) {
      const conflict = typeof error === 'object' && error !== null && 'retryable' in error && error.retryable === false;
      if (conflict || !canRetry) {
        await this.reject(job, DepotError.ANTIVIRUS_TECHNICAL_FAILURE);
        return;
      }
      throw new FileProcessingError(error instanceof AntivirusScanError ? error.code : 'ANTIVIRUS_RETRY');
    }
  }

  /** Final crash/lease-expiration cleanup must not reject an already handed-off file. */
  async exhausted(job: FichierDeDepot): Promise<void> {
    try {
      const depot = await this.depotService.findById(job.depotId);
      if (!this.isPending(depot, job.filePath) || isAntivirusAccepted(depot.antivirusAnalysis?.status)) {
        return;
      }
      if (depot.antivirusAnalysis?.status === AntivirusStatus.INFECTED) {
        await this.reject(job, DepotError.ANTIVIRUS_INFECTED);
        return;
      }
      const saved = await this.evidence.recordScan(
        job.depotId,
        {
          verdict: 'error',
          errorCode: 'SCANNER_JOB_EXHAUSTED',
          retryable: false,
        },
        job.filePath,
      );
      if (!saved || isAntivirusAccepted(saved.antivirusAnalysis?.status)) {
        return;
      }
      await this.reject(
        job,
        saved.antivirusAnalysis?.status === AntivirusStatus.INFECTED
          ? DepotError.ANTIVIRUS_INFECTED
          : DepotError.ANTIVIRUS_RETRY_EXHAUSTED,
      );
    } catch {
      throw new FileProcessingError('ANTIVIRUS_FINALIZATION_FAILED');
    }
  }

  private async scanFile(filePath: string): Promise<AntivirusScanResult | AntivirusScanError> {
    const timeoutMs = resolveAntivirusTimeoutMs(this.config.get<string | number>('ANTIVIRUS_TIMEOUT_MS'));
    const deadline = AbortSignal.timeout(timeoutMs);
    let stream: Readable | undefined;
    try {
      const download = await this.s3.downloadStream(filePath, deadline);
      stream = download.stream;
      deadline.throwIfAborted();
      const result = await this.antivirus.scanStream(stream, download.size, deadline);
      deadline.throwIfAborted();
      return result;
    } catch (error: unknown) {
      if (error instanceof AntivirusScanError) {
        return error;
      }
      if (deadline.aborted) {
        return new AntivirusTransientError('SCANNER_TIMEOUT', null);
      }
      throw error;
    } finally {
      stream?.destroy();
    }
  }

  private async handleScanFailure(job: FichierDeDepot, error: AntivirusScanError, canRetry: boolean): Promise<boolean> {
    const saved = await this.evidence.recordScan(job.depotId, error.failure, job.filePath);
    if (!saved) {
      return false;
    }
    const status = saved.antivirusAnalysis?.status;
    if (status === AntivirusStatus.INFECTED) {
      await this.reject(job, DepotError.ANTIVIRUS_INFECTED);
      return false;
    }
    // A concurrent accepted state wins over a late scan failure.
    if (isAntivirusAccepted(status)) {
      return true;
    }
    if (error.retryable && canRetry) {
      throw error;
    }
    await this.reject(
      job,
      error.retryable ? DepotError.ANTIVIRUS_RETRY_EXHAUSTED : DepotError.ANTIVIRUS_TECHNICAL_FAILURE,
    );
    return false;
  }

  private isPending(depot: DepotModel, path: string): boolean {
    return (
      depot.path === path && depot.status === DepotStatus.EN_COURS_DE_TRAITEMENT && depot.step === DepotStep.PENDING
    );
  }

  private async reject(job: FichierDeDepot, error: DepotError): Promise<void> {
    try {
      await this.lifecycle.transaction(async (transaction) => {
        const depot = await transaction.findForUpdate(job.depotId);
        if (!depot || !this.isPending(depot, job.filePath)) {
          return;
        }
        // A late failure must not reject an accepted file awaiting its processing consumer.
        if (isAntivirusAccepted(depot.antivirusAnalysis?.status)) {
          return;
        }
        depot.status = DepotStatus.REJETE;
        depot.step = DepotStep.CONTROLE_FAILED;
        depot.stepHistory = [...(depot.stepHistory ?? []), depot.step];
        depot.error = error;
        await transaction.save(depot);
      });
    } catch {
      throw new FileProcessingError('ANTIVIRUS_PERSISTENCE_FAILED');
    }
  }
}

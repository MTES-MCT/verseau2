import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AntivirusStatus,
  DepotStatus,
  DepotStep,
  antivirusScanResponseSchema,
  isAntivirusAccepted,
} from '@lib/dossier';
import { QueueGateway, QueueName, type Queue } from '@queue/queue';
import { DepotEntity } from './depot.entity';
import {
  DepotAntivirusGateway,
  isAwaitingAntivirus,
  type AntivirusAttempt,
  type AntivirusCompletionResult,
} from './depotAntivirus.gateway';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotError } from './depotError';
import type { FichierDeDepot } from './file/file';

const verdictStatus = {
  clean: AntivirusStatus.CLEAN,
  ignored: AntivirusStatus.IGNORED,
  infected: AntivirusStatus.INFECTED,
  error: AntivirusStatus.ERROR,
  unscannable: AntivirusStatus.ERROR,
};

@Injectable()
export class DepotAntivirusRepository implements DepotAntivirusGateway {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(QueueGateway) private readonly queue: Queue,
  ) {}

  async finishScan(job: FichierDeDepot, result: AntivirusCompletionResult | undefined, attempt: AntivirusAttempt) {
    // Validate custom adapters too: incomplete evidence must not authorize processing.
    const verdict = !result || result.verdict === 'ignored' ? result : antivirusScanResponseSchema.parse(result);
    return this.dataSource.transaction(async (manager) => {
      const { depotId, filePath } = job;
      const depot = await manager.findOne(DepotEntity, { where: { id: depotId }, lock: { mode: 'pessimistic_write' } });
      if (!depot || !isAwaitingAntivirus(depot, filePath)) {
        return;
      }

      // The parent lock serializes even the first verdict, before an analysis row exists.
      const previous = await manager.findOne(AntivirusAnalysisEntity, { where: { depotId } });
      const next = this.nextVerdict(previous, verdict, filePath);
      if (next) {
        const analysis = previous ?? Object.assign(new AntivirusAnalysisEntity(), { depotId });
        const scan = next.verdict === 'ignored' ? undefined : next;
        Object.assign(analysis, {
          filePath,
          status: verdictStatus[next.verdict],
          scannedAt: scan?.scannedAt ? new Date(scan.scannedAt) : null,
          sha256: scan?.sha256 ?? null,
          engineVersion: scan?.engineVersion ?? null,
          signatureVersion: scan?.signatureVersion ?? null,
          signatureUpdatedAt: scan?.signatureUpdatedAt ? new Date(scan.signatureUpdatedAt) : null,
          detection: scan?.verdict === 'infected' ? (scan.detection ?? null) : null,
          errorCode: scan?.errorCode ?? null,
          retryable: scan?.retryable ?? false,
        });
        await manager.save(analysis);

        if (isAntivirusAccepted(analysis.status)) {
          const id = await this.queue.send(QueueName.process_file, job, {
            db: { executeSql: async (sql, values) => ({ rows: await manager.query<object[]>(sql, values) }) },
          });
          if (!id) {
            throw new Error('Failed to enqueue process_file');
          }
          return;
        }
        if (scan?.retryable && attempt === 'retry') {
          return scan.errorCode;
        }
      }

      const status = next ? verdictStatus[next.verdict] : previous?.status;
      if (status === AntivirusStatus.INFECTED) {
        depot.error = DepotError.ANTIVIRUS_INFECTED;
      } else if (status === AntivirusStatus.ERROR) {
        depot.error =
          attempt === 'exhausted' || (next && 'retryable' in next && next.retryable)
            ? DepotError.ANTIVIRUS_RETRY_EXHAUSTED
            : DepotError.ANTIVIRUS_TECHNICAL_FAILURE;
      } else {
        return;
      }
      depot.status = DepotStatus.REJETE;
      depot.updateStep(DepotStep.CONTROLE_FAILED);
      await manager.save(depot);
    });
  }

  private nextVerdict(
    previous: AntivirusAnalysisEntity | null,
    result: AntivirusCompletionResult | undefined,
    filePath: string,
  ): AntivirusCompletionResult | undefined {
    if (previous?.status === AntivirusStatus.INFECTED) {
      return;
    }
    if (result?.verdict === 'infected') {
      return result;
    }
    if (previous && isAntivirusAccepted(previous.status)) {
      // An accepted verdict already published its job. A late failure cannot undo it
      // unless it reveals a change to the object we accepted.
      const sha256 = result && 'sha256' in result ? result.sha256 : null;
      if (previous.filePath !== filePath) {
        return { verdict: 'error', retryable: false, errorCode: 'SCANNER_OBJECT_CHANGED', sha256 };
      }
      if (previous.status === AntivirusStatus.CLEAN && sha256 && previous.sha256 !== sha256) {
        return { verdict: 'error', retryable: false, errorCode: 'SCANNER_DIGEST_CHANGED', sha256 };
      }
      return;
    }
    if (previous?.status === AntivirusStatus.ERROR && previous.retryable === false && result?.verdict !== 'ignored') {
      return;
    }
    return result;
  }
}

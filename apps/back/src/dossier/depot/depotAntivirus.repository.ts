import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AntivirusStatus,
  DepotStatus,
  DepotStep,
  antivirusScanResponseSchema,
  isAntivirusAccepted,
} from '@lib/dossier';
import { DepotEntity } from './depot.entity';
import {
  DepotAntivirusGateway,
  isAwaitingAntivirus,
  type AntivirusAttempt,
  type AntivirusCompletionResult,
  type OnAntivirusAccepted,
} from './depotAntivirus.gateway';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotError } from './depotError';
import type { FichierDeDepot } from './file/file';

const verdictStatus = {
  clean: AntivirusStatus.CLEAN,
  ignored: AntivirusStatus.IGNORED,
  rejected: AntivirusStatus.REJECTED,
  error: AntivirusStatus.ERROR,
};

@Injectable()
export class DepotAntivirusRepository implements DepotAntivirusGateway {
  constructor(private readonly dataSource: DataSource) {}

  async finishScan(
    { depotId, filePath }: Pick<FichierDeDepot, 'depotId' | 'filePath'>,
    result: AntivirusCompletionResult | undefined,
    attempt: AntivirusAttempt,
    onAccepted: OnAntivirusAccepted,
  ) {
    if (result && result.verdict !== 'ignored') {
      antivirusScanResponseSchema.parse(result);
    }
    return this.dataSource.transaction(async (manager) => {
      const depot = await manager.findOne(DepotEntity, { where: { id: depotId }, lock: { mode: 'pessimistic_write' } });
      if (!depot || !isAwaitingAntivirus(depot, filePath)) {
        return;
      }

      // The parent lock serializes even the first verdict, before an analysis row exists.
      const previous = await manager.findOne(AntivirusAnalysisEntity, { where: { depotId } });
      const next = this.nextVerdict(previous, result, filePath);
      if (next) {
        const analysis = previous ?? Object.assign(new AntivirusAnalysisEntity(), { depotId });
        const retryable = next.verdict === 'error' && next.retryable;
        Object.assign(analysis, {
          filePath,
          status: verdictStatus[next.verdict],
          scannedAt: next.verdict === 'ignored' ? null : new Date(),
          sha256: null,
          engineVersion: null,
          signatureVersion: null,
          signatureUpdatedAt: null,
          detection: null,
          errorCode: null,
          retryable,
        });
        await manager.save(analysis);

        if (isAntivirusAccepted(analysis.status)) {
          await onAccepted({
            executeSql: async (sql, values) => ({ rows: await manager.query<object[]>(sql, values) }),
          });
          return;
        }
        if (retryable && attempt === 'retry') {
          return 'ANTIVIRUS_RETRY' as const;
        }
      }

      const status = next ? verdictStatus[next.verdict] : previous?.status;
      if (status === AntivirusStatus.INFECTED) {
        depot.error = DepotError.ANTIVIRUS_INFECTED;
      } else if (status === AntivirusStatus.REJECTED) {
        depot.error = DepotError.ANTIVIRUS_REJECTED;
      } else if (status === AntivirusStatus.ERROR) {
        depot.error =
          next && 'retryable' in next && next.retryable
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
    if (previous?.status === AntivirusStatus.INFECTED || previous?.status === AntivirusStatus.REJECTED) {
      return;
    }
    if (result?.verdict === 'rejected') {
      return result;
    }
    if (previous && isAntivirusAccepted(previous.status)) {
      // An accepted verdict already published its job. A late failure cannot undo it
      // unless it reveals a change to the object we accepted.
      if (previous.filePath !== filePath) {
        return { verdict: 'error', retryable: false };
      }
      return;
    }
    if (previous?.status === AntivirusStatus.ERROR && previous.retryable === false && result?.verdict !== 'ignored') {
      return;
    }
    return result;
  }
}

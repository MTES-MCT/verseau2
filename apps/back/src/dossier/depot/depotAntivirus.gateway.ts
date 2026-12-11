import { DepotStatus, DepotStep } from '@lib/dossier';
import type { AntivirusScanOutcome } from '@infra/antivirus/antivirus.gateway';
import type { SendOptions } from '@queue/pgboss';
import type { DepotModel } from './depot.model';
import type { FichierDeDepot } from './file/file';

/** The ignored outcome is internal only; it is not a scanner HTTP verdict. */
export type AntivirusCompletionResult = AntivirusScanOutcome | { verdict: 'ignored' };
export type AntivirusAttempt = 'retry' | 'last';
export type OnAntivirusAccepted = (db: NonNullable<SendOptions['db']>) => Promise<void>;

export interface DepotAntivirusGateway {
  /** Runs onAccepted for newly accepted evidence in the same transaction. Returns a retry reason after commit, if needed. */
  finishScan(
    file: Pick<FichierDeDepot, 'depotId' | 'filePath'>,
    result: AntivirusCompletionResult | undefined,
    attempt: AntivirusAttempt,
    onAccepted: OnAntivirusAccepted,
  ): Promise<'ANTIVIRUS_RETRY' | undefined>;
}

export const DepotAntivirusGateway = Symbol('DepotAntivirusGateway');

export function isAwaitingAntivirus(
  depot: Pick<DepotModel, 'path' | 'status' | 'step'> | null,
  filePath: string,
): boolean {
  return (
    !!filePath &&
    depot?.path === filePath &&
    depot.status === DepotStatus.EN_COURS_DE_TRAITEMENT &&
    depot.step === DepotStep.PENDING
  );
}

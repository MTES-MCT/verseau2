import type { Queue } from '@queue/queue';
import type { AntivirusAnalysisModel } from './antivirusAnalysis.model';
import type { DepotModel } from './depot.model';
import type { DepotError } from './depotError';

export interface DepotAntivirusTransaction {
  depot: Pick<DepotModel, 'path' | 'status' | 'step' | 'antivirusAnalysis'>;
  saveAnalysis(analysis: Omit<AntivirusAnalysisModel, 'depotId'>): Promise<void>;
  rejectDepot(error: DepotError): Promise<void>;
  send: Queue['send'];
}

export interface DepotAntivirusGateway {
  withLockedDepot<T>(
    depotId: string,
    operation: (transaction: DepotAntivirusTransaction) => Promise<T>,
  ): Promise<T | undefined>;
}

export const DepotAntivirusGateway = Symbol('DepotAntivirusGateway');

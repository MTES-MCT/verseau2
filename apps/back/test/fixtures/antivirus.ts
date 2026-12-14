import { AntivirusStatus } from '@lib/dossier';
import type { AntivirusAnalysisModel } from '@dossier/depot/antivirusAnalysis.model';

/** Opt in only for tests whose subject needs to consume an already-scanned XML. */
export function cleanAnalysis(depotId: string, filePath: string): AntivirusAnalysisModel {
  return {
    depotId,
    filePath,
    status: AntivirusStatus.CLEAN,
    retryable: false,
  };
}

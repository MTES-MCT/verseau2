import { AntivirusStatus, canDownloadDepotXml } from '@lib/dossier';
import type { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';

export type AntivirusAnalysisModel = Pick<AntivirusAnalysisEntity, 'depotId' | 'filePath' | 'status' | 'retryable'>;

export function canDownloadAnalyzedXml(
  filePath: string | undefined,
  analysis: AntivirusAnalysisModel | undefined,
): boolean {
  return canDownloadDepotXml(analysis?.status) && (!filePath || analysis?.filePath === filePath);
}

/** Missing OR unloaded relations are never evidence of a completed clean scan. */
export function normalizeAntivirusAnalysis(
  depotId: string,
  analysis?: AntivirusAnalysisModel | null,
): AntivirusAnalysisModel {
  if (analysis && analysis.depotId === depotId) {
    return {
      depotId,
      filePath: analysis.filePath,
      status: analysis.status,
      retryable: analysis.retryable,
    };
  }
  return {
    depotId,
    filePath: null,
    status: AntivirusStatus.PENDING,
    retryable: null,
  };
}

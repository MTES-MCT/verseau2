import {
  downloadAutosurveillanceExport,
  getAutosurveillanceExportStatus,
  submitAutosurveillanceExport,
  type RouteBody,
} from '@lib/dossier';
import { apiCall, apiDownloadFile, buildRoutePath } from './apiClient';

export type AutosurveillanceExportRequest = RouteBody<typeof submitAutosurveillanceExport>;

export async function requestAutosurveillanceExport(body: AutosurveillanceExportRequest) {
  const response = await apiCall(submitAutosurveillanceExport, { body });
  return submitAutosurveillanceExport.response.parse(response);
}

export async function fetchAutosurveillanceExportStatus(exportId: string) {
  const response = await apiCall(getAutosurveillanceExportStatus, { params: { exportId } });
  const status = getAutosurveillanceExportStatus.response.parse(response);
  if (status.exportId !== exportId) {
    throw new Error('Identifiant de téléchargement inattendu.');
  }
  return status.status;
}

export function fetchAutosurveillanceExportFile(exportId: string) {
  return apiDownloadFile(buildRoutePath(downloadAutosurveillanceExport, { params: { exportId } }));
}

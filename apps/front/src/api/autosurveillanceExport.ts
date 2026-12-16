import {
  downloadAutosurveillanceExport,
  getExportRights,
  listAutosurveillanceExports,
  submitAutosurveillanceExport,
  type RouteBody,
  type RouteQuery,
} from '@lib/dossier';
import { apiCall, apiDownloadFile, buildRoutePath } from './apiClient';

export type AutosurveillanceExportRequest = RouteBody<typeof submitAutosurveillanceExport>;

export async function fetchExportRights() {
  const response = await apiCall(getExportRights);
  return getExportRights.response.parse(response);
}

export async function fetchAutosurveillanceExports(query: RouteQuery<typeof listAutosurveillanceExports>) {
  const response = await apiCall(listAutosurveillanceExports, { query });
  return listAutosurveillanceExports.response.parse(response);
}

export async function requestAutosurveillanceExport(body: AutosurveillanceExportRequest) {
  const response = await apiCall(submitAutosurveillanceExport, { body });
  return submitAutosurveillanceExport.response.parse(response);
}

export function fetchAutosurveillanceExportFile(exportId: string) {
  return apiDownloadFile(buildRoutePath(downloadAutosurveillanceExport, { params: { exportId } }));
}

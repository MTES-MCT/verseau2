import type { Readable } from 'node:stream';
import type { RouteResponse, getAutosurveillanceExportStatus } from '@lib/dossier';
import type { ExportForm } from './autosurveillanceExport.gateway';

export type ExportStatus = RouteResponse<typeof getAutosurveillanceExportStatus>['status'];
export type ExportFile = { stream: Readable; filename: string; type: string };

export interface VerseauExportProvider {
  requireConfiguration(): void;
  submit(exportId: string, agCdn: number, form: ExportForm): Promise<void>;
  getStatus(exportId: string, signal?: AbortSignal): Promise<ExportStatus>;
  download(exportId: string, signal: AbortSignal): Promise<ExportFile>;
}

export const VerseauExportProvider = Symbol('VerseauExportProvider');

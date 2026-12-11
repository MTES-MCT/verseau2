import type { Readable } from 'node:stream';
import type { ExportForm, ExportStatus } from './autosurveillanceExport.gateway';

export type ExportFile = { stream: Readable; filename: string; type: string };
export type ExportSubmissionOutcome = 'accepted' | 'rejected';

export interface VerseauExportProvider {
  submit(exportId: string, agCdn: number, form: ExportForm, signal?: AbortSignal): Promise<ExportSubmissionOutcome>;
  getStatus(exportId: string, signal?: AbortSignal): Promise<ExportStatus>;
  download(exportId: string, signal: AbortSignal): Promise<ExportFile>;
}

export const VerseauExportProvider = Symbol('VerseauExportProvider');

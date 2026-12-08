import type { RouteBody, submitAutosurveillanceExport } from '@lib/dossier';

export type ExportForm = Omit<RouteBody<typeof submitAutosurveillanceExport>, 'requestId'>;

export interface ExportOwner {
  cerbereId: string;
  itvCdn: number;
  principalId: number;
}

export interface ExportJob {
  id: string;
  owner: ExportOwner;
  requestId: string;
  form: ExportForm & { agCdn?: number };
  expiresAt: Date;
  submitted: boolean;
}

export interface AutosurveillanceExportGateway {
  reserve(job: ExportJob, now: Date): Promise<ExportJob>;
  markSubmitted(id: string): Promise<void>;
  findSubmitted(id: string, owner: ExportOwner, now: Date): Promise<ExportJob | null>;
}

export const AutosurveillanceExportGateway = Symbol('AutosurveillanceExportGateway');

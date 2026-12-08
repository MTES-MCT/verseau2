import type {
  RouteBody,
  RouteQuery,
  RouteResponse,
  getAutosurveillanceExportStatus,
  listAutosurveillanceExports,
  submitAutosurveillanceExport,
} from '@lib/dossier';
import type { Queue } from '@queue/queue';

export const EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export type ExportForm = Omit<RouteBody<typeof submitAutosurveillanceExport>, 'requestId'>;
export type ExportStatus = RouteResponse<typeof getAutosurveillanceExportStatus>['status'];

export interface ExportOwner {
  cerbereId: string;
  itvCdn: number;
  principalId: number;
}

export interface ExportRequest {
  id: string;
  owner: ExportOwner;
  requestId: string;
  form: ExportForm & { agCdn?: number };
  expiresAt: Date;
}

export interface ExportProgress {
  status: ExportStatus;
  queueJobId: string | null;
  file: { objectKey: string; filename: string; type: string } | null;
}

export type ExportJob = ExportRequest & ExportProgress;
export type ExportJobData = { exportId: string; correlationId?: string };

export type ExportListCriteria = RouteQuery<typeof listAutosurveillanceExports> & {
  owner: ExportOwner;
  agCdn: number;
  canExportQualified: boolean;
  steuCodes: string[];
  sclCodes: string[];
  now: Date;
};

type ExportSummary = Pick<ExportJob, 'id' | 'form' | 'status' | 'expiresAt'>;

export interface AutosurveillanceExportGateway {
  reserve(job: ExportRequest, now: Date): Promise<ExportJob>;
  listOwned(criteria: ExportListCriteria): Promise<[ExportSummary[], number]>;
  findOwned(id: string, owner: ExportOwner, now: Date): Promise<ExportJob | null>;
  advance(
    id: string,
    jobId: string,
    operation: (job: ExportJob, send: Queue['send']) => Promise<ExportProgress>,
  ): Promise<void>;
  expire(id: string, removeFile: () => Promise<void>): Promise<void>;
}

export const AutosurveillanceExportGateway = Symbol('AutosurveillanceExportGateway');

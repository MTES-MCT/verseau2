import type { AntivirusScanResponse } from '@lib/dossier';
import type { Readable } from 'node:stream';

export interface ScanLogMetadata {
  fileName: string;
  correlationId?: string;
}

/** Retry policy is determined locally from the transport, never from scanner JSON. */
export type AntivirusScanOutcome =
  { verdict: Exclude<AntivirusScanResponse['verdict'], 'error'> } | { verdict: 'error'; retryable: boolean };

export interface AntivirusReadiness {
  status: 'ready';
  engineVersion?: string;
  signatureVersion?: string;
  signatureUpdatedAt?: string;
}

export interface AntivirusGateway {
  /** Only available for a configured, live scanner. */
  getReadiness?(signal: AbortSignal): Promise<AntivirusReadiness | null>;

  /** Consumes the stream and returns a verified verdict or a sanitized failure. */
  scanStream(
    stream: Readable,
    size: number,
    deadline?: AbortSignal,
    logMetadata?: ScanLogMetadata,
  ): Promise<AntivirusScanOutcome>;
}

export const AntivirusGateway = Symbol('AntivirusGateway');

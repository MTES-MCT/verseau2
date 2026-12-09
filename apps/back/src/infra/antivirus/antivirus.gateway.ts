import type { AntivirusScanFailure, AntivirusScanResponse } from '@lib/dossier';
import type { Readable } from 'node:stream';

export interface ScanLogMetadata {
  fileName: string;
  correlationId?: string;
}

export interface AntivirusGateway {
  /** Consumes the stream and returns a verified verdict or a sanitized failure. */
  scanStream(
    stream: Readable,
    size: number,
    deadline?: AbortSignal,
    logMetadata?: ScanLogMetadata,
  ): Promise<AntivirusScanResponse>;
}

export const AntivirusGateway = Symbol('AntivirusGateway');

export function scanFailure(errorCode: string, retryable = false, sha256: string | null = null): AntivirusScanFailure {
  return { verdict: 'error', errorCode, retryable, sha256 };
}

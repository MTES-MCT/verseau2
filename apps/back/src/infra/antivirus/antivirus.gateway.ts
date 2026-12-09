import type { AntivirusScanResult } from '@lib/dossier';
import type { Readable } from 'node:stream';

export interface AntivirusGateway {
  /** Throws AntivirusScanError on every inconclusive scan; never assumes clean. */
  scan(buffer: Buffer): Promise<AntivirusScanResult>;
  /** Consumes and destroys the stream, verifying length and digest. Uses the caller's deadline when supplied. */
  scanStream(stream: Readable, size: number, deadline?: AbortSignal): Promise<AntivirusScanResult>;
}

export const AntivirusGateway = Symbol('AntivirusGateway');

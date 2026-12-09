import { createHash } from 'node:crypto';
import type { AntivirusScanResult } from '@lib/dossier';
import type { AntivirusGateway } from './antivirus.gateway';
import type { Readable } from 'node:stream';

/** DI/test override only. Never selected from environment configuration. */
export class MockAntivirusGateway implements AntivirusGateway {
  async scanStream(stream: Readable, size: number, signal?: AbortSignal): Promise<AntivirusScanResult> {
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        signal?.throwIfAborted();
        bytes += chunk.length;
        hash.update(chunk);
      }
      if (bytes !== size) {
        throw new Error('Mock scan length mismatch');
      }
      return {
        verdict: 'clean',
        retryable: false,
        scannedAt: new Date().toISOString(),
        sha256: hash.digest('hex'),
        engineVersion: 'mock',
        signatureVersion: '0',
        signatureUpdatedAt: new Date().toISOString(),
      };
    } finally {
      stream.destroy();
    }
  }
}

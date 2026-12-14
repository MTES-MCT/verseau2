import type { AntivirusGateway, AntivirusScanOutcome } from './antivirus.gateway';
import type { Readable } from 'node:stream';

/** DI/test override only. Never selected from environment configuration. */
export class MockAntivirusGateway implements AntivirusGateway {
  async scanStream(stream: Readable, size: number, signal?: AbortSignal): Promise<AntivirusScanOutcome> {
    let bytes = 0;
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        signal?.throwIfAborted();
        bytes += chunk.length;
      }
      if (bytes !== size) {
        throw new Error('Mock scan length mismatch');
      }
      return { verdict: 'clean' };
    } finally {
      stream.destroy();
    }
  }
}

import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';

export async function sendDepotDownload(
  res: Response,
  open: (signal: AbortSignal) => Promise<{ stream: Readable; size: number; filename: string }>,
  type: 'application/xml' | 'application/pdf',
): Promise<void> {
  const client = new AbortController();
  const abort = () => client.abort();
  res.once('close', abort);
  const signal = AbortSignal.any([client.signal, AbortSignal.timeout(5 * 60_000)]);
  try {
    const { stream, size, filename } = await open(signal);
    try {
      res.attachment(filename).type(type);
      res.set({ 'Cache-Control': 'private, no-store', 'Content-Length': String(size) });
      await pipeline(stream, res, { signal });
    } finally {
      stream.destroy();
    }
  } catch (error) {
    if (!client.signal.aborted) {
      throw error;
    }
  } finally {
    res.off('close', abort);
  }
}

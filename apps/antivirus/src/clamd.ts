import { createConnection, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { on } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { MAX_BYTES, ScanFailure, type EngineMetadata } from './contract.ts';

// One command per socket, z-prefixed NUL framing. A response is not complete
// until EOF: reject trailing bytes/multiple frames rather than accepting a prefix.
async function readReply(socket: Socket): Promise<string> {
  const buffer = Buffer.alloc(4096);
  let length = 0;
  try {
    for await (const chunk of socket as AsyncIterable<Buffer>) {
      if (length + chunk.length > buffer.length) {
        throw new ScanFailure('CLAMD_PROTOCOL');
      }
      length += chunk.copy(buffer, length);
    }
  } catch (error) {
    throw error instanceof ScanFailure ? error : new ScanFailure('CLAMD_UNAVAILABLE');
  }
  if (length === 0) {
    throw new ScanFailure('CLAMD_UNAVAILABLE');
  }
  const reply = buffer.toString('latin1', 0, length - 1);
  if (!reply || buffer[length - 1] !== 0 || /[^\x20-\x7e]/.test(reply)) {
    throw new ScanFailure('CLAMD_PROTOCOL');
  }
  return reply;
}

function write(socket: Socket, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, error => error ? reject(new ScanFailure('CLAMD_UNAVAILABLE')) : resolve());
  });
}

async function exchange<T>(
  path: string, signal: AbortSignal, run: (socket: Socket, reply: Promise<string>) => Promise<T>,
): Promise<T> {
  const socket = createConnection({ path, signal });
  try {
    return await run(socket, readReply(socket));
  } catch (error) {
    throw signal.aborted ? new ScanFailure('SCAN_TIMEOUT') : error;
  } finally {
    socket.destroy();
  }
}

function command(path: string, value: 'PING' | 'VERSION', signal: AbortSignal): Promise<string> {
  return exchange(path, signal, async (socket, reply) => {
    const [response] = await Promise.all([reply, write(socket, Buffer.from(`z${value}\0`))]);
    return response;
  });
}

export function parseVersion(value: string, maxAgeMs: number, now = Date.now()): EngineMetadata {
  const match = /^ClamAV (\d+\.\d+\.\d+(?:[.-][A-Za-z0-9.-]+)?)\/(\d+)\/((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.exec(value);
  if (!match) {
    throw new ScanFailure('CLAMD_PROTOCOL');
  }
  // Deployment sets TZ=UTC before starting clamd (VERSION uses local time).
  const timestamp = Date.parse(`${match[3]} GMT`);
  const parts = match[3]!.split(/ +/);
  const canonical = `${parts[0]}, ${parts[2]!.padStart(2, '0')} ${parts[1]} ${parts[4]} ${parts[3]} GMT`;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== canonical ||
      timestamp > now || now - timestamp > maxAgeMs) {
    throw new ScanFailure('STALE_SIGNATURES');
  }
  return { engineVersion: match[1]!, signatureVersion: match[2]!, signatureUpdatedAt: new Date(timestamp).toISOString() };
}

export async function inspectEngine(path: string, maxAgeMs: number, signal: AbortSignal): Promise<EngineMetadata> {
  if (await command(path, 'PING', signal) !== 'PONG') {
    throw new ScanFailure('CLAMD_PROTOCOL');
  }
  return parseVersion(await command(path, 'VERSION', signal), maxAgeMs);
}

export function parseVerdict(response: string): { verdict: 'clean' | 'infected'; detection?: string } {
  if (response === 'stream: OK') {
    return { verdict: 'clean' };
  }
  const found = /^stream: ([A-Za-z0-9_.:-]{1,240}) FOUND$/.exec(response);
  if (found) {
    const detection = found[1]!;
    if (/^Heuristics\.Limits\.Exceeded(?:[.:]|$)/.test(detection)) {
      throw new ScanFailure('SCAN_LIMIT_EXCEEDED');
    }
    if (/^Heuristics\.Encrypted(?:[.:]|$)/.test(detection)) {
      throw new ScanFailure('ENCRYPTED_CONTENT');
    }
    return { verdict: 'infected', detection };
  }
  if (/^(?:INSTREAM size limit exceeded\.|stream: .*?(?:limit exceeded|timed out|Time limit).*?)(?: ERROR)?$/i.test(response)) {
    throw new ScanFailure('SCAN_LIMIT_EXCEEDED');
  }
  if (/ ERROR$/.test(response)) {
    throw new ScanFailure('CLAMD_UNAVAILABLE');
  }
  throw new ScanFailure('CLAMD_PROTOCOL');
}

export interface ScanProgress {
  sha256: string | null;
  submittedAt?: number;
}

async function upload(
  request: IncomingMessage, socket: Socket, signal: AbortSignal, progress: ScanProgress,
): Promise<void> {
  await write(socket, Buffer.from('zINSTREAM\0'));
  if (request.destroyed) {
    throw new ScanFailure('TRUNCATED_REQUEST');
  }

  const hash = createHash('sha256');
  const length = Buffer.alloc(4);
  let bytes = 0;
  // Keep the HTTP socket open for an error response when the daemon fails,
  // but pause the upload when two chunks are queued behind the pending write.
  const chunks = on(request, 'data', { signal, close: ['end', 'close'], highWaterMark: 1 });
  try {
    for await (const [chunk] of chunks as AsyncIterable<[Buffer]>) {
      signal.throwIfAborted();
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        throw new ScanFailure('PAYLOAD_TOO_LARGE');
      }
      hash.update(chunk);
      length.writeUInt32BE(chunk.length);
      await write(socket, length);
      await write(socket, chunk);
    }
  } catch (error) {
    if (!request.complete && request.destroyed && !(error instanceof ScanFailure)) {
      throw new ScanFailure('TRUNCATED_REQUEST');
    }
    throw error;
  }
  signal.throwIfAborted();
  if (!request.complete || !request.readableEnded) {
    throw new ScanFailure('TRUNCATED_REQUEST');
  }
  if (!socket.writable || socket.readableEnded) {
    throw new ScanFailure('CLAMD_UNAVAILABLE');
  }

  // Once the zero marker is handed to the socket, clamd may be scanning
  // even if the write callback or the subsequent read fails.
  const terminator = write(socket, Buffer.alloc(4));
  progress.sha256 = hash.digest('hex');
  progress.submittedAt = performance.now();
  await terminator;
}

export async function scanStream(
  request: IncomingMessage, path: string, signal: AbortSignal, progress: ScanProgress,
) {
  const stopUpload = new AbortController();
  try {
    return await exchange(path, signal, async (socket, reply) => {
      const verdict = reply.then(response => {
        const { sha256 } = progress;
        progress.submittedAt = undefined;
        const result = parseVerdict(response);
        if (sha256 === null) {
          // Even an early OK cannot certify a body we have not fully sent.
          throw new ScanFailure('CLAMD_PROTOCOL');
        }
        return { ...result, sha256 };
      });
      const uploadSignal = AbortSignal.any([signal, stopUpload.signal]);
      const [result] = await Promise.all([verdict, upload(request, socket, uploadSignal, progress)]);
      return result;
    });
  } finally {
    // A daemon disconnect/early answer must also interrupt a slow or paused upload.
    stopUpload.abort();
    request.pause();
  }
}

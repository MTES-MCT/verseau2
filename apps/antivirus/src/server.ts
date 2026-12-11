import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Config } from './config.ts';
import { CLAMD_MAX_SCAN_TIME_MS, ScanFailure, type EngineMetadata, type ScanResult } from './contract.ts';
import { inspectEngine, scanStream, type ScanProgress } from './clamd.ts';

function json(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed) {
    return;
  }
  response.writeHead(status, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'Connection': 'close', 'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

type ScanLogMetadata = { fileName?: string; correlationId?: string };
export type Metric = ScanLogMetadata &
  { event: 'scan'; verdict: ScanResult['verdict']; errorCode?: string; durationMs: number };

function readScanLogMetadata(request: IncomingMessage): ScanLogMetadata {
  const metadata: ScanLogMetadata = {};
  const correlationId = request.headers['x-correlation-id'];
  if (typeof correlationId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(correlationId)) {
    metadata.correlationId = correlationId;
  }

  const encodedName = request.headers['x-scan-filename'];
  // 255 UTF-16 code units can occupy up to 765 UTF-8 bytes (1020 base64url characters).
  if (typeof encodedName === 'string' && /^[a-zA-Z0-9_-]{1,1020}$/.test(encodedName)) {
    const fileName = Buffer.from(encodedName, 'base64url').toString('utf8');
    if (fileName.trim() && fileName.length <= 255 && !/[/\\\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(fileName) &&
        Buffer.from(fileName, 'utf8').toString('base64url') === encodedName) {
      metadata.fileName = fileName;
    }
  }
  return metadata;
}

export function createScannerServer(config: Config, log: (metric: Metric) => void = () => {}) {
  let busy = false;
  let cooldownUntil = 0;
  let probe: Promise<EngineMetadata> | undefined;
  const expectedToken = createHash('sha256').update(`Bearer ${config.token}`).digest();
  const ready = () => {
    if (!probe) {
      probe = inspectEngine(config.socketPath, config.signatureMaxAgeMs, AbortSignal.timeout(config.probeTimeoutMs))
        .finally(() => { probe = undefined; });
    }
    return probe;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    // Keep a listener for the whole request lifetime, including rejected bodies.
    request.on('error', () => {});
    const token = createHash('sha256').update(request.headers.authorization ?? '').digest();
    if (!timingSafeEqual(token, expectedToken)) {
      throw new ScanFailure('UNAUTHORIZED');
    }
    if (request.method === 'GET' && request.url === '/health/live') {
      json(response, 200, { status: 'live' });
      return;
    }
    if (request.method === 'GET' && request.url === '/health/ready') {
      try {
        json(response, 200, { status: 'ready', ...await ready() });
      } catch (error) {
        if (error instanceof ScanFailure && error.errorCode === 'SCAN_TIMEOUT') {
          throw new ScanFailure('CLAMD_UNAVAILABLE');
        }
        throw error;
      }
      return;
    }
    if (request.method !== 'POST' || request.url !== '/scan') {
      throw new ScanFailure('NOT_FOUND');
    }
    if (request.headers['content-type']?.toLowerCase() !== 'application/octet-stream' ||
        request.headers['content-encoding'] !== undefined) {
      throw new ScanFailure('UNSUPPORTED_MEDIA_TYPE');
    }
    const logMetadata = readScanLogMetadata(request);
    if (busy || performance.now() < cooldownUntil) {
      throw new ScanFailure('BUSY');
    }
    busy = true;
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.scanTimeoutMs);
    const disconnect = () => {
      if (!response.writableFinished) {
        controller.abort();
      }
    };
    response.once('close', disconnect);
    const progress: ScanProgress = {};
    try {
      const metadata = await inspectEngine(config.socketPath, config.signatureMaxAgeMs, controller.signal);
      if (request.headers.expect?.toLowerCase() === '100-continue') {
        response.writeContinue();
      }
      const verdict = await scanStream(request, config.socketPath, controller.signal, progress);
      const after = await inspectEngine(config.socketPath, config.signatureMaxAgeMs, controller.signal);
      if (JSON.stringify(after) !== JSON.stringify(metadata)) {
        throw new ScanFailure('ENGINE_CHANGED');
      }
      log({ event: 'scan', verdict, ...(verdict === 'rejected' && { errorCode: 'MALWARE_DETECTED' }),
        durationMs: Math.round(performance.now() - started), ...logMetadata });
      json(response, 200, { verdict });
    } catch (error) {
      const failure = controller.signal.aborted ? new ScanFailure('SCAN_TIMEOUT') :
        error instanceof ScanFailure ? error : new ScanFailure('INTERNAL_ERROR');
      log({ event: 'scan', verdict: failure.verdict, errorCode: failure.errorCode,
        durationMs: Math.round(performance.now() - started), ...logMetadata });
      json(response, failure.status, { verdict: failure.verdict });
    } finally {
      clearTimeout(timer);
      response.off('close', disconnect);
      if (progress.submittedAt !== undefined) {
        // INSTREAM has no cancellation command once submitted. A disconnected
        // scan can continue in clamd: reject new scans until its bounded engine
        // budget elapses instead of silently queueing work behind it.
        cooldownUntil = progress.submittedAt + CLAMD_MAX_SCAN_TIME_MS + 1000;
      }
      busy = false;
    }
  };
  const respond = (request: IncomingMessage, response: ServerResponse) => {
    void handle(request, response).catch(error => {
      const failure = error instanceof ScanFailure ? error : new ScanFailure('INTERNAL_ERROR');
      if (failure.errorCode === 'BUSY') {
        response.setHeader('Retry-After', '1');
      }
      if (request.url === '/scan') {
        log({ event: 'scan', verdict: failure.verdict, errorCode: failure.errorCode, durationMs: 0,
          ...(failure.errorCode === 'UNAUTHORIZED' ? {} : readScanLogMetadata(request)) });
      }
      json(response, failure.status, { verdict: failure.verdict });
    });
  };
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: config.scanTimeoutMs + 1000,
    headersTimeout: Math.min(10000, config.scanTimeoutMs + 1000), keepAliveTimeout: 1 }, respond);
  server.on('checkContinue', respond);
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 1;
  server.on('clientError', (_error, socket) => {
    // No parser error text or raw packet logging (may contain credentials/body).
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  return server;
}

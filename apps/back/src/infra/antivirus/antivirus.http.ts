import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import { antivirusScanResponseSchema, MAX_DEPOT_FILE_SIZE_BYTES } from '@lib/dossier';
import type { AntivirusGateway, AntivirusReadiness, AntivirusScanOutcome, ScanLogMetadata } from './antivirus.gateway';
import type { AntivirusHttpConfig } from './antivirus.config';

const lengthMismatch = new Error('SCANNER_LENGTH_MISMATCH');
const retryableStatuses = [408, 429, 502, 503, 504];

export class HttpAntivirusGateway implements AntivirusGateway {
  constructor(
    private readonly config: AntivirusHttpConfig,
    private readonly client: AxiosInstance = axios.create(),
  ) {}

  async getReadiness(signal: AbortSignal): Promise<AntivirusReadiness | null> {
    const url = new URL('/health/ready', this.config.url);
    const { status, data } = await this.client.get<unknown>(url.href, {
      adapter: 'http',
      headers: { Authorization: `Bearer ${this.config.token}`, Accept: 'application/json' },
      signal,
      maxRedirects: 0,
      proxy: false,
      maxContentLength: 16 * 1024,
      responseType: 'json',
      validateStatus: () => true,
    });
    if (status !== 200 || !data || typeof data !== 'object' || !('status' in data) || data.status !== 'ready') {
      return null;
    }
    const readiness: AntivirusReadiness = { status: 'ready' };
    for (const key of ['engineVersion', 'signatureVersion', 'signatureUpdatedAt'] as const) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === 'string') {
        readiness[key] = value;
      }
    }
    return readiness;
  }

  async scanStream(
    source: Readable,
    size: number,
    deadline = AbortSignal.timeout(this.config.timeoutMs),
    logMetadata?: ScanLogMetadata,
  ): Promise<AntivirusScanOutcome> {
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_DEPOT_FILE_SIZE_BYTES) {
      source.destroy();
      return { verdict: 'rejected' };
    }
    let bytes = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > size) {
          callback(lengthMismatch);
          return;
        }
        callback(null, chunk);
      },
      flush(callback) {
        if (bytes !== size) {
          callback(lengthMismatch);
          return;
        }
        callback();
      },
    });
    const upload = pipeline(source, meter, { signal: deadline });
    // An upstream error can precede the HTTP response. Observe it immediately.
    void upload.catch(() => {});
    try {
      const { fileName, correlationId } = logMetadata ?? {};
      const response = await this.client.post<unknown>(this.config.url, meter, {
        adapter: 'http',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size),
          Accept: 'application/json',
          ...(fileName &&
            fileName.length <= 255 && {
              'X-Scan-Filename': Buffer.from(fileName, 'utf8').toString('base64url'),
            }),
          ...(correlationId &&
            /^[a-zA-Z0-9_-]{1,64}$/.test(correlationId) && {
              'X-Correlation-Id': correlationId,
            }),
        },
        signal: deadline,
        maxRedirects: 0,
        proxy: false,
        maxBodyLength: Infinity,
        maxContentLength: 16 * 1024,
        responseType: 'json',
        validateStatus: () => true,
      });
      const result = this.readVerdict(response);
      if (result.verdict === 'clean') {
        // A short body can fit entirely in the meter without HTTP ever consuming it.
        if (!meter.readableEnded) {
          return { verdict: 'error', retryable: true };
        }
        await upload;
      }
      deadline.throwIfAborted();
      return result;
    } catch {
      // Transport exceptions can carry the token and request body.
      return { verdict: 'error', retryable: meter.errored !== lengthMismatch };
    } finally {
      source.destroy();
      meter.destroy();
      await upload.catch(() => {});
    }
  }

  private readVerdict({ status, data, headers }: AxiosResponse<unknown>): AntivirusScanOutcome {
    if (status === 413) {
      return { verdict: 'rejected' };
    }
    if (status !== 200) {
      return { verdict: 'error', retryable: retryableStatuses.includes(status) };
    }
    const parsed = antivirusScanResponseSchema.safeParse(data);
    if (
      !parsed.success ||
      parsed.data.verdict === 'error' ||
      !/^application\/json(?:\s*;|$)/i.test(String(headers['content-type'] ?? ''))
    ) {
      return { verdict: 'error', retryable: false };
    }
    return { verdict: parsed.data.verdict };
  }
}

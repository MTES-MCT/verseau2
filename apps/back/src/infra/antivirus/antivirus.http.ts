import { createHash } from 'node:crypto';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import {
  antivirusScanResponseSchema,
  antivirusScannerErrorCodeSchema,
  MAX_DEPOT_FILE_SIZE_BYTES,
  type AntivirusScanResponse,
} from '@lib/dossier';
import { scanFailure, type AntivirusGateway, type ScanLogMetadata } from './antivirus.gateway';
import type { AntivirusHttpConfig } from './antivirus.config';

const lengthMismatch = new Error('SCANNER_LENGTH_MISMATCH');
const retryableStatuses = [408, 429, 500, 502, 503, 504];
const retryableScannerCodes = ['BUSY', 'CLAMD_UNAVAILABLE', 'STALE_SIGNATURES', 'ENGINE_CHANGED', 'SCAN_TIMEOUT'];

export class HttpAntivirusGateway implements AntivirusGateway {
  constructor(
    private readonly config: AntivirusHttpConfig,
    private readonly client: AxiosInstance = axios.create(),
  ) {}

  async scanStream(
    source: Readable,
    size: number,
    deadline = AbortSignal.timeout(this.config.timeoutMs),
    logMetadata?: ScanLogMetadata,
  ): Promise<AntivirusScanResponse> {
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_DEPOT_FILE_SIZE_BYTES) {
      source.destroy();
      return { verdict: 'unscannable', errorCode: 'PAYLOAD_TOO_LARGE', retryable: false, sha256: null };
    }
    const hash = createHash('sha256');
    let bytes = 0;
    let sha256: string | null = null;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > size) {
          callback(lengthMismatch);
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
      flush(callback) {
        if (bytes !== size) {
          callback(lengthMismatch);
          return;
        }
        sha256 = hash.digest('hex');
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
      // A successful verdict must cover the complete upload, not an early HTTP response.
      if (response.status === 200) {
        await upload;
      }
      deadline.throwIfAborted();
      return this.readVerdict(response, sha256);
    } catch (error: unknown) {
      if (meter.errored === lengthMismatch) {
        return scanFailure(lengthMismatch.message);
      }
      if (deadline.aborted) {
        return scanFailure('SCANNER_TIMEOUT', true, sha256);
      }
      if (source.errored) {
        return scanFailure('SCANNER_SOURCE_FAILED', true, sha256);
      }
      // Axios errors can carry the token and request body. Return only known codes.
      if (axios.isAxiosError(error)) {
        if (['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].includes(error.code ?? '')) {
          return scanFailure('SCANNER_TIMEOUT', true, sha256);
        }
        if (
          ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH'].includes(
            error.code ?? '',
          )
        ) {
          return scanFailure('SCANNER_UNAVAILABLE', true, sha256);
        }
      }
      return scanFailure('SCANNER_REQUEST_FAILED', false, sha256);
    } finally {
      source.destroy();
      meter.destroy();
      await upload.catch(() => {});
    }
  }

  private readVerdict({ status, data, headers }: AxiosResponse<unknown>, sha256: string | null): AntivirusScanResponse {
    const parsed = antivirusScanResponseSchema.safeParse(data);
    const result = parsed.success ? parsed.data : undefined;
    if (result?.sha256 != null && result.sha256 !== sha256) {
      return scanFailure('SCANNER_DIGEST_MISMATCH', false, sha256);
    }

    const failure =
      result?.verdict === 'error' || result?.verdict === 'unscannable' ? { ...result, sha256 } : undefined;
    if (failure && !antivirusScannerErrorCodeSchema.safeParse(failure.errorCode).success) {
      return scanFailure('SCANNER_INVALID_RESPONSE', false, sha256);
    }
    if (failure?.retryable && !retryableScannerCodes.includes(failure.errorCode)) {
      return { ...failure, retryable: false };
    }

    if (status === 413) {
      return {
        ...failure,
        verdict: 'unscannable',
        errorCode: failure?.errorCode ?? 'SCANNER_HTTP_413',
        retryable: false,
        sha256,
      };
    }
    if (status !== 200) {
      const retryable = retryableStatuses.includes(status);
      if (failure) {
        return retryable ? failure : { ...failure, retryable: false };
      }
      if (status === 408 || status === 504) {
        return scanFailure('SCANNER_TIMEOUT', true, sha256);
      }
      if (retryable) {
        const code = status === 429 || status === 503 ? 'SCANNER_BUSY_OR_UNAVAILABLE' : 'SCANNER_UNAVAILABLE';
        return scanFailure(code, true, sha256);
      }
      return scanFailure(`SCANNER_HTTP_${status}`, false, sha256);
    }
    if (!result || !/^application\/json(?:\s*;|$)/i.test(String(headers['content-type'] ?? ''))) {
      return scanFailure('SCANNER_INVALID_RESPONSE', false, sha256);
    }
    if (result.verdict === 'error') {
      return scanFailure('SCANNER_UNEXPECTED_ERROR_STATUS', false, sha256);
    }
    if (result.verdict === 'unscannable') {
      return ['SCAN_LIMIT_EXCEEDED', 'ENCRYPTED_CONTENT'].includes(result.errorCode)
        ? { ...result, sha256 }
        : scanFailure('SCANNER_INVALID_RESPONSE', false, sha256);
    }
    if (result.verdict === 'infected' && result.detection?.startsWith('Heuristics.Limits.Exceeded')) {
      const { detection: _detection, ...metadata } = result;
      return { ...metadata, verdict: 'unscannable', errorCode: 'SCAN_LIMIT_EXCEEDED' };
    }
    return result;
  }
}

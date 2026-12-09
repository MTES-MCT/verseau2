export const MAX_BYTES = 70 * 1024 * 1024;
export const CLAMD_MAX_SCAN_TIME_MS = 90000;

export interface EngineMetadata {
  engineVersion: string;
  signatureVersion: string;
  signatureUpdatedAt: string;
}

export interface ScanResult {
  verdict: 'clean' | 'infected' | 'unscannable' | 'error';
  scannedAt: string;
  sha256: string | null;
  engineVersion: string | null;
  signatureVersion: string | null;
  signatureUpdatedAt: string | null;
  detection?: string;
  errorCode?: keyof typeof failures;
  retryable: boolean;
}

const failures = {
  SCAN_LIMIT_EXCEEDED: { status: 200, verdict: 'unscannable', retryable: false },
  ENCRYPTED_CONTENT: { status: 200, verdict: 'unscannable', retryable: false },
  PAYLOAD_TOO_LARGE: { status: 413, verdict: 'unscannable', retryable: false },
  INVALID_REQUEST: { status: 400, verdict: 'error', retryable: false },
  TRUNCATED_REQUEST: { status: 400, verdict: 'error', retryable: false },
  UNAUTHORIZED: { status: 401, verdict: 'error', retryable: false },
  NOT_FOUND: { status: 404, verdict: 'error', retryable: false },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, verdict: 'error', retryable: false },
  BUSY: { status: 503, verdict: 'error', retryable: true },
  CLAMD_UNAVAILABLE: { status: 503, verdict: 'error', retryable: true },
  CLAMD_PROTOCOL: { status: 503, verdict: 'error', retryable: false },
  STALE_SIGNATURES: { status: 503, verdict: 'error', retryable: true },
  ENGINE_CHANGED: { status: 503, verdict: 'error', retryable: true },
  SCAN_TIMEOUT: { status: 504, verdict: 'error', retryable: true },
  INTERNAL_ERROR: { status: 500, verdict: 'error', retryable: false },
} as const;

export class ScanFailure extends Error {
  readonly errorCode: keyof typeof failures;

  constructor(errorCode: keyof typeof failures) {
    super(errorCode);
    this.errorCode = errorCode;
  }

  get status(): number {
    return failures[this.errorCode].status;
  }
}

export function failureResult(error: ScanFailure, metadata?: EngineMetadata, sha256: string | null = null): ScanResult {
  const { verdict, retryable } = failures[error.errorCode];
  return {
    verdict,
    scannedAt: new Date().toISOString(),
    sha256,
    engineVersion: metadata?.engineVersion ?? null,
    signatureVersion: metadata?.signatureVersion ?? null,
    signatureUpdatedAt: metadata?.signatureUpdatedAt ?? null,
    errorCode: error.errorCode,
    retryable,
  };
}

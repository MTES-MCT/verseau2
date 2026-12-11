export const MAX_BYTES = 70 * 1024 * 1024;
export const CLAMD_MAX_SCAN_TIME_MS = 90000;

export interface EngineMetadata {
  engineVersion: string;
  signatureVersion: string;
  signatureUpdatedAt: string;
}

export interface ScanResult {
  verdict: 'clean' | 'rejected' | 'error';
}

const failures = {
  SCAN_LIMIT_EXCEEDED: { status: 200, verdict: 'rejected' },
  ENCRYPTED_CONTENT: { status: 200, verdict: 'rejected' },
  PAYLOAD_TOO_LARGE: { status: 413, verdict: 'rejected' },
  INVALID_REQUEST: { status: 400, verdict: 'error' },
  TRUNCATED_REQUEST: { status: 400, verdict: 'error' },
  UNAUTHORIZED: { status: 401, verdict: 'error' },
  NOT_FOUND: { status: 404, verdict: 'error' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, verdict: 'error' },
  BUSY: { status: 503, verdict: 'error' },
  CLAMD_UNAVAILABLE: { status: 503, verdict: 'error' },
  CLAMD_PROTOCOL: { status: 500, verdict: 'error' },
  STALE_SIGNATURES: { status: 503, verdict: 'error' },
  ENGINE_CHANGED: { status: 503, verdict: 'error' },
  SCAN_TIMEOUT: { status: 504, verdict: 'error' },
  INTERNAL_ERROR: { status: 500, verdict: 'error' },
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
  get verdict(): 'rejected' | 'error' {
    return failures[this.errorCode].verdict;
  }
}

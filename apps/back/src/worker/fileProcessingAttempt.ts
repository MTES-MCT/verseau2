/** Queue-provided retry metadata. */
export interface FileProcessingAttempt {
  retryCount?: number;
  retryLimit?: number;
}

/** Never propagate client exceptions, filenames or credentials to worker logs. */
export class FileProcessingError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

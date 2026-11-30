export class ApiError extends Error {
  status: number;
  statusText: string;
  readonly code: string | undefined;

  constructor(message: string, status: number, statusText: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.statusText = statusText;
    this.code = code;
  }
}

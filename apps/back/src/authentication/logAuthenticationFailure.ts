import { HttpException } from '@nestjs/common';
import { ResponseBodyError } from 'openid-client';
import { errors } from 'jose';
import { LoggerService } from '@shared/logger/logger.service';

// Provider descriptions can echo credentials or personal data. Only emit known phrases.
const safeDescriptions = [
  'Client authentication failed',
  'Invalid client credentials',
  'Invalid client secret',
  'Invalid client or Invalid client credentials',
  'Client not found',
  'Client disabled',
  'Invalid refresh token',
  'Refresh token expired',
  'Token is not active',
  'Session not active',
];

function providerId(value: string | null | undefined): string | undefined {
  return value && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function oauthFailureDetails(error: ResponseBodyError) {
  const headers = error.response?.headers;
  const description =
    typeof error.error_description === 'string' ? error.error_description.trim().replace(/\.$/, '').toLowerCase() : '';
  const safeDescription = safeDescriptions.find((phrase) => phrase.toLowerCase() === description);
  return {
    statusCode: error.status,
    oauthError: /^[a-zA-Z0-9_-]{1,64}$/.test(error.error) ? error.error : 'unknown',
    oauthErrorDescription: description ? (safeDescription ?? '[redacted]') : undefined,
    providerRequestId: providerId(headers?.get('x-request-id')),
    providerCorrelationId: providerId(headers?.get('x-correlation-id')),
  };
}

/** Expected authentication refusals are not infrastructure failures. */
export function logAuthenticationFailure(logger: LoggerService, message: string, error: unknown): void {
  if (error instanceof HttpException && error.getStatus() < 500) {
    logger.warn(message, { statusCode: error.getStatus() });
  } else if (
    error instanceof errors.JOSEError &&
    [
      'ERR_JWT_EXPIRED',
      'ERR_JWT_INVALID',
      'ERR_JWS_INVALID',
      'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
      'ERR_JWT_CLAIM_VALIDATION_FAILED',
      'ERR_JOSE_ALG_NOT_ALLOWED',
    ].includes(error.code)
  ) {
    logger.warn(message, { errorCode: error.code });
  } else if (error instanceof ResponseBodyError) {
    const details = oauthFailureDetails(error);
    if (error.status < 500 && ['invalid_grant', 'access_denied', 'invalid_token'].includes(error.error)) {
      logger.warn(message, details);
    } else {
      logger.error(message, details);
    }
  } else {
    logger.error(message, error);
  }
}

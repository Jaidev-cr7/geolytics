import type { ProviderErrorKind } from '@geolytics/shared';

/**
 * Structured application error mapped to HTTP status codes by error-handler.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly httpStatus?: number;

  constructor(params: {
    kind: ProviderErrorKind;
    message: string;
    retryable: boolean;
    retryAfterMs?: number;
    httpStatus?: number;
  }) {
    super(params.message);
    this.name = 'ProviderError';
    this.kind = params.kind;
    this.retryable = params.retryable;
    this.retryAfterMs = params.retryAfterMs;
    this.httpStatus = params.httpStatus;
  }
}

export const Errors = {
  unauthorized: (msg = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', msg),
  forbidden: (msg = 'Insufficient permissions') => new AppError(403, 'FORBIDDEN', msg),
  notFound: (msg = 'Resource not found') => new AppError(404, 'NOT_FOUND', msg),
  conflict: (msg: string, details?: unknown) => new AppError(409, 'CONFLICT', msg, details),
  badRequest: (msg: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', msg, details),
  tooManyRequests: (msg = 'Rate limit exceeded') => new AppError(429, 'RATE_LIMITED', msg),
  budgetExceeded: (msg: string, details?: unknown) =>
    new AppError(429, 'BUDGET_EXCEEDED', msg, details),
  serviceUnavailable: (msg: string) => new AppError(503, 'SERVICE_UNAVAILABLE', msg),
};

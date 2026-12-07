/** Errors with a client-safe code and message. Anything else becomes a generic 500. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly publicMessage: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(publicMessage);
    this.name = 'AppError';
  }
}

export const Errors = {
  badRequest: (msg = 'Invalid request') => new AppError(400, 'BAD_REQUEST', msg),
  validation: (fields: string[]) =>
    new AppError(400, 'VALIDATION_ERROR', 'Invalid request', { fields }),
  unauthorized: () => new AppError(401, 'UNAUTHORIZED', 'Authentication required'),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'Not allowed'),
  notFound: () => new AppError(404, 'NOT_FOUND', 'Not found'),
  conflict: (msg = 'Conflict') => new AppError(409, 'CONFLICT', msg),
  gone: () => new AppError(410, 'GONE', 'Recording expired'),
  tooLarge: () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request too large'),
  unprocessable: (msg = 'Unprocessable request') => new AppError(422, 'UNPROCESSABLE', msg),
  tooMany: () => new AppError(429, 'RATE_LIMITED', 'Too many requests'),
  insufficientStorage: () =>
    new AppError(507, 'INSUFFICIENT_STORAGE', 'Server storage temporarily unavailable'),
};

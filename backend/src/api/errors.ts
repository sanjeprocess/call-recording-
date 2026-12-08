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
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials'),
  invalidRefreshToken: () =>
    new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session expired, please log in again'),
  devicePending: () =>
    new AppError(403, 'DEVICE_PENDING_APPROVAL', 'Device is awaiting administrator approval'),
  deviceNotActive: () => new AppError(403, 'DEVICE_NOT_ACTIVE', 'Device is not active'),
  /** Tells the app to wipe all local data. */
  deviceRevoked: () =>
    new AppError(403, 'DEVICE_REVOKED', 'Device access has been revoked', { wipe: true }),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'Not allowed'),
  signupDisabled: () =>
    new AppError(
      403,
      'SIGNUP_DISABLED',
      'Sign-up is turned off. Ask an administrator for an account.',
    ),
  emailTaken: () => new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'),
  notFound: () => new AppError(404, 'NOT_FOUND', 'Not found'),
  conflict: (msg = 'Conflict') => new AppError(409, 'CONFLICT', msg),
  gone: () => new AppError(410, 'GONE', 'Recording expired'),
  /** complete called before every chunk arrived; lists the missing indexes. */
  chunksMissing: (missing: number[]) =>
    new AppError(409, 'CHUNKS_MISSING', 'Upload is incomplete', { missing }),
  tooLarge: () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request too large'),
  unsupportedMediaType: () =>
    new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type'),
  unprocessable: (msg = 'Unprocessable request') => new AppError(422, 'UNPROCESSABLE', msg),
  tooMany: () => new AppError(429, 'RATE_LIMITED', 'Too many requests'),
  insufficientStorage: () =>
    new AppError(507, 'INSUFFICIENT_STORAGE', 'Server storage temporarily unavailable'),
};

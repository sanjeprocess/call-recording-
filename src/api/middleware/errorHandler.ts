import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, Errors } from '../errors.js';

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(Errors.notFound());
};

interface HttpLikeError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
}

function fromBodyParser(err: HttpLikeError): AppError | undefined {
  switch (err.type) {
    case 'entity.too.large':
      return Errors.tooLarge();
    case 'entity.parse.failed':
      return new AppError(400, 'INVALID_JSON', 'Malformed JSON');
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported encoding');
    default: {
      const status = Number(err.status ?? err.statusCode);
      if (status >= 400 && status < 500)
        return new AppError(status, 'BAD_REQUEST', 'Invalid request');
      return undefined;
    }
  }
}

/** Generic client errors; full details (incl. stack) only in server logs. */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const appErr =
    err instanceof AppError
      ? err
      : typeof err === 'object' && err !== null
        ? fromBodyParser(err)
        : undefined;

  if (!appErr) {
    req.log.error({ err }, 'unhandled error');
  } else if (appErr.status >= 500) {
    req.log.error({ code: appErr.code }, 'server error');
  }

  const out = appErr ?? new AppError(500, 'INTERNAL_ERROR', 'Internal server error');
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(out.status).json({
    error: { code: out.code, message: out.publicMessage, ...(out.extra ?? {}) },
    requestId: req.id,
  });
};

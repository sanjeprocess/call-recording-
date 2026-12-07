import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { Errors } from './errors.js';

export const EmptyBody = z.union([z.undefined(), z.object({}).strict()]);
export const EmptyParams = z.object({}).strict();
export const EmptyQuery = z.object({}).strict();

interface Schemas<B extends z.ZodType, P extends z.ZodType, Q extends z.ZodType> {
  body?: B;
  params?: P;
  query?: Q;
}

export interface Input<B extends z.ZodType, P extends z.ZodType, Q extends z.ZodType> {
  body: z.output<B>;
  params: z.output<P>;
  query: z.output<Q>;
}

function check<S extends z.ZodType>(schema: S, value: unknown, where: string): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    // Report field paths only; never echo submitted values.
    const fields = r.error.issues.map((i) => [where, ...i.path.map(String)].join('.'));
    throw Errors.validation([...new Set(fields)]);
  }
  return r.data;
}

/**
 * Wrap a handler with strict zod validation of body, params and query.
 * Omitted schemas default to "must be empty", so unknown fields are always rejected.
 */
export function handle<
  B extends z.ZodType = typeof EmptyBody,
  P extends z.ZodType = typeof EmptyParams,
  Q extends z.ZodType = typeof EmptyQuery,
>(
  schemas: Schemas<B, P, Q>,
  fn: (input: Input<B, P, Q>, req: Request, res: Response) => unknown,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = {
        body: check(schemas.body ?? EmptyBody, req.body, 'body'),
        params: check(schemas.params ?? EmptyParams, req.params, 'params'),
        query: check(schemas.query ?? EmptyQuery, req.query, 'query'),
      } as Input<B, P, Q>;
      await fn(input, req, res);
    } catch (err) {
      next(err);
    }
  };
}

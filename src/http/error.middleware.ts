import { NextFunction, Request, Response } from 'express';
import { HttpError, ValidationError } from '../utils/validation';

/** Bad input -> 400 with every problem listed; HttpError -> its status; malformed JSON -> 400; anything else -> 500. */
export function errorHandler(err: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ValidationError) {
    res.status(400).json({ success: false, message: 'Invalid request', errors: err.details });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'Request body is not valid JSON' });
    return;
  }
  if (err.type === 'entity.too.large') {
    res.status(413).json({ success: false, message: 'Request body is too large' });
    return;
  }

  console.error('[error]', err);
  res.status(500).json({ success: false, message: 'Internal server error' });
}

export function notFound(_req: Request, res: Response): void {
  res.status(404).json({ success: false, message: 'Not found' });
}

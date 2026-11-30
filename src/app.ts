import express, { Express } from 'express';
import morgan from 'morgan';
import { Container } from './container';
import { errorHandler, notFound } from './http/error.middleware';
import { createRoutes } from './http/routes';

export interface AppOptions {
  /** HTTP access log (off in tests). */
  accessLog?: boolean;
}

export function createApp(container: Container, options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  if (options.accessLog !== false) app.use(morgan('dev'));
  app.use(createRoutes(container));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

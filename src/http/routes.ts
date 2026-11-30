import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { CbmsDocumentType } from '../cbms/cbms.types';
import { Container } from '../container';
import { fiscalYearForBsDate, toBsDate } from '../utils/nepali-date';
import { buildOpenApiSpec, swaggerUiHtml } from './openapi';

/** Wraps sync or async handlers so thrown errors reach the error middleware. */
const route =
  (fn: (req: Request, res: Response) => unknown): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch(next);
  };

const wantsWait = (req: Request): boolean => ['1', 'true', 'yes'].includes(String(req.query.wait ?? '').toLowerCase());
const param = (req: Request, name: string): string => String(req.params[name]);

export function createRoutes(c: Container): Router {
  const router = Router();

  // ---- Public: health and docs ----------------------------------------------------------------------------

  router.get(
    '/health',
    route((_req, res) => {
      const todayBs = toBsDate(new Date());
      res.json({
        status: 'ok',
        cbmsBaseUrl: c.config.cbmsBaseUrl,
        sellerPan: c.config.credentials.seller_pan,
        worker: { running: c.worker.running, inFlight: c.worker.inFlightCount },
        sync: c.sync.summary(),
        today: { bsDate: todayBs, fiscalYear: fiscalYearForBsDate(todayBs) },
      });
    }),
  );

  router.get('/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });
  router.get('/docs', (_req, res) => {
    res.type('html').send(swaggerUiHtml('/openapi.json'));
  });

  // ---- API ---------------------------------------------------------------------------------------------------

  const api = Router();
  router.use('/api', api);

  const submit = (documentType: CbmsDocumentType) =>
    route(async (req, res) => {
      const result = c.sync.submit(documentType, req.body);
      if (wantsWait(req) && result.status !== 'already_synced') {
        await c.worker.runNow(result.log.id);
        res.status(200).json({ ...result, log: c.sync.get(result.log.id) });
        return;
      }
      res.status(result.status === 'already_synced' ? 200 : 202).json(result);
    });

  api.post('/sync/invoices', submit(CbmsDocumentType.INVOICE));
  api.post('/sync/credit-notes', submit(CbmsDocumentType.CREDIT_NOTE));
  api.post('/sync/invoices/preview', route((req, res) => res.json(c.sync.preview(CbmsDocumentType.INVOICE, req.body))));
  api.post('/sync/credit-notes/preview', route((req, res) => res.json(c.sync.preview(CbmsDocumentType.CREDIT_NOTE, req.body))));

  api.get('/sync/logs', route((req, res) => res.json(c.sync.list(req.query as Record<string, unknown>))));
  api.get('/sync/logs/:id', route((req, res) => res.json(c.sync.get(param(req, 'id')))));
  api.post(
    '/sync/logs/:id/retry',
    route(async (req, res) => {
      const log = c.sync.retry(param(req, 'id'));
      if (wantsWait(req)) await c.worker.runNow(log.id);
      res.status(wantsWait(req) ? 200 : 202).json(c.sync.get(log.id));
    }),
  );
  api.get('/sync/summary', route((_req, res) => res.json(c.sync.summary())));


  return router;
}

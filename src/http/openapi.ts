/**
 * OpenAPI 3.0 description of the HTTP API, served at /openapi.json and rendered by Swagger UI at /docs.
 * test/http.test.ts fails if a route exists in Express but is missing here, so keep them in step.
 */
import { CbmsDocumentType } from '../cbms/cbms.types';
import { SyncStatus } from '../sync/sync.types';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object, example?: unknown) => ({ 'application/json': { schema, ...(example ? { example } : {}) } });
const response = (description: string, schema?: object) => ({ description, ...(schema ? { content: json(schema) } : {}) });

const errors = {
  400: response('Invalid input. `errors` lists every problem.', ref('ValidationError')),
  404: response('Not found.', ref('Error')),
  409: response('Conflict: the document is already synced, or a post to IRD is in progress.', ref('Error')),
};

const amountProps = Object.fromEntries(
  [
    'taxable_sales_vat',
    'vat',
    'tax_exempted_sales',
    'export_sales',
    'excisable_amount',
    'excise',
    'taxable_sales_hst',
    'hst',
    'amount_for_esf',
    'esf',
  ].map((k) => [k, { type: 'number', minimum: 0, default: 0 }]),
);

const commonDocumentProps = {
  fiscal_year: { type: 'string', example: '2083.084', description: 'Optional; derived from the document date. "2083/84" is also accepted.' },
  buyer_pan: { type: 'string', nullable: true, pattern: '^\\d{9}$', description: '9-digit PAN. Omit or null for walk-in buyers.' },
  buyer_name: { type: 'string', maxLength: 200 },
  total_sales: { type: 'number', minimum: 0, example: 1130 },
  ...amountProps,
  approved_at: { type: 'string', format: 'date-time', description: 'When the document was issued. isrealtime is true only if it is sent within 5 minutes of this.' },
  isrealtime: { type: 'boolean', description: 'Override the computed isrealtime flag.' },
};

const waitParam = {
  name: 'wait',
  in: 'query',
  required: false,
  schema: { type: 'boolean' },
  description: 'Wait for the first attempt and return the updated log (200) instead of returning 202 at once.',
};

const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };

function submitOperation(kind: 'invoice' | 'credit note', schema: string, example: object) {
  return {
    tags: ['Sync'],
    summary: `Queue ${kind === 'invoice' ? 'an invoice' : 'a credit note'} for IRD`,
    description:
      kind === 'invoice'
        ? 'Validates the invoice, stores it as a PENDING sync log and lets the background worker post it to CBMS /api/bill with retries. Idempotent per (type, fiscal year, number): a SYNCED invoice is never sent again.'
        : 'Like invoices, posted to CBMS /api/billreturn. Waits while the referenced invoice is still PENDING, and fails if that invoice FAILED.',
    parameters: [waitParam],
    requestBody: { required: true, content: json(ref(schema), example) },
    responses: {
      200: response('Already synced, or (with wait=true) the log after the first attempt.', ref('SubmitResult')),
      202: response('Queued; poll GET /api/sync/logs/{id}.', ref('SubmitResult')),
      ...errors,
    },
  };
}

function previewOperation(kind: string, schema: string) {
  return {
    tags: ['Sync'],
    summary: `Preview the CBMS body for ${kind}`,
    description: 'Validates and shows the exact body CBMS would receive (without username/password). Nothing is stored or sent.',
    requestBody: { required: true, content: json(ref(schema)) },
    responses: { 200: response('The CBMS body.', ref('PreviewResult')), ...errors },
  };
}

export function buildOpenApiSpec(serverUrl?: string) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'nepal-ird-sync',
      version: '1.0.0',
      description:
        "Queue sales invoices and credit notes for Nepal IRD's Central Billing Monitoring System (CBMS). A background worker posts them with retries and backoff, holds credit notes until their invoice is synced, and records every attempt.",
      license: { name: 'MIT' },
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    tags: [
      { name: 'Sync', description: 'Queue documents and track their sync logs.' },
      { name: 'System', description: 'Health and documentation.' },
    ],
    paths: {
      '/api/sync/invoices': {
        post: submitOperation('invoice', 'InvoiceInput', {
          invoice_number: 'INV-001',
          buyer_name: 'Walk-in Customer',
          total_sales: 1130,
          taxable_sales_vat: 1000,
          vat: 130,
        }),
      },
      '/api/sync/credit-notes': {
        post: submitOperation('credit note', 'CreditNoteInput', {
          ref_invoice_number: 'INV-001',
          credit_note_number: 'CN-001',
          reason_for_return: 'Damaged goods',
          total_sales: 113,
          taxable_sales_vat: 100,
          vat: 13,
        }),
      },
      '/api/sync/invoices/preview': { post: previewOperation('an invoice', 'InvoiceInput') },
      '/api/sync/credit-notes/preview': { post: previewOperation('a credit note', 'CreditNoteInput') },
      '/api/sync/logs': {
        get: {
          tags: ['Sync'],
          summary: 'List sync logs (newest first)',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string', enum: Object.values(SyncStatus) } },
            { name: 'documentType', in: 'query', schema: { type: 'string', enum: Object.values(CbmsDocumentType) } },
            { name: 'documentNumber', in: 'query', schema: { type: 'string' } },
            { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: { 200: response('A page of sync logs.', ref('SyncLogPage')), 400: errors[400] },
        },
      },
      '/api/sync/logs/{id}': {
        get: {
          tags: ['Sync'],
          summary: 'Get one sync log with its attempt history',
          parameters: [idParam],
          responses: { 200: response('The sync log.', ref('SyncLog')), 404: errors[404] },
        },
      },
      '/api/sync/logs/{id}/retry': {
        post: {
          tags: ['Sync'],
          summary: 'Retry a PENDING or FAILED document now',
          description: 'Gives the log a fresh attempt budget and makes it due immediately.',
          parameters: [idParam, waitParam],
          responses: {
            200: response('With wait=true: the log after the attempt.', ref('SyncLog')),
            202: response('Queued.', ref('SyncLog')),
            ...errors,
          },
        },
      },
      '/api/sync/summary': {
        get: {
          tags: ['Sync'],
          summary: 'Count sync logs by document type and status',
          responses: { 200: response('Counts.', ref('SyncSummary')) },
        },
      },
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Health, configuration summary and sync counts',
          responses: { 200: response('OK.', ref('Health')) },
        },
      },
    },
    components: {
      schemas: {
        InvoiceInput: {
          type: 'object',
          required: ['invoice_number', 'total_sales'],
          properties: {
            invoice_number: { type: 'string', maxLength: 100 },
            invoice_date: { type: 'string', pattern: '^\\d{4}\\.\\d{2}\\.\\d{2}$', example: '2083.08.14', description: 'BS date. Default: today in Nepal.' },
            ...commonDocumentProps,
          },
        },
        CreditNoteInput: {
          type: 'object',
          required: ['ref_invoice_number', 'credit_note_number', 'reason_for_return', 'total_sales'],
          properties: {
            ref_invoice_number: { type: 'string', maxLength: 100, description: 'invoice_number of the invoice being reversed.' },
            credit_note_number: { type: 'string', maxLength: 100 },
            credit_note_date: { type: 'string', pattern: '^\\d{4}\\.\\d{2}\\.\\d{2}$', description: 'BS date. Default: today in Nepal.' },
            reason_for_return: { type: 'string', maxLength: 500 },
            ...commonDocumentProps,
          },
        },
        SyncAttempt: {
          type: 'object',
          properties: {
            at: { type: 'string', format: 'date-time' },
            phase: { type: 'string', enum: ['connect', 'response', 'network', 'http', 'cbms'] },
            httpStatus: { type: 'integer' },
            responseCode: { type: 'integer', nullable: true },
            durationMs: { type: 'integer' },
            outcome: ref('Outcome'),
            message: { type: 'string' },
          },
        },
        Outcome: {
          type: 'string',
          enum: ['SYNCED', 'ALREADY_EXISTS', 'REF_BILL_MISSING', 'REJECTED', 'RETRYABLE_ERROR', 'MISCONFIGURED'],
          description:
            'SYNCED: CBMS 200. ALREADY_EXISTS: 101 on /api/bill (success). REF_BILL_MISSING: 101/105 on /api/billreturn. REJECTED: 100/104. RETRYABLE_ERROR: 102/103, 5xx, timeouts. MISCONFIGURED: 400/404/405/415 without a code.',
        },
        SyncLog: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            documentType: { type: 'string', enum: Object.values(CbmsDocumentType) },
            documentNumber: { type: 'string' },
            fiscalYear: { type: 'string' },
            refInvoiceNumber: { type: 'string', nullable: true },
            status: { type: 'string', enum: Object.values(SyncStatus) },
            outcome: { allOf: [ref('Outcome')], nullable: true },
            attempts: { type: 'integer' },
            nextAttemptAt: { type: 'string', format: 'date-time', nullable: true },
            isRealtime: { type: 'boolean', nullable: true },
            document: { type: 'object', description: 'The validated document (no IRD login).' },
            requestPayload: { type: 'object', nullable: true, description: 'Last body sent to CBMS, without username/password.' },
            responseCode: { type: 'integer', nullable: true },
            responseBody: { type: 'string', nullable: true },
            lastError: { type: 'string', nullable: true },
            warnings: { type: 'array', items: { type: 'string' } },
            history: { type: 'array', items: ref('SyncAttempt'), description: 'Last 20 attempts.' },
            approvedAt: { type: 'string', format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            syncedAt: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        SubmitResult: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['queued', 'requeued', 'already_synced'] },
            log: ref('SyncLog'),
            warnings: { type: 'array', items: { type: 'string' }, description: 'Non-blocking checks, e.g. VAT not 13%.' },
          },
        },
        PreviewResult: {
          type: 'object',
          properties: {
            path: { type: 'string', example: '/api/bill' },
            payload: { type: 'object', description: 'Exact CBMS body without username/password.' },
            warnings: { type: 'array', items: { type: 'string' } },
          },
        },
        SyncLogPage: {
          type: 'object',
          properties: {
            data: { type: 'array', items: ref('SyncLog') },
            pagination: {
              type: 'object',
              properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } },
            },
          },
        },
        StatusCounts: {
          type: 'object',
          properties: Object.fromEntries(Object.values(SyncStatus).map((s) => [s, { type: 'integer' }])),
        },
        SyncSummary: {
          type: 'object',
          properties: { INVOICE: ref('StatusCounts'), CREDIT_NOTE: ref('StatusCounts'), total: { type: 'integer' } },
        },
        Health: {
          type: 'object',
          properties: {
            status: { type: 'string', example: 'ok' },
            cbmsBaseUrl: { type: 'string' },
            sellerPan: { type: 'string', description: 'PAN/VAT number documents are posted under.' },
            worker: { type: 'object', properties: { running: { type: 'boolean' }, inFlight: { type: 'integer' } } },
            sync: ref('SyncSummary'),
            today: { type: 'object', properties: { bsDate: { type: 'string' }, fiscalYear: { type: 'string' } } },
          },
        },
        Error: { type: 'object', properties: { success: { type: 'boolean', example: false }, message: { type: 'string' } } },
        ValidationError: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            message: { type: 'string', example: 'Invalid request' },
            errors: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  };
}

/** Swagger UI page. Assets come from a pinned swagger-ui-dist release on jsDelivr; no npm dependency needed. */
export function swaggerUiHtml(specUrl: string): string {
  const version = '5.17.14';
  const cdn = `https://cdn.jsdelivr.net/npm/swagger-ui-dist@${version}`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>nepal-ird-sync API</title>
  <link rel="stylesheet" href="${cdn}/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${cdn}/swagger-ui-bundle.js" crossorigin></script>
  <script>
    window.ui = SwaggerUIBundle({ url: ${JSON.stringify(specUrl)}, dom_id: '#swagger-ui', persistAuthorization: true, tryItOutEnabled: true });
  </script>
</body>
</html>`;
}

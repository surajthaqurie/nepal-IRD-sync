import { randomUUID } from 'node:crypto';
import { CBMS } from '../cbms/cbms.constants';
import { CREDENTIAL_FIELDS, CreditNoteDocument, parseDocument, stripCredentials, toCbmsPayload } from '../cbms/cbms.document';
import { CbmsCredentials, CbmsDocumentType } from '../cbms/cbms.types';
import { Body, FieldReader, HttpError, ValidationError } from '../utils/validation';
import { SyncLogRepository } from './sync-log.repository';
import { Clock, SyncWorker } from './sync.worker';
import { Page, SyncLog, SyncLogQuery, SyncStatus, SyncSummary } from './sync.types';

export type SubmitStatus = 'queued' | 'requeued' | 'already_synced';

export interface SubmitResult {
  status: SubmitStatus;
  log: SyncLog;
  warnings: string[];
}

export interface PreviewResult {
  /** CBMS path the document would be posted to. */
  path: string;
  /** Exact body CBMS would receive, without username/password. */
  payload: Record<string, unknown>;
  warnings: string[];
}

export interface SyncServiceOptions {
  credentials: CbmsCredentials;
  realtimeWindowMs: number;
}

const MAX_PAGE_SIZE = 100;

/**
 * The queued workflow: accept a document, record it as a PENDING sync log, and let SyncWorker post it.
 * Submitting is idempotent per (type, fiscal year, number): a SYNCED document is never sent again, and a
 * PENDING/FAILED one is updated with the new body and queued again.
 */
export class SyncService {
  constructor(
    private readonly repo: SyncLogRepository,
    private readonly worker: SyncWorker,
    private readonly options: SyncServiceOptions,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** Validates a document and shows the exact CBMS body it would produce now. Nothing is stored or sent. */
  preview(documentType: CbmsDocumentType, body: Body): PreviewResult {
    const now = this.clock();
    rejectCredentials(body);
    const { document, warnings } = parseDocument(documentType, body, now);
    const payload = toCbmsPayload(documentType, document, this.options.credentials, { sentAt: now, realtimeWindowMs: this.options.realtimeWindowMs });
    return { path: CBMS.PATH[documentType], payload: stripCredentials(payload), warnings };
  }

  submit(documentType: CbmsDocumentType, body: Body): SubmitResult {
    const now = this.clock();
    rejectCredentials(body);
    const { documentNumber, document, warnings } = parseDocument(documentType, body, now);

    const existing = this.repo.findByDocument(documentType, document.fiscal_year, documentNumber);
    if (existing?.status === SyncStatus.SYNCED) return { status: 'already_synced', log: existing, warnings };
    if (existing && this.worker.isInFlight(existing.id)) {
      throw new HttpError(409, 'This document is being sent to IRD right now; submit again in a few seconds.');
    }

    const fields = {
      document,
      warnings,
      refInvoiceNumber: documentType === CbmsDocumentType.CREDIT_NOTE ? (document as CreditNoteDocument).ref_invoice_number : null,
      status: SyncStatus.PENDING,
      attempts: 0,
      nextAttemptAt: now.toISOString(),
      lastError: null,
      approvedAt: document.approved_at ?? existing?.approvedAt ?? now.toISOString(),
      updatedAt: now.toISOString(),
    };

    const log = existing
      ? this.repo.update(existing.id, fields)!
      : this.repo.insert({
          id: randomUUID(),
          documentType,
          documentNumber,
          fiscalYear: document.fiscal_year,
          outcome: null,
          isRealtime: null,
          requestPayload: null,
          responseCode: null,
          responseBody: null,
          history: [],
          createdAt: now.toISOString(),
          syncedAt: null,
          ...fields,
        });

    this.worker.kick();
    return { status: existing ? 'requeued' : 'queued', log, warnings };
  }

  get(id: string): SyncLog {
    const log = this.repo.get(id);
    if (!log) throw new HttpError(404, 'Sync log not found.');
    return log;
  }

  list(params: Record<string, unknown>): Page<SyncLog> {
    return this.repo.list(parseQuery(params));
  }

  summary(): SyncSummary {
    return this.repo.summary();
  }

  /** Manual retry of a PENDING or FAILED log: fresh attempt budget, due now. */
  retry(id: string): SyncLog {
    const log = this.get(id);
    if (log.status === SyncStatus.SYNCED) throw new HttpError(409, 'This document is already synced with IRD.');
    if (this.worker.isInFlight(id)) throw new HttpError(409, 'This document is being sent to IRD right now.');

    const now = this.clock().toISOString();
    const updated = this.repo.update(id, { status: SyncStatus.PENDING, attempts: 0, nextAttemptAt: now, lastError: null, updatedAt: now })!;
    this.worker.kick();
    return updated;
  }
}

/** The IRD login comes from the server's configuration only; never from a request. */
function rejectCredentials(body: Body): void {
  const r = new FieldReader(body ?? {});
  const sent = CREDENTIAL_FIELDS.filter((f) => r.has(f));
  if (sent.length) {
    throw new ValidationError([`${sent.join(', ')} not accepted: the IRD login is configured on the server (IRD_USERNAME, IRD_PASSWORD, IRD_SELLER_PAN)`]);
  }
}

function parseQuery(params: Record<string, unknown>): SyncLogQuery {
  const r = new FieldReader(params ?? {});
  const status = r.string('status')?.toUpperCase();
  const documentType = r.string('documentType')?.toUpperCase();
  const page = Number(r.string('page') ?? 1);
  const limit = Number(r.string('limit') ?? 20);

  if (status && !Object.values(SyncStatus).includes(status as SyncStatus)) r.fail(`status must be one of ${Object.values(SyncStatus).join(', ')}`);
  if (documentType && !Object.values(CbmsDocumentType).includes(documentType as CbmsDocumentType)) {
    r.fail(`documentType must be one of ${Object.values(CbmsDocumentType).join(', ')}`);
  }
  if (!Number.isInteger(page) || page < 1) r.fail('page must be a positive integer');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) r.fail(`limit must be an integer from 1 to ${MAX_PAGE_SIZE}`);
  r.throwIfInvalid();

  return {
    status: status as SyncStatus | undefined,
    documentType: documentType as CbmsDocumentType | undefined,
    documentNumber: r.string('documentNumber'),
    page,
    limit,
  };
}

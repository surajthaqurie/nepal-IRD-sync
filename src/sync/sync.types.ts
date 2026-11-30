import type { CbmsDocument } from '../cbms/cbms.document';
import type { CbmsAttemptPhase, CbmsDocumentType, CbmsOutcome } from '../cbms/cbms.types';

export enum SyncStatus {
  /** Waiting for its first attempt or for a retry (see nextAttemptAt). */
  PENDING = 'PENDING',
  /** CBMS has the document (200, or 101 for an invoice). Terminal. */
  SYNCED = 'SYNCED',
  /** Permanent rejection, or retries exhausted. Terminal until retried manually. */
  FAILED = 'FAILED',
}

/** One HTTP attempt, kept for debugging (last MAX_HISTORY only). */
export interface SyncAttempt {
  at: string;
  phase: CbmsAttemptPhase;
  httpStatus: number;
  responseCode: number | null;
  durationMs: number;
  outcome: CbmsOutcome;
  message: string;
}

/** One document's journey to CBMS. Unique per (documentType, fiscalYear, documentNumber). */
export interface SyncLog {
  id: string;
  documentType: CbmsDocumentType;
  documentNumber: string;
  fiscalYear: string;
  /** Credit notes only: the invoice they reverse. */
  refInvoiceNumber: string | null;
  status: SyncStatus;
  outcome: CbmsOutcome | null;
  /** Attempts in the current run; reset by a manual retry or a re-submit. */
  attempts: number;
  nextAttemptAt: string | null;
  isRealtime: boolean | null;
  /** The validated document, without the IRD login. */
  document: CbmsDocument;
  /** The last body sent to CBMS, without username/password. */
  requestPayload: Record<string, unknown> | null;
  responseCode: number | null;
  responseBody: string | null;
  lastError: string | null;
  warnings: string[];
  history: SyncAttempt[];
  /** When the document was issued; isrealtime is computed against this. */
  approvedAt: string;
  createdAt: string;
  updatedAt: string;
  syncedAt: string | null;
}

export interface SyncLogQuery {
  status?: SyncStatus;
  documentType?: CbmsDocumentType;
  documentNumber?: string;
  page: number;
  limit: number;
}

export interface Page<T> {
  data: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export type SyncSummary = Record<CbmsDocumentType, Record<SyncStatus, number>> & { total: number };

export const MAX_HISTORY = 20;

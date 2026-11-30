/**
 * Request/response shapes for Nepal IRD CBMS, per IRD's "Central Billing Monitoring System API Documentation"
 * (https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/).
 *
 * Field names follow CBMS's BillViewModel / BillReturnViewModel exactly, including the mixed casing
 * (`isrealtime`, `datetimeClient`). Do not "fix" them to snake_case.
 */

export enum CbmsDocumentType {
  INVOICE = 'INVOICE',
  CREDIT_NOTE = 'CREDIT_NOTE',
}

/**
 * Numeric codes CBMS returns (usually as a bare number body, e.g. `200`).
 * Code 101 means opposite things on the two endpoints:
 *   /api/bill       -> 101 "bill already exists"   (success: it is already on CBMS)
 *   /api/billreturn -> 101 "bill does not exist"   (failure: same meaning as 105)
 * Always branch on the document type before interpreting 101.
 */
export enum CbmsResponseCode {
  SUCCESS = 200,
  INVALID_CREDENTIALS = 100,
  BILL_ALREADY_EXISTS = 101,
  SAVE_EXCEPTION = 102,
  UNKNOWN_EXCEPTION = 103,
  INVALID_MODEL = 104,
  REF_BILL_NOT_FOUND = 105,
}

export interface CbmsCredentials {
  username: string;
  password: string;
  seller_pan: string;
}

export interface CbmsAmountFields {
  total_sales: number;
  taxable_sales_vat: number;
  vat: number;
  excisable_amount: number;
  excise: number;
  taxable_sales_hst: number;
  hst: number;
  amount_for_esf: number;
  esf: number;
  export_sales: number;
  tax_exempted_sales: number;
}

/** POST /api/bill */
export interface CbmsBillPayload extends CbmsCredentials, CbmsAmountFields {
  /** 9-digit PAN, or null for walk-in buyers. CBMS binds this as Nullable<Decimal>, so "" is rejected. */
  buyer_pan: string | null;
  buyer_name: string;
  /** "2083.084" */
  fiscal_year: string;
  invoice_number: string;
  /** BS date "YYYY.MM.DD" */
  invoice_date: string;
  isrealtime: boolean;
  /** Nepal wall-clock time at send, "YYYY-MM-DDTHH:mm:ss" (no offset) */
  datetimeClient: string;
}

/** POST /api/billreturn */
export interface CbmsBillReturnPayload extends Omit<CbmsBillPayload, 'invoice_number' | 'invoice_date'> {
  /** invoice_number of the original bill, which must already be on CBMS */
  ref_invoice_number: string;
  credit_note_number: string;
  /** BS date "YYYY.MM.DD" */
  credit_note_date: string;
  reason_for_return: string;
}

export type CbmsPayload = CbmsBillPayload | CbmsBillReturnPayload;

/** How far a request got: no TCP connect | connected, no answer | refused/reset | non-2xx | CBMS code received */
export type CbmsAttemptPhase = 'connect' | 'response' | 'network' | 'http' | 'cbms';

/** Raw result of one HTTP attempt. Never thrown; always returned. */
export interface CbmsTransportResult {
  httpStatus: number;
  responseCode: number | null;
  responseBody: string;
  phase: CbmsAttemptPhase;
  durationMs: number;
  errorCode: string | null;
}

export type CbmsOutcome =
  /** 200 */
  | 'SYNCED'
  /** 101 on /api/bill: already on CBMS (treated as success) */
  | 'ALREADY_EXISTS'
  /** 101/105 on /api/billreturn: the referenced invoice is not on CBMS yet */
  | 'REF_BILL_MISSING'
  /** 100/104: fix credentials or payload; retrying the same request will not help */
  | 'REJECTED'
  /** 102/103/unknown code, 5xx, timeouts, network errors: safe to retry later */
  | 'RETRYABLE_ERROR'
  /** 400/404/405/415 without a CBMS code: the URL or request format is wrong */
  | 'MISCONFIGURED';

export interface CbmsInterpretation {
  outcome: CbmsOutcome;
  success: boolean;
  retryable: boolean;
  message: string;
}


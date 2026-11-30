import { Body, FieldReader } from '../utils/validation';
import { fiscalYearForBsDate, isValidBsDate, normalizeFiscalYear, toBsDate, toNepalClientDateTime } from '../utils/nepali-date';
import { CBMS } from './cbms.constants';
import { CbmsAmountFields, CbmsBillPayload, CbmsBillReturnPayload, CbmsCredentials, CbmsDocumentType, CbmsPayload } from './cbms.types';

/** Document fields common to invoices and credit notes — everything CBMS needs except the login and send time. */
export interface CbmsDocumentCommon extends CbmsAmountFields {
  buyer_pan: string | null;
  buyer_name: string;
  fiscal_year: string;
  /** Explicit override; otherwise computed from approved_at at send time. */
  isrealtime?: boolean;
  /** ISO date-time the document was approved/issued; drives isrealtime. */
  approved_at?: string;
}

export interface InvoiceDocument extends CbmsDocumentCommon {
  invoice_number: string;
  invoice_date: string;
}

export interface CreditNoteDocument extends CbmsDocumentCommon {
  ref_invoice_number: string;
  credit_note_number: string;
  credit_note_date: string;
  reason_for_return: string;
}

export type CbmsDocument = InvoiceDocument | CreditNoteDocument;

export interface ParsedDocument {
  documentType: CbmsDocumentType;
  documentNumber: string;
  document: CbmsDocument;
  warnings: string[];
}

export const CREDENTIAL_FIELDS = ['username', 'password', 'seller_pan'] as const;

/**
 * Validates a request body and normalises it into a CBMS document. Collects every problem and throws one
 * ValidationError. Defaults: document date = today (BS, Nepal), fiscal year = derived from the document date.
 * Unknown fields are ignored.
 */
export function parseDocument(documentType: CbmsDocumentType, body: Body, now = new Date()): ParsedDocument {
  const r = new FieldReader(body ?? {});
  const warnings: string[] = [];

  if (documentType === CbmsDocumentType.INVOICE) {
    const invoiceNumber = r.string('invoice_number', { required: true, max: 100 });
    const invoiceDate = readBsDate(r, 'invoice_date', now);
    const common = readCommon(r, invoiceDate, warnings);
    r.throwIfInvalid();
    const document: InvoiceDocument = { ...common, invoice_number: invoiceNumber!, invoice_date: invoiceDate! };
    return { documentType, documentNumber: document.invoice_number, document, warnings };
  }

  const refInvoiceNumber = r.string('ref_invoice_number', { required: true, max: 100 });
  const creditNoteNumber = r.string('credit_note_number', { required: true, max: 100 });
  const creditNoteDate = readBsDate(r, 'credit_note_date', now);
  const reason = r.string('reason_for_return', { required: true, max: 500 });
  const common = readCommon(r, creditNoteDate, warnings);
  r.throwIfInvalid();
  const document: CreditNoteDocument = {
    ...common,
    ref_invoice_number: refInvoiceNumber!,
    credit_note_number: creditNoteNumber!,
    credit_note_date: creditNoteDate!,
    reason_for_return: reason!,
  };
  return { documentType, documentNumber: document.credit_note_number, document, warnings };
}

export interface PayloadOptions {
  sentAt: Date;
  /** Used for isrealtime when the document has no approved_at (e.g. when it was queued). */
  defaultApprovedAt?: Date;
  realtimeWindowMs: number;
}

/** Builds the exact CBMS request body. `datetimeClient` and `isrealtime` are computed at send time. */
export function toCbmsPayload(
  documentType: CbmsDocumentType,
  document: CbmsDocument,
  credentials: CbmsCredentials,
  options: PayloadOptions,
): CbmsPayload {
  const { isrealtime, approved_at, ...fields } = document;
  const approvedAt = approved_at ? new Date(approved_at) : options.defaultApprovedAt;
  const realtime = isrealtime ?? (approvedAt ? options.sentAt.getTime() - approvedAt.getTime() <= options.realtimeWindowMs : true);

  const base = {
    username: credentials.username,
    password: credentials.password,
    seller_pan: credentials.seller_pan,
    isrealtime: realtime,
    datetimeClient: toNepalClientDateTime(options.sentAt),
  };

  if (documentType === CbmsDocumentType.INVOICE) {
    const d = fields as Omit<InvoiceDocument, 'isrealtime' | 'approved_at'>;
    const payload: CbmsBillPayload = { ...base, ...pickCommon(d), invoice_number: d.invoice_number, invoice_date: d.invoice_date };
    return payload;
  }
  const d = fields as Omit<CreditNoteDocument, 'isrealtime' | 'approved_at'>;
  const payload: CbmsBillReturnPayload = {
    ...base,
    ...pickCommon(d),
    ref_invoice_number: d.ref_invoice_number,
    credit_note_number: d.credit_note_number,
    credit_note_date: d.credit_note_date,
    reason_for_return: d.reason_for_return,
  };
  return payload;
}

/** Safe copy of a payload for logs, storage and API responses. */
export function stripCredentials(payload: CbmsPayload): Record<string, unknown> {
  const { username: _username, password: _password, ...rest } = payload;
  return rest;
}

// ------------------------------------------------------------------ helpers

function pickCommon(d: CbmsAmountFields & { buyer_pan: string | null; buyer_name: string; fiscal_year: string }) {
  return {
    buyer_pan: d.buyer_pan,
    buyer_name: d.buyer_name,
    fiscal_year: d.fiscal_year,
    total_sales: d.total_sales,
    taxable_sales_vat: d.taxable_sales_vat,
    vat: d.vat,
    excisable_amount: d.excisable_amount,
    excise: d.excise,
    taxable_sales_hst: d.taxable_sales_hst,
    hst: d.hst,
    amount_for_esf: d.amount_for_esf,
    esf: d.esf,
    export_sales: d.export_sales,
    tax_exempted_sales: d.tax_exempted_sales,
  };
}

function readBsDate(r: FieldReader, field: string, now: Date): string | undefined {
  const value = r.string(field);
  if (value === undefined) return toBsDate(now);
  if (!isValidBsDate(value)) {
    r.fail(`${field} must be a valid BS date in YYYY.MM.DD format (e.g. ${toBsDate(now)})`);
    return undefined;
  }
  return value;
}

function readCommon(r: FieldReader, bsDate: string | undefined, warnings: string[]): CbmsDocumentCommon {
  // CBMS binds buyer_pan as Nullable<Decimal>: an empty string fails to parse, so a walk-in buyer must be null.
  const buyerPanRaw = r.string('buyer_pan');
  let buyerPan: string | null = null;
  if (buyerPanRaw !== undefined) {
    if (/^\d{9}$/.test(buyerPanRaw)) buyerPan = buyerPanRaw;
    else r.fail('buyer_pan must be a 9-digit PAN, or null/omitted for walk-in buyers');
  }

  let fiscalYear = '';
  const fiscalYearRaw = r.string('fiscal_year');
  if (fiscalYearRaw !== undefined) {
    const normalized = normalizeFiscalYear(fiscalYearRaw);
    if (normalized) fiscalYear = normalized;
    else r.fail('fiscal_year must look like 2083.084 (or 2083/84)');
  } else if (bsDate) {
    fiscalYear = fiscalYearForBsDate(bsDate);
  }
  if (fiscalYear && bsDate && fiscalYearForBsDate(bsDate) !== fiscalYear) {
    warnings.push(`fiscal_year ${fiscalYear} does not contain the document date ${bsDate} (expected ${fiscalYearForBsDate(bsDate)}).`);
  }

  const amounts: CbmsAmountFields = {
    total_sales: r.amount('total_sales', { required: true }),
    taxable_sales_vat: r.amount('taxable_sales_vat'),
    vat: r.amount('vat'),
    excisable_amount: r.amount('excisable_amount'),
    excise: r.amount('excise'),
    taxable_sales_hst: r.amount('taxable_sales_hst'),
    hst: r.amount('hst'),
    amount_for_esf: r.amount('amount_for_esf'),
    esf: r.amount('esf'),
    export_sales: r.amount('export_sales'),
    tax_exempted_sales: r.amount('tax_exempted_sales'),
  };
  warnings.push(...amountWarnings(amounts));

  const isrealtime = r.boolean('isrealtime');
  const approvedAt = r.date('approved_at');

  return {
    buyer_pan: buyerPan,
    buyer_name: r.string('buyer_name', { max: 200 }) ?? '',
    fiscal_year: fiscalYear,
    ...amounts,
    ...(isrealtime !== undefined ? { isrealtime } : {}),
    ...(approvedAt ? { approved_at: approvedAt.toISOString() } : {}),
  };
}

/** Non-blocking sanity checks; CBMS is the authority, but these catch the usual rounding/VAT mistakes early. */
function amountWarnings(a: CbmsAmountFields): string[] {
  const warnings: string[] = [];
  const expectedVat = Math.round(a.taxable_sales_vat * CBMS.VAT_RATE * 100) / 100;
  if (Math.abs(expectedVat - a.vat) > 0.05) {
    warnings.push(`vat ${a.vat} is not 13% of taxable_sales_vat ${a.taxable_sales_vat} (expected ~${expectedVat}).`);
  }
  if (!a.excise && !a.hst && !a.esf) {
    const parts = a.taxable_sales_vat + a.vat + a.tax_exempted_sales + a.export_sales;
    if (Math.abs(parts - a.total_sales) > 0.05) {
      warnings.push(`total_sales ${a.total_sales} != taxable_sales_vat + vat + tax_exempted_sales + export_sales (${Math.round(parts * 100) / 100}).`);
    }
  }
  return warnings;
}

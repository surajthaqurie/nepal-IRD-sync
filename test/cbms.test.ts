import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CbmsClient, parseResponseCode } from '../src/cbms/cbms.client';
import { parseDocument, stripCredentials, toCbmsPayload } from '../src/cbms/cbms.document';
import { interpretCbmsResult } from '../src/cbms/cbms.outcome';
import { CbmsDocumentType, CbmsTransportResult } from '../src/cbms/cbms.types';
import { fiscalYearForBsDate, isValidBsDate, normalizeFiscalYear, toBsDate, toNepalClientDateTime } from '../src/utils/nepali-date';
import { ValidationError } from '../src/utils/validation';
import { FakeCbms, startFakeCbms } from '../tools/fake-cbms';
import { creditNoteBody, invoiceBody } from './helpers';

const creds = { username: 'Test_CBMS', password: 'test@321', seller_pan: '999999999' };

describe('nepali-date', () => {
  it('converts AD to BS for the Nepal calendar day and derives the fiscal year (starts Shrawan 1)', () => {
    assert.equal(toBsDate(new Date('2026-11-30T06:00:00Z')), '2083.08.14');
    // 20:00 UTC is already 01:45 the next day in Nepal.
    assert.equal(toBsDate(new Date('2026-11-30T20:00:00Z')), '2083.08.15');
    assert.equal(fiscalYearForBsDate('2083.08.14'), '2083.084');
    assert.equal(fiscalYearForBsDate('2083.03.32'), '2082.083');
    assert.equal(fiscalYearForBsDate('2083.04.01'), '2083.084');
    assert.equal(fiscalYearForBsDate('2099.12.30'), '2099.100');
  });

  it('normalizes fiscal year formats and validates BS dates', () => {
    assert.equal(normalizeFiscalYear('2083/84'), '2083.084');
    assert.equal(normalizeFiscalYear('2083.084'), '2083.084');
    assert.equal(normalizeFiscalYear('2083.2084'), '2083.084');
    assert.equal(normalizeFiscalYear('2083/85'), null);
    assert.equal(isValidBsDate('2083.08.14'), true);
    assert.equal(isValidBsDate('2083.13.01'), false);
    assert.equal(isValidBsDate('2083-08-14'), false);
  });

  it('formats datetimeClient as Nepal wall-clock time', () => {
    assert.equal(toNepalClientDateTime(new Date('2026-11-30T06:00:00Z')), '2026-11-30T11:45:00');
  });
});

describe('document parsing and payload', () => {
  const now = new Date('2026-11-30T06:00:00Z');

  it('builds a CBMS BillViewModel: null buyer_pan, derived fiscal year, no legacy fields', () => {
    const { document, warnings } = parseDocument(CbmsDocumentType.INVOICE, invoiceBody('INV-1'), now);
    const payload = toCbmsPayload(CbmsDocumentType.INVOICE, document, creds, { sentAt: now, realtimeWindowMs: 300_000 });
    assert.equal(payload.buyer_pan, null);
    assert.equal(payload.fiscal_year, '2083.084');
    assert.equal(payload.isrealtime, true);
    assert.equal(payload.datetimeClient, '2026-11-30T11:45:00');
    assert.deepEqual(warnings, []);
    for (const stale of ['unique_id', 'bill_type', 'payment_method', 'datetime_client', 'non_taxable_sales', 'approved_at']) {
      assert.ok(!(stale in payload), `${stale} must not be sent`);
    }
  });

  it('defaults the document date to today in Nepal', () => {
    const { document } = parseDocument(CbmsDocumentType.INVOICE, { invoice_number: 'X', total_sales: 0 }, now);
    assert.equal((document as { invoice_date: string }).invoice_date, '2083.08.14');
  });

  it('computes isrealtime from approved_at at send time', () => {
    const { document } = parseDocument(CbmsDocumentType.INVOICE, invoiceBody('INV-1', { approved_at: '2026-11-30T05:00:00Z' }), now);
    const payload = toCbmsPayload(CbmsDocumentType.INVOICE, document, creds, { sentAt: now, realtimeWindowMs: 300_000 });
    assert.equal(payload.isrealtime, false);
  });

  it('builds a BillReturnViewModel', () => {
    const { document } = parseDocument(CbmsDocumentType.CREDIT_NOTE, creditNoteBody('INV-1', 'CN-1'), now);
    const payload = toCbmsPayload(CbmsDocumentType.CREDIT_NOTE, document, creds, { sentAt: now, realtimeWindowMs: 300_000 });
    assert.equal((payload as { ref_invoice_number: string }).ref_invoice_number, 'INV-1');
    assert.ok(!('invoice_number' in payload));
    assert.ok(!('password' in stripCredentials(payload)));
  });

  it('collects every validation error', () => {
    assert.throws(
      () => parseDocument(CbmsDocumentType.INVOICE, { invoice_date: '2083-08-14', total_sales: 'abc', buyer_pan: '12' }, now),
      (err: unknown) => err instanceof ValidationError && err.details.length >= 4,
    );
  });

  it('warns when VAT is not 13%', () => {
    const { warnings } = parseDocument(CbmsDocumentType.INVOICE, invoiceBody('INV-1', { vat: 100, total_sales: 1100 }), now);
    assert.ok(warnings.some((w) => w.includes('13%')));
  });
});

describe('CBMS outcome rules', () => {
  const at = (responseCode: number | null, extra: Partial<CbmsTransportResult> = {}): CbmsTransportResult => ({
    httpStatus: 200,
    responseCode,
    responseBody: String(responseCode),
    phase: responseCode === null ? 'http' : 'cbms',
    durationMs: 1,
    errorCode: null,
    ...extra,
  });
  const { INVOICE, CREDIT_NOTE } = CbmsDocumentType;

  it('interprets 101 by document type', () => {
    assert.equal(interpretCbmsResult(INVOICE, at(101)).outcome, 'ALREADY_EXISTS');
    assert.equal(interpretCbmsResult(INVOICE, at(101)).success, true);
    assert.equal(interpretCbmsResult(CREDIT_NOTE, at(101)).outcome, 'REF_BILL_MISSING');
    assert.equal(interpretCbmsResult(CREDIT_NOTE, at(105)).retryable, true);
  });

  it('treats 100/104 and 4xx as permanent, everything else as retryable', () => {
    assert.equal(interpretCbmsResult(INVOICE, at(100)).outcome, 'REJECTED');
    assert.equal(interpretCbmsResult(INVOICE, at(104)).retryable, false);
    assert.equal(interpretCbmsResult(INVOICE, at(102)).outcome, 'RETRYABLE_ERROR');
    assert.equal(interpretCbmsResult(INVOICE, at(999)).retryable, true);
    assert.equal(interpretCbmsResult(INVOICE, at(null, { httpStatus: 404 })).outcome, 'MISCONFIGURED');
    assert.equal(interpretCbmsResult(INVOICE, at(null, { httpStatus: 502 })).outcome, 'RETRYABLE_ERROR');
    assert.equal(interpretCbmsResult(INVOICE, at(null, { phase: 'connect', httpStatus: 0 })).retryable, true);
  });

  it('parses bare, quoted and object response codes', () => {
    assert.equal(parseResponseCode('200', 200), 200);
    assert.equal(parseResponseCode('"101"', 200), 101);
    assert.equal(parseResponseCode('{"code":104}', 200), 104);
    assert.equal(parseResponseCode('200', 500), null);
    assert.equal(parseResponseCode('<html>', 200), null);
  });
});

describe('CbmsClient transport phases', () => {
  let fake: FakeCbms;
  let client: CbmsClient;
  const payload = toCbmsPayload(CbmsDocumentType.INVOICE, parseDocument(CbmsDocumentType.INVOICE, invoiceBody('T-1')).document, creds, {
    sentAt: new Date(),
    realtimeWindowMs: 300_000,
  });

  before(async () => {
    fake = await startFakeCbms();
    client = new CbmsClient({ baseUrl: fake.url, connectTimeoutMs: 1000, responseTimeoutMs: 300, log: false });
  });
  after(() => fake.close());

  it('reads the CBMS code', async () => {
    const r = await client.post('/api/bill', payload);
    assert.equal(r.phase, 'cbms');
    assert.equal(r.responseCode, 200);
  });

  it('reports a slow answer as a response-phase timeout', async () => {
    fake.enqueue({ body: '200', delayMs: 800 });
    const r = await client.post('/api/bill', payload);
    assert.equal(r.phase, 'response');
    assert.equal(r.errorCode, 'ERESPONSE_TIMEOUT');
  });

  it('reports a non-2xx answer without a code as an http-phase result', async () => {
    fake.enqueue({ status: 500, body: 'oops' });
    const r = await client.post('/api/bill', payload);
    assert.equal(r.phase, 'http');
    assert.equal(r.httpStatus, 500);
  });

  it('reports a refused connection as a network-phase error', async () => {
    const dead = new CbmsClient({ baseUrl: 'http://127.0.0.1:1', connectTimeoutMs: 1000, responseTimeoutMs: 1000, log: false });
    const r = await dead.post('/api/bill', payload);
    assert.equal(r.phase, 'network');
  });
});

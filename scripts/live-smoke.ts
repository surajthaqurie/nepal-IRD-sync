/**
 * Live smoke test against the CBMS host in IRD_CBMS_BASE_URL (default: IRD's test server https://cbapi.ird.gov.np).
 *
 *   npm run test:live
 *
 * Uses the IRD login from .env (IRD_USERNAME / IRD_PASSWORD / IRD_SELLER_PAN) and sends real requests:
 *   1. POST /api/bill        new invoice              -> expect 200
 *   2. POST /api/bill        same invoice again       -> expect 101 (already exists = success for bills)
 *   3. POST /api/billreturn  credit note for step 1   -> expect 200
 * Nothing is written to the data folder.
 */
import 'dotenv/config';
import { CbmsClient } from '../src/cbms/cbms.client';
import { CBMS } from '../src/cbms/cbms.constants';
import { parseDocument, stripCredentials, toCbmsPayload } from '../src/cbms/cbms.document';
import { interpretCbmsResult } from '../src/cbms/cbms.outcome';
import { CbmsDocumentType } from '../src/cbms/cbms.types';
import { loadConfig } from '../src/config';
import { fiscalYearForBsDate, toBsDate } from '../src/utils/nepali-date';

const config = loadConfig();
const client = new CbmsClient({ baseUrl: config.cbmsBaseUrl, connectTimeoutMs: config.connectTimeoutMs, responseTimeoutMs: config.responseTimeoutMs });
const { credentials } = config;

async function step(name: string, documentType: CbmsDocumentType, body: Record<string, unknown>, expected: number[]): Promise<boolean> {
  const now = new Date();
  const { document, warnings } = parseDocument(documentType, body, now);
  const payload = toCbmsPayload(documentType, document, credentials, { sentAt: now, realtimeWindowMs: config.realtimeWindowMs });
  const result = await client.post(CBMS.PATH[documentType], payload);
  const verdict = interpretCbmsResult(documentType, result);
  const ok = result.responseCode !== null && expected.includes(result.responseCode);

  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  console.log(`      outcome=${verdict.outcome} code=${result.responseCode ?? '-'} http=${result.httpStatus} phase=${result.phase} ${result.durationMs}ms`);
  console.log(`      ${verdict.message}`);
  if (warnings.length) console.log(`      warnings: ${warnings.join(' | ')}`);
  if (!ok) console.log(`      sent: ${JSON.stringify(stripCredentials(payload))}\n      body: ${result.responseBody}`);
  return ok;
}

async function main(): Promise<void> {
  const today = toBsDate(new Date());
  const suffix = Date.now().toString().slice(-8);
  const invoiceNumber = `SMOKE-${suffix}`;

  console.log(`CBMS host:   ${config.cbmsBaseUrl}`);
  console.log(`Seller PAN:  ${credentials.seller_pan}`);
  console.log(`BS date:     ${today} (fiscal year ${fiscalYearForBsDate(today)})`);
  console.log(`Invoice:     ${invoiceNumber}\n`);

  const bill = { invoice_number: invoiceNumber, buyer_name: 'Walk-in Customer', total_sales: 1130, taxable_sales_vat: 1000, vat: 130 };
  const results = [
    await step('post new bill', CbmsDocumentType.INVOICE, bill, [200]),
    await step('re-post same bill (duplicate)', CbmsDocumentType.INVOICE, bill, [101]),
    await step(
      'post credit note for that bill',
      CbmsDocumentType.CREDIT_NOTE,
      {
        ref_invoice_number: invoiceNumber,
        credit_note_number: `CN-${suffix}`,
        reason_for_return: 'Smoke test return',
        buyer_name: 'Walk-in Customer',
        total_sales: 113,
        taxable_sales_vat: 100,
        vat: 13,
      },
      [200],
    ),
  ];

  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

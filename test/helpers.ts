import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AppConfig, loadConfig } from '../src/config';
import { Container, createContainer } from '../src/container';

/** A unique, empty data folder; removed by the returned cleanup. */
export function tempDataDir(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepal-ird-sync-test-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function testConfig(baseUrl: string, dataDir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  const base = loadConfig({
    IRD_CBMS_BASE_URL: baseUrl,
    IRD_DATA_DIR: dataDir,
    IRD_USERNAME: 'Test_CBMS',
    IRD_PASSWORD: 'test@321',
    IRD_SELLER_PAN: '999999999',
  });
  return {
    ...base,
    connectTimeoutMs: 1000,
    responseTimeoutMs: 400,
    ...overrides,
    sync: { ...base.sync, backoffBaseMs: 60_000, refInvoiceWaitMs: 15_000, ...(overrides.sync ?? {}) },
  };
}

/** A controllable clock for the worker: advance() moves time forward without waiting. */
export function manualClock(start = new Date('2026-11-30T06:00:00Z')) {
  let now = start.getTime();
  return {
    clock: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

export function build(config: AppConfig, clock?: () => Date): Container {
  return createContainer(config, { clock, quiet: true });
}

export const invoiceBody = (n: string, extra: Record<string, unknown> = {}) => ({
  invoice_number: n,
  invoice_date: '2083.08.14',
  buyer_name: 'Walk-in Customer',
  total_sales: 1130,
  taxable_sales_vat: 1000,
  vat: 130,
  ...extra,
});

export const creditNoteBody = (ref: string, n: string, extra: Record<string, unknown> = {}) => ({
  ref_invoice_number: ref,
  credit_note_number: n,
  credit_note_date: '2083.08.14',
  reason_for_return: 'Damaged',
  total_sales: 113,
  taxable_sales_vat: 100,
  vat: 13,
  ...extra,
});

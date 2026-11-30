#!/usr/bin/env node
/**
 * Builds postman/IRD-CBMS.postman_collection.json (Postman v2.1).
 *
 *   npm run postman:build
 *
 * Test scripts are written as real functions below (so they are syntax-checked) and serialised into the collection.
 */
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'postman', 'IRD-CBMS.postman_collection.json');

/** Function body -> array of script lines, with common indentation removed. */
const lines = (fn) => {
  const body = fn.toString().split('\n').slice(1, -1);
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(indent));
};

function request(name, { method = 'POST', url, body, prerequest, test, description }) {
  const item = {
    name,
    request: {
      method,
      header: body ? [{ key: 'Content-Type', value: 'application/json' }] : [],
      url,
      ...(description ? { description } : {}),
      ...(body ? { body: { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } } } : {}),
    },
    event: [],
  };
  if (prerequest) item.event.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: lines(prerequest) } });
  if (test) item.event.push({ listen: 'test', script: { type: 'text/javascript', exec: lines(test) } });
  return item;
}

// --------------------------------------------------------------------------------------------- shared scripts

const collectionPrerequest = () => {
  // datetimeClient: Nepal wall-clock time (UTC+05:45), no offset.
  const npt = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  pm.variables.set(
    'datetime_client',
    `${npt.getUTCFullYear()}-${pad(npt.getUTCMonth() + 1)}-${pad(npt.getUTCDate())}T${pad(npt.getUTCHours())}:${pad(npt.getUTCMinutes())}:${pad(npt.getUTCSeconds())}`,
  );
};

// Inlined at the top of each raw CBMS test: reads the bare numeric CBMS code into `code`.
const readCbmsCode = () => {
  const raw = pm.response.text().trim().replace(/^"(.*)"$/, '$1');
  let code = /^\d+$/.test(raw) ? Number(raw) : null;
  if (code === null) {
    try {
      const j = JSON.parse(raw);
      code = typeof j === 'number' ? j : Number(j.code ?? j.responseCode ?? j.status);
    } catch (e) {}
  }
  const meaning = { 200: 'saved', 100: 'credentials do not match', 101: 'bill exists (bill) / referenced bill missing (billreturn)', 102: 'exception while saving', 103: 'unknown exception', 104: 'invalid model', 105: 'referenced bill not found' };
  console.log(`CBMS code ${code}: ${meaning[code] || 'unrecognised'}`);
};

// ------------------------------------------------------------------------------------------ bodies

const amountsBill = { total_sales: 1130, taxable_sales_vat: 1000, vat: 130 };
const amountsReturn = { total_sales: 113, taxable_sales_vat: 100, vat: 13 };
const zeroTaxes = { excisable_amount: 0, excise: 0, taxable_sales_hst: 0, hst: 0, amount_for_esf: 0, esf: 0, export_sales: 0, tax_exempted_sales: 0 };

const rawBill = {
  username: '{{username}}',
  password: '{{password}}',
  seller_pan: '{{seller_pan}}',
  buyer_pan: null,
  buyer_name: 'Walk-in Customer',
  fiscal_year: '{{fiscal_year}}',
  invoice_number: '{{invoice_number}}',
  invoice_date: '{{invoice_date}}',
  ...amountsBill,
  ...zeroTaxes,
  isrealtime: true,
  datetimeClient: '{{datetime_client}}',
};

const rawReturn = {
  username: '{{username}}',
  password: '{{password}}',
  seller_pan: '{{seller_pan}}',
  buyer_pan: null,
  buyer_name: 'Walk-in Customer',
  fiscal_year: '{{fiscal_year}}',
  ref_invoice_number: '{{last_invoice_number}}',
  credit_note_number: '{{credit_note_number}}',
  credit_note_date: '{{invoice_date}}',
  reason_for_return: 'Goods returned by customer',
  ...amountsReturn,
  ...zeroTaxes,
  isrealtime: true,
  datetimeClient: '{{datetime_client}}',
};

const appInvoice = (number, extra = {}) => ({ invoice_number: number, buyer_pan: null, buyer_name: 'Walk-in Customer', ...amountsBill, ...extra });
const appCreditNote = (ref, number, extra = {}) => ({
  ref_invoice_number: ref,
  credit_note_number: number,
  reason_for_return: 'Goods returned by customer',
  buyer_pan: null,
  buyer_name: 'Walk-in Customer',
  ...amountsReturn,
  ...extra,
});

// ------------------------------------------------------------------------------------------ folders

const raw = {
  name: '1. IRD CBMS itself (raw requests)',
  description:
    'Calls CBMS itself with exact BillViewModel / BillReturnViewModel bodies. CBMS answers with a bare number: 200 = saved; on /api/bill 101 = already exists (success); on /api/billreturn 101 or 105 = the referenced bill is not on CBMS. Run top to bottom. Set {{invoice_date}} / {{fiscal_year}} to today first (the app\'s GET /health prints both and its test copies them).',
  item: [
    request('Post Bill', {
      url: '{{base_url}}/api/bill',
      body: rawBill,
      prerequest: () => {
        const invoiceNumber = `PM-${Date.now()}`;
        pm.variables.set('invoice_number', invoiceNumber);
        pm.collectionVariables.set('last_invoice_number', invoiceNumber);
      },
      test: () => {
        __CBMS_CODE__
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('CBMS code 200 (saved)', () => pm.expect(code).to.eql(200));
      },
    }),
    request('Post Bill again (expect 101)', {
      url: '{{base_url}}/api/bill',
      body: { ...rawBill, invoice_number: '{{last_invoice_number}}' },
      test: () => {
        __CBMS_CODE__
        pm.test('CBMS code 101 (already exists = success for bills)', () => pm.expect(code).to.eql(101));
      },
    }),
    request('Post Bill Return', {
      url: '{{base_url}}/api/billreturn',
      body: rawReturn,
      prerequest: () => {
        pm.variables.set('credit_note_number', `CN-${Date.now()}`);
      },
      test: () => {
        __CBMS_CODE__
        pm.test('CBMS code 200 (saved)', () => pm.expect(code).to.eql(200));
      },
    }),
    request('Post Bill Return for unknown invoice (expect 101/105)', {
      url: '{{base_url}}/api/billreturn',
      body: { ...rawReturn, ref_invoice_number: 'DOES-NOT-EXIST-{{$timestamp}}' },
      prerequest: () => {
        pm.variables.set('credit_note_number', `CN-${Date.now()}`);
      },
      test: () => {
        __CBMS_CODE__
        pm.test('CBMS code 101 or 105 (referenced bill missing)', () => pm.expect([101, 105]).to.include(code));
      },
    }),
    request('Post Bill with wrong password (expect 100)', {
      url: '{{base_url}}/api/bill',
      body: { ...rawBill, password: 'wrong-password' },
      prerequest: () => {
        pm.variables.set('invoice_number', `PM-${Date.now()}`);
      },
      test: () => {
        __CBMS_CODE__
        pm.test('CBMS code 100 (credentials do not match)', () => pm.expect(code).to.eql(100));
      },
    }),
  ],
};

const workflow = {
  name: '2. App: queued sync workflow',
  description:
    'The recommended path. Documents are stored as sync logs and posted by the background worker with retries; credit notes wait for their invoice. ?wait=true makes the call wait for the first attempt (handy here); without it you get 202 and poll GET /api/sync/logs/:id. Run top to bottom.',
  item: [
    request('Health', {
      method: 'GET',
      url: '{{app_url}}/health',
      test: () => {
        const body = pm.response.json();
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('Worker running', () => pm.expect(body.worker.running).to.eql(true));
        pm.collectionVariables.set('invoice_date', body.today.bsDate);
        pm.collectionVariables.set('fiscal_year', body.today.fiscalYear);
      },
    }),
    request('Preview invoice body (nothing sent)', {
      url: '{{app_url}}/api/sync/invoices/preview',
      body: appInvoice('PREVIEW-1'),
      test: () => {
        const { path, payload, warnings } = pm.response.json();
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('Targets CBMS /api/bill', () => pm.expect(path).to.eql('/api/bill'));
        pm.test('Login not echoed', () => pm.expect(payload).to.not.have.any.keys('username', 'password'));
        pm.test('Walk-in buyer_pan is null', () => pm.expect(payload.buyer_pan).to.eql(null));
        pm.test('Fiscal year in CBMS format', () => pm.expect(payload.fiscal_year).to.match(/^d{4}.d{3}$/));
        pm.test('No warnings', () => pm.expect(warnings).to.eql([]));
      },
    }),
    request('Preview credit note body (nothing sent)', {
      url: '{{app_url}}/api/sync/credit-notes/preview',
      body: appCreditNote('PREVIEW-1', 'PREVIEW-CN-1'),
      test: () => {
        pm.test('Targets CBMS /api/billreturn', () => pm.expect(pm.response.json().path).to.eql('/api/billreturn'));
      },
    }),
    request('Queue invoice (wait)', {
      url: '{{app_url}}/api/sync/invoices?wait=true',
      body: appInvoice('{{wf_invoice_number}}'),
      prerequest: () => {
        pm.collectionVariables.set('wf_invoice_number', `WF-${Date.now()}`);
      },
      test: () => {
        const { log } = pm.response.json();
        pm.collectionVariables.set('wf_invoice_log_id', log.id);
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('Invoice SYNCED', () => pm.expect(log.status).to.eql('SYNCED'));
        pm.test('Login not stored in the log', () => pm.expect(log.requestPayload).to.not.have.any.keys('username', 'password'));
      },
    }),
    request('Queue same invoice again (already_synced)', {
      url: '{{app_url}}/api/sync/invoices',
      body: appInvoice('{{wf_invoice_number}}'),
      test: () => {
        const body = pm.response.json();
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('Not sent again', () => pm.expect(body.status).to.eql('already_synced'));
      },
    }),
    request('Queue credit note (wait)', {
      url: '{{app_url}}/api/sync/credit-notes?wait=true',
      body: appCreditNote('{{wf_invoice_number}}', 'WFCN-{{$timestamp}}'),
      test: () => {
        const { log } = pm.response.json();
        pm.test('Credit note SYNCED', () => pm.expect(log.status).to.eql('SYNCED'));
      },
    }),
    request('Queue credit note before its invoice', {
      url: '{{app_url}}/api/sync/credit-notes?wait=true',
      body: appCreditNote('{{wf_late_invoice_number}}', 'WFCN-LATE-{{$timestamp}}'),
      prerequest: () => {
        pm.collectionVariables.set('wf_late_invoice_number', `WF-LATE-${Date.now()}`);
      },
      test: () => {
        const { log } = pm.response.json();
        pm.collectionVariables.set('wf_late_note_log_id', log.id);
        pm.test('Still PENDING (CBMS has no such invoice yet)', () => pm.expect(log.status).to.eql('PENDING'));
        pm.test('Outcome REF_BILL_MISSING', () => pm.expect(log.outcome).to.eql('REF_BILL_MISSING'));
      },
    }),
    request('Queue that invoice (wait)', {
      url: '{{app_url}}/api/sync/invoices?wait=true',
      body: appInvoice('{{wf_late_invoice_number}}'),
      test: () => {
        pm.test('Invoice SYNCED', () => pm.expect(pm.response.json().log.status).to.eql('SYNCED'));
      },
    }),
    request('Retry the credit note now (wait)', {
      url: '{{app_url}}/api/sync/logs/{{wf_late_note_log_id}}/retry?wait=true',
      description: 'The worker would retry it on its own after the backoff delay; this forces it now.',
      test: () => {
        pm.test('Credit note SYNCED', () => pm.expect(pm.response.json().status).to.eql('SYNCED'));
      },
    }),
    request('Get a sync log', {
      method: 'GET',
      url: '{{app_url}}/api/sync/logs/{{wf_invoice_log_id}}',
      test: () => {
        const log = pm.response.json();
        pm.test('HTTP 200', () => pm.response.to.have.status(200));
        pm.test('Has attempt history', () => pm.expect(log.history.length).to.be.at.least(1));
      },
    }),
    request('List sync logs', {
      method: 'GET',
      url: '{{app_url}}/api/sync/logs?status=SYNCED&limit=20&page=1',
      test: () => {
        const body = pm.response.json();
        pm.test('Paginated', () => pm.expect(body.pagination.total).to.be.at.least(1));
      },
    }),
    request('Summary', {
      method: 'GET',
      url: '{{app_url}}/api/sync/summary',
      test: () => {
        pm.test('Counts by type and status', () => pm.expect(pm.response.json().INVOICE).to.have.keys('PENDING', 'SYNCED', 'FAILED'));
      },
    }),
    request('Validation error (expect 400)', {
      url: '{{app_url}}/api/sync/invoices',
      body: { invoice_date: '2083-08-14', total_sales: 'abc', buyer_pan: '12' },
      test: () => {
        pm.test('HTTP 400', () => pm.response.to.have.status(400));
        pm.test('Lists every problem', () => pm.expect(pm.response.json().errors.length).to.be.at.least(3));
      },
    }),
  ],
};

// ------------------------------------------------------------------------------------------ assemble

const helper = lines(readCbmsCode);
for (const folder of [raw, workflow]) {
  for (const item of folder.item) {
    for (const ev of item.event) ev.script.exec = ev.script.exec.flatMap((l) => (l.trim() === '__CBMS_CODE__' ? helper : [l]));
  }
}

const collection = {
  info: {
    name: 'nepal-ird-sync: Nepal IRD CBMS',
    description:
      'Nepal IRD Central Billing Monitoring System (CBMS) and the nepal-ird-sync app. CBMS field names are exact, including mixed casing (isrealtime, datetimeClient). buyer_pan must be null, not "", for walk-in buyers. fiscal_year is "2083.084". Dates are BS "YYYY.MM.DD". Interactive docs: {{app_url}}/docs. The default variables use IRD\'s publicly documented test login on https://cbapi.ird.gov.np. Never put a real taxpayer password in collection variables: use a Postman environment with secret values.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  event: [{ listen: 'prerequest', script: { type: 'text/javascript', exec: lines(collectionPrerequest) } }],
  item: [raw, workflow],
  variable: [
    { key: 'base_url', value: 'https://cbapi.ird.gov.np', type: 'string' },
    { key: 'app_url', value: 'http://localhost:3000', type: 'string' },
    { key: 'username', value: 'Test_CBMS', type: 'string' },
    { key: 'password', value: 'test@321', type: 'secret' },
    { key: 'seller_pan', value: '999999999', type: 'string' },
    { key: 'fiscal_year', value: '2083.084', type: 'string' },
    { key: 'invoice_date', value: '2083.08.14', type: 'string' },
  ],
};

// Fail the build if any script is not valid JavaScript.
for (const folder of collection.item) {
  for (const item of folder.item) {
    for (const ev of item.event) new Function('pm', ev.script.exec.join('\n'));
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(collection, null, 2) + '\n');
console.log(`Wrote ${path.relative(process.cwd(), OUT)}`);

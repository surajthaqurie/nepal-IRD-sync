import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { CbmsDocumentType } from '../src/cbms/cbms.types';
import { Container } from '../src/container';
import { SyncStatus } from '../src/sync/sync.types';
import { HttpError, ValidationError } from '../src/utils/validation';
import { FakeCbms, startFakeCbms } from '../tools/fake-cbms';
import { build, creditNoteBody, invoiceBody, manualClock, tempDataDir, testConfig } from './helpers';

const { INVOICE, CREDIT_NOTE } = CbmsDocumentType;

describe('sync workflow', () => {
  let fake: FakeCbms;
  let tmp: ReturnType<typeof tempDataDir>;
  let time: ReturnType<typeof manualClock>;
  let c: Container;
  let n = 0;
  const num = (prefix: string) => `${prefix}-${++n}`;

  before(async () => {
    fake = await startFakeCbms();
  });
  after(() => fake.close());

  beforeEach(() => {
    tmp?.cleanup();
    tmp = tempDataDir();
    time = manualClock();
    c = build(testConfig(fake.url, tmp.dir, { sync: { maxAttempts: 3 } as never }), time.clock);
  });
  after(() => tmp?.cleanup());

  it('queues an invoice, posts it, and marks it SYNCED', async () => {
    const { status, log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    assert.equal(status, 'queued');
    assert.equal(log.status, SyncStatus.PENDING);

    await c.worker.drain();
    const done = c.sync.get(log.id);
    assert.equal(done.status, SyncStatus.SYNCED);
    assert.equal(done.outcome, 'SYNCED');
    assert.equal(done.attempts, 1);
    assert.equal(done.history.length, 1);
    assert.ok(done.requestPayload && !('password' in done.requestPayload) && !('username' in done.requestPayload));
  });

  it('is idempotent: a SYNCED document is never sent again', async () => {
    const body = invoiceBody(num('INV'));
    c.sync.submit(INVOICE, body);
    await c.worker.drain();
    const before = fake.requests.length;

    const again = c.sync.submit(INVOICE, body);
    assert.equal(again.status, 'already_synced');
    await c.worker.drain();
    assert.equal(fake.requests.length, before);
  });

  it('treats CBMS 101 on an invoice (already on CBMS) as SYNCED', async () => {
    fake.enqueue({ body: '101' });
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    assert.equal(c.sync.get(log.id).outcome, 'ALREADY_EXISTS');
    assert.equal(c.sync.get(log.id).status, SyncStatus.SYNCED);
  });

  it('retries transient failures with exponential backoff, then gives up', async () => {
    fake.enqueue({ status: 503, body: 'down' }, { status: 503, body: 'down' }, { status: 503, body: 'down' });
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));

    await c.worker.drain();
    let current = c.sync.get(log.id);
    assert.equal(current.status, SyncStatus.PENDING);
    assert.equal(current.attempts, 1);
    assert.equal(Date.parse(current.nextAttemptAt!) - time.clock().getTime(), 60_000);

    await c.worker.drain(); // not due yet: nothing happens
    assert.equal(c.sync.get(log.id).attempts, 1);

    time.advance(60_000);
    await c.worker.drain();
    current = c.sync.get(log.id);
    assert.equal(current.attempts, 2);
    assert.equal(Date.parse(current.nextAttemptAt!) - time.clock().getTime(), 120_000);

    time.advance(120_000);
    await c.worker.drain();
    current = c.sync.get(log.id);
    assert.equal(current.status, SyncStatus.FAILED);
    assert.match(current.lastError!, /Gave up after 3 attempts/);
  });

  it('fails permanently and immediately on CBMS 104 (invalid model)', async () => {
    fake.enqueue({ body: '104' });
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    const done = c.sync.get(log.id);
    assert.equal(done.status, SyncStatus.FAILED);
    assert.equal(done.attempts, 1);
    assert.equal(done.outcome, 'REJECTED');
  });

  it('manual retry gives a FAILED document a fresh attempt', async () => {
    fake.enqueue({ body: '104' });
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    c.sync.retry(log.id);
    await c.worker.drain();
    assert.equal(c.sync.get(log.id).status, SyncStatus.SYNCED);
    assert.throws(() => c.sync.retry(log.id), (e: unknown) => e instanceof HttpError && e.status === 409);
  });

  it('holds a credit note while its invoice is PENDING, then posts it after the invoice syncs', async () => {
    const inv = num('INV');
    fake.enqueue({ status: 503, body: 'down' }); // invoice's first attempt fails
    const invoice = c.sync.submit(INVOICE, invoiceBody(inv)).log;
    await c.worker.drain();

    const note = c.sync.submit(CREDIT_NOTE, creditNoteBody(inv, num('CN'))).log;
    await c.worker.drain();
    let current = c.sync.get(note.id);
    assert.equal(current.status, SyncStatus.PENDING);
    assert.equal(current.attempts, 0, 'waiting must not use up attempts');
    assert.match(current.lastError!, /Waiting for referenced invoice/);

    time.advance(60_000); // invoice retry is due
    await c.worker.drain();
    assert.equal(c.sync.get(invoice.id).status, SyncStatus.SYNCED);

    time.advance(15_000); // credit note re-check is due
    await c.worker.drain();
    current = c.sync.get(note.id);
    assert.equal(current.status, SyncStatus.SYNCED);
    assert.equal(current.attempts, 1);
  });

  it('fails a credit note whose invoice FAILED', async () => {
    const inv = num('INV');
    fake.enqueue({ body: '104' });
    c.sync.submit(INVOICE, invoiceBody(inv));
    await c.worker.drain();
    const note = c.sync.submit(CREDIT_NOTE, creditNoteBody(inv, num('CN'))).log;
    await c.worker.drain();
    assert.equal(c.sync.get(note.id).status, SyncStatus.FAILED);
    assert.match(c.sync.get(note.id).lastError!, /failed to sync/);
  });

  it('retries a credit note CBMS answers 105 for (invoice not on CBMS yet)', async () => {
    const note = c.sync.submit(CREDIT_NOTE, creditNoteBody(num('UNKNOWN'), num('CN'))).log;
    await c.worker.drain();
    const current = c.sync.get(note.id);
    assert.equal(current.status, SyncStatus.PENDING);
    assert.equal(current.outcome, 'REF_BILL_MISSING');
    assert.equal(current.responseCode, 105);
  });

  it('computes isrealtime at send time: late retries are reported as not realtime', async () => {
    fake.enqueue({ status: 503, body: 'down' });
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    assert.equal(c.sync.get(log.id).isRealtime, true);
    time.advance(60_000 * 10);
    await c.worker.drain();
    const done = c.sync.get(log.id);
    assert.equal(done.status, SyncStatus.SYNCED);
    assert.equal(done.isRealtime, false);
  });

  it('survives a restart: a new process picks up PENDING logs from disk', async () => {
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    const restarted = build(testConfig(fake.url, tmp.dir), time.clock);
    await restarted.worker.drain();
    assert.equal(restarted.sync.get(log.id).status, SyncStatus.SYNCED);
  });

  it('validates input and never accepts an IRD login in a document', () => {
    assert.throws(() => c.sync.submit(INVOICE, { total_sales: 1 }), ValidationError);
    assert.throws(() => c.sync.submit(INVOICE, invoiceBody('X', { password: 'x' })), ValidationError);
  });

  it('posts with the configured IRD login and never stores it', async () => {
    const { log } = c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    const sent = fake.requests.at(-1)!.body;
    assert.equal(sent.username, 'Test_CBMS');
    assert.equal(sent.seller_pan, '999999999');
    const stored = JSON.stringify(c.sync.get(log.id));
    assert.ok(!stored.includes('test@321') && !stored.includes('Test_CBMS'));
  });

  it('lists, filters and summarises logs', async () => {
    c.sync.submit(INVOICE, invoiceBody(num('INV')));
    fake.enqueue({ body: '104' });
    c.sync.submit(INVOICE, invoiceBody(num('INV')));
    await c.worker.drain();
    const failed = c.sync.list({ status: 'failed' });
    assert.equal(failed.pagination.total, 1);
    const summary = c.sync.summary();
    assert.equal(summary.total, 2);
    assert.equal(summary.INVOICE.SYNCED + summary.INVOICE.FAILED, 2);
    assert.throws(() => c.sync.list({ limit: '1000' }), ValidationError);
  });
});

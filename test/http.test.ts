import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Router } from 'express';
import { createApp } from '../src/app';
import { buildOpenApiSpec } from '../src/http/openapi';
import { createRoutes } from '../src/http/routes';
import { FakeCbms, startFakeCbms } from '../tools/fake-cbms';
import { build, creditNoteBody, invoiceBody, tempDataDir, testConfig } from './helpers';

describe('HTTP API', () => {
  let fake: FakeCbms;
  let server: Server;
  let base = '';
  const tmp = tempDataDir();

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  before(async () => {
    fake = await startFakeCbms();
    const container = build(testConfig(fake.url, tmp.dir));
    server = createApp(container, { accessLog: false }).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await fake.close();
    tmp.cleanup();
  });

  it('GET /health', async () => {
    const { status, body } = await call('GET', '/health');
    assert.equal(status, 200);
    assert.equal(body.sellerPan, '999999999');
    assert.match(body.today.fiscalYear, /^\d{4}\.\d{3}$/);
  });

  it('queues an invoice and a credit note with ?wait=true', async () => {
    const inv = await call('POST', '/api/sync/invoices?wait=true', invoiceBody('H-1'));
    assert.equal(inv.status, 200);
    assert.equal(inv.body.log.status, 'SYNCED');

    const again = await call('POST', '/api/sync/invoices', invoiceBody('H-1'));
    assert.equal(again.status, 200);
    assert.equal(again.body.status, 'already_synced');

    const cn = await call('POST', '/api/sync/credit-notes?wait=true', creditNoteBody('H-1', 'HCN-1'));
    assert.equal(cn.body.log.status, 'SYNCED');

    const one = await call('GET', `/api/sync/logs/${cn.body.log.id}`);
    assert.equal(one.body.documentNumber, 'HCN-1');
    const list = await call('GET', '/api/sync/logs?documentType=credit_note');
    assert.equal(list.body.pagination.total, 1);
  });

  it('returns 202 without wait, and retry works', async () => {
    fake.enqueue({ body: '104' });
    const queued = await call('POST', '/api/sync/invoices?wait=true', invoiceBody('H-2'));
    assert.equal(queued.body.log.status, 'FAILED');
    const retried = await call('POST', `/api/sync/logs/${queued.body.log.id}/retry?wait=true`);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.status, 'SYNCED');

    const accepted = await call('POST', '/api/sync/invoices', invoiceBody('H-3'));
    assert.equal(accepted.status, 202);
  });

  it('previews the exact CBMS body without storing or sending anything', async () => {
    const before = fake.requests.length;
    const preview = await call('POST', '/api/sync/invoices/preview', invoiceBody('P-1'));
    assert.equal(preview.status, 200);
    assert.equal(preview.body.path, '/api/bill');
    assert.equal(preview.body.payload.buyer_pan, null);
    assert.equal(preview.body.payload.seller_pan, '999999999');
    assert.ok(!('password' in preview.body.payload) && !('username' in preview.body.payload));
    const cn = await call('POST', '/api/sync/credit-notes/preview', creditNoteBody('P-1', 'PCN-1'));
    assert.equal(cn.body.path, '/api/billreturn');
    assert.equal(fake.requests.length, before);
    assert.equal((await call('GET', '/api/sync/logs?documentNumber=P-1')).body.pagination.total, 0);
  });

  it('rejects an IRD login sent in a document body', async () => {
    const res = await call('POST', '/api/sync/invoices', invoiceBody('X-1', { password: 'secret' }));
    assert.equal(res.status, 400);
  });

  it('returns clear 400/404 errors', async () => {
    const bad = await call('POST', '/api/sync/invoices', { total_sales: 'x' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.errors.length >= 2);
    assert.equal((await call('GET', '/api/sync/logs/does-not-exist')).status, 404);
    assert.equal((await call('GET', '/nope')).status, 404);
  });
});

describe('documentation', () => {
  let fake: FakeCbms;
  let server: Server;
  let base = '';
  const tmp = tempDataDir();

  before(async () => {
    fake = await startFakeCbms();
    const container = build(testConfig(fake.url, tmp.dir));
    server = createApp(container, { accessLog: false }).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await fake.close();
    tmp.cleanup();
  });

  it('serves Swagger UI and the OpenAPI spec', async () => {
    const docs = await fetch(`${base}/docs`);
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /swagger-ui/);
    const spec = (await (await fetch(`${base}/openapi.json`)).json()) as { openapi: string };
    assert.equal(spec.openapi, '3.0.3');
  });

  it('documents every API route in OpenAPI, and nothing that does not exist', () => {
    const router = createRoutes(build(testConfig(fake.url, tmp.dir)));
    const actual = new Set<string>();
    const collect = (r: Router, prefix: string) => {
      for (const layer of (r as unknown as { stack: any[] }).stack) {
        if (layer.route) {
          for (const method of Object.keys(layer.route.methods)) {
            actual.add(`${method.toUpperCase()} ${prefix}${layer.route.path}`.replace(/:(\w+)/g, '{$1}'));
          }
        } else if (layer.handle?.stack) {
          collect(layer.handle, '/api');
        }
      }
    };
    collect(router, '');
    actual.delete('GET /openapi.json');
    actual.delete('GET /docs');

    const documented = new Set<string>();
    for (const [p, ops] of Object.entries(buildOpenApiSpec().paths)) {
      for (const method of Object.keys(ops)) documented.add(`${method.toUpperCase()} ${p}`);
    }
    assert.deepEqual([...actual].sort(), [...documented].sort());
  });
});

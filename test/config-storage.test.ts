import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';
import { loadConfig } from '../src/config';
import { JsonCollection } from '../src/storage/json-collection';
import { tempDataDir } from './helpers';

describe('config', () => {
  it('requires the IRD login and lists every problem at once', () => {
    assert.throws(
      () => loadConfig({ IRD_SELLER_PAN: '12' }),
      (err: Error) => /IRD_USERNAME/.test(err.message) && /IRD_PASSWORD/.test(err.message) && /IRD_SELLER_PAN/.test(err.message),
    );
  });

  it('applies defaults', () => {
    const cfg = loadConfig({ IRD_USERNAME: 'u', IRD_PASSWORD: 'p', IRD_SELLER_PAN: '999999999', IRD_CBMS_BASE_URL: 'https://example.test/' });
    assert.equal(cfg.cbmsBaseUrl, 'https://example.test');
    assert.equal(cfg.port, 5000);
    assert.equal(cfg.sync.maxAttempts, 12);
    assert.equal(cfg.credentials.seller_pan, '999999999');
  });
});

describe('JsonCollection', () => {
  const tmp = tempDataDir();
  after(tmp.cleanup);

  it('persists across instances', () => {
    const file = path.join(tmp.dir, 'items.json');
    new JsonCollection<{ id: string; n: number }>(file).insert({ id: 'a', n: 1 });
    const reopened = new JsonCollection<{ id: string; n: number }>(file);
    assert.equal(reopened.get('a')?.n, 1);
    reopened.update('a', { n: 2 });
    assert.equal(new JsonCollection<{ id: string; n: number }>(file).get('a')?.n, 2);
  });

  it('returns copies, so callers cannot change stored data by accident', () => {
    const c = new JsonCollection<{ id: string; tags: string[] }>(path.join(tmp.dir, 'copies.json'));
    c.insert({ id: 'a', tags: [] });
    c.get('a')!.tags.push('x');
    assert.deepEqual(c.get('a')!.tags, []);
  });

  it('refuses to load (and never overwrites) a corrupt file', () => {
    const file = path.join(tmp.dir, 'corrupt.json');
    fs.writeFileSync(file, '{ not json');
    const collection = new JsonCollection<{ id: string }>(file);
    assert.throws(() => collection.all(), /not valid JSON/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
  });
});

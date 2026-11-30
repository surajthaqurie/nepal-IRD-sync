/**
 * A local stand-in for IRD CBMS, for offline development and tests. It behaves like the real service on the
 * paths this project uses and answers with bare numeric codes:
 *
 *   /api/bill        200 new bill · 101 duplicate (same seller_pan + fiscal_year + invoice_number)
 *   /api/billreturn  200 if the referenced invoice is known · 105 otherwise
 *   both             100 wrong username/password · 104 missing field, buyer_pan "" or bad fiscal_year
 *
 * Run it:  npm run fake-cbms        (http://localhost:4010; set IRD_CBMS_BASE_URL=http://localhost:4010)
 * Login:   FAKE_CBMS_USERNAME / FAKE_CBMS_PASSWORD, default Test_CBMS / test@321
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeReply {
  status?: number;
  body?: string;
  delayMs?: number;
}

export interface FakeRequest {
  path: string;
  body: Record<string, unknown>;
}

export interface FakeCbms {
  url: string;
  requests: FakeRequest[];
  /** Replies returned (in order) before the stateful behaviour kicks in. */
  enqueue(...replies: FakeReply[]): void;
  close(): Promise<void>;
}

const REQUIRED: Record<string, string[]> = {
  '/api/bill': ['username', 'password', 'seller_pan', 'fiscal_year', 'invoice_number', 'invoice_date', 'total_sales', 'isrealtime', 'datetimeClient'],
  '/api/billreturn': [
    'username',
    'password',
    'seller_pan',
    'fiscal_year',
    'ref_invoice_number',
    'credit_note_number',
    'credit_note_date',
    'reason_for_return',
    'total_sales',
    'isrealtime',
    'datetimeClient',
  ],
};

export async function startFakeCbms(options: { port?: number; username?: string; password?: string } = {}): Promise<FakeCbms> {
  const username = options.username ?? 'Test_CBMS';
  const password = options.password ?? 'test@321';
  const bills = new Set<string>();
  const queue: FakeReply[] = [];
  const requests: FakeRequest[] = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = req.url ?? '';
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        /* handled below as 104 */
      }
      requests.push({ path, body });

      const send = ({ status = 200, body: text = '200', delayMs = 0 }: FakeReply) =>
        setTimeout(() => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(text);
        }, delayMs);

      const queued = queue.shift();
      if (queued) return send(queued);
      if (req.method !== 'POST' || !REQUIRED[path]) return send({ status: 404, body: 'Not Found' });
      send({ body: String(decide(path, body)) });
    });
  });

  function decide(path: string, b: Record<string, unknown>): number {
    if (b.username !== username || b.password !== password) return 100;
    if (REQUIRED[path].some((k) => b[k] === undefined || b[k] === '')) return 104;
    if (b.buyer_pan === '' || !/^\d{4}\.\d{3}$/.test(String(b.fiscal_year))) return 104;
    if (path === '/api/bill') {
      const key = `${b.seller_pan}|${b.fiscal_year}|${b.invoice_number}`;
      if (bills.has(key)) return 101;
      bills.add(key);
      return 200;
    }
    return bills.has(`${b.seller_pan}|${b.fiscal_year}|${b.ref_invoice_number}`) ? 200 : 105;
  }

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    enqueue: (...replies) => queue.push(...replies),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (require.main === module) {
  const port = Number(process.env.FAKE_CBMS_PORT ?? 4010);
  startFakeCbms({ port, username: process.env.FAKE_CBMS_USERNAME, password: process.env.FAKE_CBMS_PASSWORD }).then((fake) => {
    console.log(`Fake IRD CBMS listening on ${fake.url}`);
    console.log(`Point the app at it: IRD_CBMS_BASE_URL=${fake.url}`);
  });
}

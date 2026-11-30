# nepal-ird-sync

[![CI](https://github.com/surajthaqurie/nepal-IRD-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/surajthaqurie/nepal-IRD-sync/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Post sales invoices and credit notes to **Nepal IRD's Central Billing Monitoring System (CBMS)**, the real-time
e-billing feed that IRD requires from registered billing software.

nepal-ird-sync is a small Node.js + TypeScript service, and a reference implementation of the full workflow:

- **Correct CBMS payloads:** exact field names, BS dates, fiscal year format, `null` buyer PAN, Nepal-time
  `datetimeClient`, and the `isrealtime` flag.
- **Correct reply handling:** CBMS answers with bare numbers, and code `101` means opposite things on the two
  endpoints.
- **A durable queue:** documents are stored as sync logs and posted by a background worker, with retries and
  exponential backoff that survive restarts.
- **Credit-note ordering:** a credit note waits until its invoice is on CBMS.
- **No database:** state lives in one JSON file, behind a repository interface you can swap for PostgreSQL or
  similar later.
- **Swagger docs** at `/docs`, a bundled **fake CBMS** for offline development, offline tests, and a
  **Postman collection**.

> Not affiliated with or endorsed by the Inland Revenue Department of Nepal. Verify behaviour against the
> official documentation and IRD's test server before going live.
> Official API document: <https://ird.gov.np/content/9052/cbmsapitechnicaldocumentfor/>

---

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/surajthaqurie/nepal-IRD-sync.git && cd nepal-IRD-sync
npm install
cp .env.sample .env        # IRD's public test login is prefilled
```

**Offline (no IRD account, no network):**

```bash
npm run dev:offline        # app on :5000 + fake CBMS on :4010, then open http://localhost:5000/docs
```

**Against IRD's test server:**

```bash
npm run test:live          # sends bill -> duplicate -> credit note straight to IRD, prints what CBMS answered
npm run dev                # app on :5000, talking to https://cbapi.ird.gov.np
```

**With Docker:**

```bash
cp .env.sample .env        # then set your IRD login
docker compose up -d --build
curl http://localhost:5000/health
```

The sync logs are kept in the `ird-data` volume, so they survive restarts and rebuilds. The port is published on
`127.0.0.1` only, because the API has no login of its own (see [SECURITY.md](SECURITY.md)); other containers on
the same Docker network reach it at `http://nepal-ird-sync:5000`. Run a single replica: storage is a JSON file.
To publish on a different host port, set `HOST_PORT` (for example `HOST_PORT=5050 docker compose up -d`); the
container always listens on 5000.

> **macOS:** port 5000 is taken by AirPlay Receiver on macOS 12 and later. Either turn it off (System Settings →
> General → AirDrop & Handoff → AirPlay Receiver) or use another port: `PORT` in `.env` for `npm run dev`,
> `HOST_PORT` for Docker.

Queue your first invoice:

```bash
curl -X POST "http://localhost:5000/api/sync/invoices?wait=true" \
  -H "Content-Type: application/json" \
  -d '{"invoice_number":"INV-001","buyer_name":"Walk-in","total_sales":1130,"taxable_sales_vat":1000,"vat":130}'
```

`?wait=true` waits for the first attempt and returns the sync log. Without it you get `202 Accepted`, and the
worker posts the invoice in the background.

---

## How the workflow works

```mermaid
stateDiagram-v2
    [*] --> PENDING: POST /api/sync/invoices or /credit-notes
    PENDING --> SYNCED: CBMS 200 (or 101 for an invoice)
    PENDING --> PENDING: transient error (timeout, 5xx, 102/103) or credit note waiting for its invoice
    PENDING --> FAILED: 100 / 104 / bad endpoint, or retries exhausted
    FAILED --> PENDING: POST /api/sync/logs/:id/retry, or re-submit
    SYNCED --> [*]
```

1. **Submit.** The body is validated, and every problem comes back at once as a 400. The document is stored as a
   `PENDING` sync log. Submitting is idempotent per (document type, fiscal year, number):
   - a `SYNCED` document is never sent again;
   - a `PENDING` or `FAILED` one is updated and queued again.
2. **Post.** The worker polls for due logs, a few at a time. It builds the CBMS body at send time: the IRD login
   comes from `.env`, `datetimeClient` is set to now in Nepal time, and `isrealtime` is true only if the document
   is sent within 5 minutes of approval.
3. **Interpret the reply.**

   | CBMS reply | Outcome | What happens |
   |---|---|---|
   | `200` | `SYNCED` | Done |
   | `101` on `/api/bill` | `ALREADY_EXISTS` | Done; the bill is already on CBMS |
   | `101` or `105` on `/api/billreturn` | `REF_BILL_MISSING` | Retried; CBMS has not seen the invoice yet |
   | `100` (bad login), `104` (invalid data) | `REJECTED` | `FAILED` immediately; fix, then retry |
   | `102`, `103`, unknown code, 5xx, timeout, network error | `RETRYABLE_ERROR` | Retried with backoff (1m, 2m, 4m ... capped at 6h; 12 attempts) |
   | `400` / `404` / `405` / `415` with no code | `MISCONFIGURED` | `FAILED`; wrong URL or request format |

4. **Credit notes wait for their invoice.** While the referenced invoice is still `PENDING`, the credit note
   waits without using up attempts. If the invoice `FAILED`, the credit note fails too, with a message that says
   so.

Every log keeps the last body sent (without the username or password), the CBMS reply, `lastError`, and the
last 20 attempts with their timing. That is enough to tell "IRD is down", "our firewall blocks IRD" and "IRD
rejected our data" apart.

---

## API

**Interactive docs:** open <http://localhost:5000/docs> (Swagger UI) for every endpoint with schemas, examples
and "Try it out". The OpenAPI 3 spec is at `/openapi.json`; import it into Postman, Insomnia or a client
generator.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/sync/invoices` | Queue an invoice. `?wait=true` waits for the first attempt. Returns `202` (`queued`/`requeued`) or `200` (`already_synced`, or with `wait`). |
| POST | `/api/sync/credit-notes` | Queue a credit note. |
| POST | `/api/sync/invoices/preview`, `/api/sync/credit-notes/preview` | Validate a document and show the exact CBMS body it would produce (without the login). Nothing is stored or sent. |
| GET | `/api/sync/logs` | Filters: `status`, `documentType`, `documentNumber`; paging: `page`, `limit` (max 100). |
| GET | `/api/sync/logs/:id` | One sync log, including its attempt history. |
| POST | `/api/sync/logs/:id/retry` | Fresh attempts for a `PENDING` or `FAILED` log. `?wait=true` supported. |
| GET | `/api/sync/summary` | Counts by document type and status. |
| GET | `/health` | Config summary, worker state, sync counts, and today's BS date and fiscal year. |

The IRD login always comes from `.env`. A `username`, `password` or `seller_pan` in a request body is rejected.

### Document fields

```jsonc
// Invoice: POST /api/sync/invoices
{
  "invoice_number": "INV-001",      // required
  "invoice_date": "2083.08.14",     // optional BS date; default: today in Nepal
  "fiscal_year": "2083.084",        // optional; derived from the date. "2083/84" also accepted
  "buyer_pan": "123456789",         // optional; omit or null for walk-in buyers
  "buyer_name": "ABC Traders",
  "total_sales": 1130,              // required
  "taxable_sales_vat": 1000,
  "vat": 130,
  "tax_exempted_sales": 0, "export_sales": 0,
  "excisable_amount": 0, "excise": 0, "taxable_sales_hst": 0, "hst": 0, "amount_for_esf": 0, "esf": 0,
  "approved_at": "2026-11-30T05:55:00Z",  // optional; when the bill was issued (drives isrealtime)
  "isrealtime": true                // optional override
}

// Credit note: POST /api/sync/credit-notes
// Same optional fields, plus: ref_invoice_number, credit_note_number, reason_for_return (required) and
// credit_note_date (optional BS date).
```

Amounts are rounded to 2 decimals. If VAT isn't 13% of `taxable_sales_vat`, or the parts don't add up to
`total_sales`, the response includes `warnings` but the document is still accepted. CBMS is the final judge.

---

## CBMS rules that are easy to get wrong

- Use the field names exactly as CBMS defines them, including `isrealtime` and `datetimeClient`. Fields that
  some older guides mention (`unique_id`, `bill_type`, `payment_method`, `printed_*`) are not part of the CBMS
  bill model.
- `buyer_pan` must be `null` for a walk-in buyer. CBMS parses it as a nullable decimal, so `""` fails validation.
- `fiscal_year` is `2083.084`: start year, a dot, then the last three digits of the end year.
- Dates are Bikram Sambat (`YYYY.MM.DD`) for the **Nepal** calendar day, even if your server runs in UTC.
  `datetimeClient` is Nepal wall-clock time with no offset.
- CBMS replies with a bare number such as `200`, not JSON.
- `101` means "already exists" (success) on `/api/bill`, but "referenced bill missing" (failure) on
  `/api/billreturn`.
- `/api/billreturn` has no duplicate detection, so preventing duplicate credit notes is your job. Here, the
  sync log's uniqueness and the `SYNCED` short-circuit handle it.
- Post the invoice before its credit note.

---

## Configuration

All settings are environment variables; see [`.env.sample`](.env.sample) for the full list with comments. The
app refuses to start, with a clear message, if the IRD login is missing.

| Variable | Default | Purpose |
|---|---|---|
| `IRD_USERNAME` / `IRD_PASSWORD` / `IRD_SELLER_PAN` | required | Your IRD taxpayer login and 9-digit PAN/VAT number |
| `IRD_CBMS_BASE_URL` | `https://cbapi.ird.gov.np` | CBMS host (test server by default) |
| `IRD_DATA_DIR` | `data` | Where `sync-logs.json` lives |
| `IRD_CONNECT_TIMEOUT_MS` / `IRD_RESPONSE_TIMEOUT_MS` | 5000 / 25000 | Per-request budgets |
| `IRD_REALTIME_WINDOW_MS` | 300000 | Sent within this long of approval means `isrealtime=true` |
| `IRD_SYNC_*` | see `.env.sample` | Worker on/off, poll interval, concurrency, attempts, backoff |
| `PORT` | 5000 | HTTP port |

**Several PANs?** One instance posts for one taxpayer. To serve several, run one instance per PAN, each with its
own `.env` and data folder.

---

## Storage: why JSON files

Sync state changes constantly: `PENDING` becomes `SYNCED`, attempts go up, retry times move. That needs a store
that can update one record in place.

- **Parquet doesn't fit.** It's an immutable, columnar format built for analytics, so every update would mean
  rewriting the file.
- **A JSON file does.** `src/storage/json-collection.ts` keeps the collection in memory and rewrites the file
  atomically on every change (temp file, then rename), so a crash can't corrupt it. A corrupt file is refused,
  never overwritten.

Limits: run one process per data folder; it's comfortable up to tens of thousands of documents. To go further,
implement `SyncLogRepository` (`src/sync/sync-log.repository.ts`) on PostgreSQL, SQLite or similar. Keep the
uniqueness rule, and claim due rows with `SELECT ... FOR UPDATE SKIP LOCKED` if you run several workers. Nothing
else needs to change.

---

## Postman

Import [`postman/IRD-CBMS.postman_collection.json`](postman/IRD-CBMS.postman_collection.json). Run each folder
top to bottom; every request has tests.

1. **IRD CBMS itself (raw requests):** exact CBMS bodies sent straight to IRD at `{{base_url}}`, with tests for
   200, 101 on a duplicate, 101/105 for an unknown reference, and 100 for a wrong password. Use it to check
   your IRD login and network access without the app.
2. **App: queued sync workflow:** preview, queue, duplicate, credit note, credit note before its invoice →
   retry, then list logs and the summary.

The collection is generated by `npm run postman:build` from `scripts/build-postman-collection.js`. Edit the
script, not the JSON.

---

## Development

```bash
npm run dev:offline   # app + fake CBMS
npm run fake-cbms     # only the fake, on :4010 (set IRD_CBMS_BASE_URL=http://localhost:4010)
npm test              # offline tests: payloads, outcomes, timeouts, worker, HTTP API, config, storage
npm run typecheck
npm run build && npm start
npm run test:live     # real requests to the CBMS host in .env
```

The fake CBMS (`tools/fake-cbms.ts`) behaves like the real service for this workflow:

- `/api/bill`: 200 for a new bill, 101 for a duplicate.
- `/api/billreturn`: 105 when the referenced invoice is unknown.
- Both: 100 for a wrong login, 104 for invalid data.
- Tests can also queue specific replies or delays.

### Project layout

```
src/
  cbms/          CBMS knowledge: types, constants, HTTP client, document -> payload, reply -> outcome
  sync/          queued workflow: sync log types, repository, service, background worker
  storage/       JSON file collection
  http/          Express routes, OpenAPI spec + Swagger UI, error handling
  utils/         BS dates and fiscal year, validation
  config.ts      environment -> validated, typed config
  container.ts   wires everything (no import-time singletons)
  index.ts       server, worker, graceful shutdown
tools/           fake CBMS, offline dev runner
scripts/         live smoke test, Postman collection builder
test/            node:test suites (run against the fake CBMS)
postman/         generated Postman collection
```

---

## Before going live

- [ ] Run `npm run test:live` and the Postman "IRD CBMS itself" folder against the test server with your own
      test login.
- [ ] Get your production CBMS host and login from IRD, and set `IRD_CBMS_BASE_URL`, `IRD_USERNAME`,
      `IRD_PASSWORD` and `IRD_SELLER_PAN`.
- [ ] Make sure your server's outbound IP can reach the CBMS host. A `connect` phase error means firewall or
      IP whitelisting.
- [ ] Run the app on a private network, reachable only by your own backend. It has no login of its own
      (see [SECURITY.md](SECURITY.md)).
- [ ] Back up the `data/` folder, and watch `GET /api/sync/summary` for `FAILED` documents.

## License

[MIT](LICENSE). Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

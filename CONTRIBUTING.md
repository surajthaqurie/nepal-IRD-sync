# Contributing

Thanks for helping. Issues and pull requests are welcome, especially corrections from people who have run this
against IRD CBMS: field rules, response codes, and edge cases you hit in practice.

## Setup

```bash
npm install
cp .env.sample .env
npm run dev:offline     # app + fake CBMS, no IRD account or network needed
npm test                # offline test suite (fake CBMS)
npm run typecheck
```

## Before opening a pull request

- `npm run typecheck` and `npm test` pass.
- If you change the CBMS rules (payload fields, response codes, retry rules), add or update a test in
  `test/` and, if CBMS itself behaves differently, the fake in `tools/fake-cbms.ts`.
- If you add or change an endpoint, update `src/http/openapi.ts`. A test fails if a route is missing from
  the OpenAPI spec (or documented but not implemented).
- If you change endpoints or Postman requests, edit `scripts/build-postman-collection.js` and run
  `npm run postman:build`. CI fails if the generated collection is out of date.
- Never include real taxpayer credentials, PANs or invoice data in code, tests, issues or screenshots.
- When you claim something about IRD's behaviour, link the IRD document or say what you observed on the test
  server (`npm run test:live`).

## Code layout

See "Project layout" in the README. Keep CBMS knowledge in `src/cbms/`, and keep storage behind the repository
interfaces so a database implementation can be added without touching the workflow.

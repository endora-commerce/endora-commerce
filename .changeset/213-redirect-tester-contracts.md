---
'@endora-commerce/contracts': minor
---

The URL redirects tester's shapes, in the new `url-redirect-tester` subpath and the package root, and its two error codes.

- Bodies: `urlRedirectSimulateBodySchema` (`{ channelId, rows }` or `{ channelId, csv }`), `urlRedirectLiveBodySchema` (the same with `baseUrl`), `urlRedirectTestRowSchema` and `urlRedirectTestRowsFromText`, which reads a pasted list or a CSV with `url` and an optional `expected` column.
- Answers: `urlRedirectSimulateResponseSchema`, `urlRedirectTestRunSchema`, `urlRedirectTestResultSchema`, `urlRedirectTestRunListResponseSchema`, `urlRedirectTestRunDetailResponseSchema` and `urlRedirectTestRunResultsQuerySchema`; the outcome lists `URL_REDIRECT_SIMULATE_OUTCOMES` and `URL_REDIRECT_LIVE_OUTCOMES`; the results file's `URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS`.
- Limits: `URL_REDIRECT_TEST_ADDRESSES_MAX` (10 000), `URL_REDIRECT_TEST_REQUESTS_MAX` (50 000), `URL_REDIRECT_TEST_MAX_HOPS` (10), `URL_REDIRECT_TEST_RUN_RETENTION_DAYS` (14) and `URL_REDIRECT_TEST_URL_MAX` (2 048).
- `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` (422) and `URL_REDIRECT_TEST_LIMIT_REACHED` (429) join `URL_REDIRECT_ERROR_CODES` and `ERROR_CODES`.

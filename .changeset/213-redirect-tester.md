---
'@endora-commerce/mod-url-redirects': minor
---

The redirect tester: a list of old addresses checked against the rules or against a storefront, on the new **Tester** screen and under `/api/v1/admin/url-redirects/test-runs`.

- **Simulate** (`url_redirects:read`) checks up to 10 000 addresses against the channel's compiled rules, rule to rule, and answers each row inline: first status, redirects followed, final address and status, and whether it is the expected one. It sends no request and saves nothing; its report downloads as a CSV built in the admin.
- **Live** (`url_redirects:write`) requests each address from the channel's own storefront (`sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`) or a host on `url_redirects.tester_allowed_hosts`, in a run on the new `url_redirects.test_run` queue. Every redirect is checked against those two before it is followed; an allowed host goes through the platform's `outboundFetch`, which refuses private addresses not listed in `OUTBOUND_ALLOWED_CIDRS`. Requests carry no cookies, the basic credentials of `url_redirects.tester_basic_auth` go to the starting address only, and each request gets 10 seconds and 64 KiB.
- One live run per administrator and two on the instance, at most 50 000 requests per run and five requests a second per host. Starting and stopping a run are the `url_redirect.test_run.create` and `url_redirect.test_run.cancel` Commands; runs and their rows are deleted 14 days later by the daily maintenance. `GET /test-runs/:id/results.csv` writes every cell through `csvCell`.
- New error codes `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` and `URL_REDIRECT_TEST_LIMIT_REACHED`, with their sentences in English and Polish.

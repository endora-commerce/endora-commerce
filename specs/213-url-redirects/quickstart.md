# Quickstart: validating URL redirects (feature 213)

A walk an implementer or reviewer runs on a local stack once the phases in `plan.md` are built.
Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`, `pnpm run dev`;
signed in to the admin as a user with `url_redirects:write`; the demo channel `retail` with
languages `pl-PL` (default, unprefixed) and `en-US` (`/en`).

## 1. One rule per target kind (User Story 1)

1. ⌘K → "URL redirects" → **New redirect**. Source `/old-drill.html`, target *Product* → pick a
   live product, status 301. Save.
2. Within 60 s: `curl -sI http://localhost:3000/old-drill.html` → `301`, `Location: /p/<key>`.
3. Change the product's URL key in the product editor. Repeat the `curl` → `Location` is the **new**
   key, one hop.
4. Add `/discontinued` → status 410. `curl -sI …/discontinued` → `410`, `X-Robots-Tag: noindex`.
5. Add `/OLD-Page/` → path `/kontakt`. `curl -sI '…/old-page?utm_source=x&SID=1'` → `301`,
   `Location: /kontakt?utm_source=x`.
6. Try target `//evil.example/x` → refused `URL_REDIRECT_TARGET_OFFSITE`.
7. Add `/b2b-old` → a product restricted to one organisation's audience.
   `curl -s …/api/v1/storefront/url-redirects/map` contains **neither** `/b2b-old` **nor** the rule's
   id nor the product's address, and its `ETag` is the one it had before the rule was added.
   Anonymous `curl -sI …/b2b-old` → the storefront's ordinary 404; signed in as a buyer of that
   organisation (browser) → a 308 to the product; signed in as another organisation's buyer → 404
   (research R-20).
8. Trailing slash: `curl -sI …/old-drill.html/` → **one** `301` to the product. `curl -sI …/kontakt/`
   → `308` to `/kontakt`, exactly as before this feature (research R-21).
9. Try source `^/shop/(.*)\.html$` → refused `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`.
10. `curl -sI …/gone` → the ordinary 404 (the page renders only behind the middleware's rewrite).

## 2. Import with a dry run (User Story 2)

1. Import/export centre → entity **URL redirects** → import
   `specs/213-url-redirects/fixtures/migration-sample.csv` (created by the tests task; 1 000 rows with a
   planted loop, chain, off-site target and live-page shadow) with **Dry run**.
2. The report lists exactly those four findings; nothing is written (`GET /api/v1/admin/url-redirects/rules?origin=import` is empty).
3. Apply with **Flatten chains**. Export → the file re-imports as all `unchanged`.
4. URL redirects → Imports → **Undo** → the rules are gone.

## 3. Sitemaps (User Story 3)

1. Add an "always" rule over a live category's `/c/<slug>` → `/c/<other>`.
2. `curl -s http://localhost:3000/sitemap.xml | grep '/c/<slug>'` → nothing; same for the backend
   sitemap (`GET /api/v1/catalog/sitemap.xml` with the channel header). Delete the rule → listed again.

## 4. Automatic redirects (User Story 4)

1. Rename a category slug `drills` → `power-drills`. `curl -sI …/c/drills` and `…/en/c/drills` →
   `308` to the new address in each language.
2. Rename a CMS parent page whose child includes the parent path → the child's former address
   redirects too.
3. Create a new category with slug `drills` → `/c/drills` serves the new category (the automatic
   rule is shadowed, shown as such in the rule list).
4. Durability: stop the API process right after renaming another category (or flush the job queue so
   the change event's reconcile never runs). Within 15 minutes the periodic reconcile creates the
   rule anyway.

## 5. Not-found log and hits (User Story 6)

1. Request `/nothing-here` five times, `/returns/track/abc` and `/en/returns/track/abc` once each,
   and `/x/AbC123dEf456GhI789jKl0` once.
2. After ≤ 6 min (60 s flush + 5 min persistence): Not found log lists `/nothing-here` (5 hits),
   and none of the other three. **Create redirect** → saved → the entry leaves the open list.
3. The rule list shows hits for the rules requested above.

## 6. Tester (User Story 7)

1. Tester → paste 10 URLs including the loop fixture and `/b2b-old` → **Simulate** → per-row
   report; `/b2b-old` is `restricted`. Nothing is written and no audit entry appears.
2. **Live** against the channel's own storefront address (for a dev stack `STOREFRONT_BASE_URL`,
   e.g. `http://localhost:3000`) with **no setup** → same results with real statuses; any other host
   is refused until it is on the tester's allowed hosts, and a rule redirecting to such a host ends
   its row with `left_allowed_hosts`.

## 7. Off-state (User Story 8)

1. `/platform/modules` → switch **URL redirects** off.
2. Within 60 s `curl -sI …/old-drill.html` → the storefront's 404 (as if never installed); a former
   product key `/p/<previous-key>` still answers its `308` (served by `catalog` while `seo` is on).
3. No sidebar entry, no ⌘K action, no "URL redirects" entity in the import/export centre; the admin
   API answers `503 MODULE_DISABLED`.
4. Rename a category: no rule is created. Switch the module on: every earlier rule is back.

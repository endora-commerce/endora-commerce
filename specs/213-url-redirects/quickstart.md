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
8. Trailing slash: `curl -sI …/old-drill.html/` → **one** `301` to the product. Add a language rule
   (`en`) on `/c/power-tools` → `curl -sI …/en/c/power-tools/` → **one** redirect. `curl -sI
   …/kontakt/` → `308` to `/kontakt`, exactly as before this feature (research R-21).
   `curl -sI '…//old-drill.html'` → Next's own `308` to `/old-drill.html` first, then the rule's
   `301`: two hops, as ruled (R1); §8 shows the optional proxy hardening.
9. Try source `^/shop/(.*)\.html$` → refused `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`.
10. `curl -sI …/gone` → the ordinary 404 (the page renders only behind the middleware's rewrite).

## 2. Import with a dry run (User Story 2)

1. Import/export centre → entity **URL redirects** → import
   `specs/213-url-redirects/fixtures/migration-sample.csv` (created by the tests task; 1 000 rows with a
   planted loop, chain, off-site target and live-page shadow) with **Dry run**.
2. The report lists exactly those four findings; nothing is written (`GET /api/v1/admin/url-redirects/rules?origin=import` is empty).
3. Apply with **Flatten chains**. Export → the file re-imports as all `unchanged`.
4. URL redirects → Imports → **Undo** → the rules are gone.

## 2a. Undo a bulk delete (User Story 9, owner ruling OD-1)

1. URL redirects → select 20 rules → **Delete** → the confirmation names the 180 days → confirm.
   The list reads "Redirects deleted: 20." with **Undo**; `curl -sI` on one of their sources (within
   60 s) → no longer redirected.
2. Create a new rule on one of the deleted sources (same channel, language and match type).
3. Choose **Undo** → "Redirects restored: 19; not restored: 1.", naming that source with "Another
   redirect now has this old address."; the new rule is unchanged; within 60 s the 19 redirect again.
4. URL redirects → Bulk deletions → the row is *Partly undone*. Delete the rule of step 2, choose
   **Undo** on the row → the last rule comes back; the row is *Undone* and offers no **Undo**.

## 3. Sitemaps (User Story 3)

1. Add an "always" rule over a live category's `/c/<slug>` → `/c/<other>`.
2. `curl -s http://localhost:3000/sitemap.xml | grep '/c/<slug>'` → nothing; same for the backend
   sitemap (`GET /api/v1/catalog/sitemap.xml` with the channel header). Delete the rule → listed again.
3. Add an "always" rule over another live category's address → the restricted product of §1.7. The
   form warns `LAZY_RULE_OVER_LIVE_PAGE`; the address stays listed in **both** sitemaps (ruling R2).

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

## 6a. Closed channel (FR-022a)

On a channel closed to anonymous visitors, sign in as a buyer: a 301 rule answers `308`, a 410 rule
answers 404, an "always" rule over a live page leaves the page served, a rule on `/img/old.jpg` does
nothing — the four documented limits.

## 7. Off-state (User Story 8)

1. `/platform/modules` → switch **URL redirects** off.
2. Within 60 s `curl -sI …/old-drill.html` → the storefront's 404 (as if never installed); a former
   product key `/p/<previous-key>` still answers its `308` (served by `catalog` while `seo` is on).
3. No sidebar entry, no ⌘K action, no "URL redirects" entity in the import/export centre; the admin
   API answers `503 MODULE_DISABLED`.
4. Rename a category: no rule is created. Switch the module on: every earlier rule is back.

## 8. Optional hardening: one hop for repeated slashes (ruling R1)

Only for a deployment that puts nginx in front of the standalone storefront. Add the `if … rewrite`
block of research R-21 to the storefront's `location /`, reload nginx, then:

1. `curl -sI 'https://<shop>//old-drill.html'` → **one** `301` to the product (nginx forwarded the
   collapsed path; the rule answered).
2. `curl -sI 'https://<shop>/kontakt'` → unchanged: requests without `//` are forwarded byte for
   byte.
3. Run the tester's live mode over the migration list to confirm; backslash variants still take two
   hops unless the CDN normalises them.

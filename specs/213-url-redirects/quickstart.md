# Quickstart: validating URL redirects (feature 213)

A walk an implementer or reviewer runs on a local stack once the phases in `plan.md` are built.
Prerequisites: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`,
`pnpm --filter backend run cli demo seed`, `pnpm run dev`; signed in to the admin as a user with
`url_redirects:write` (the demo's `admin@demo.local`). The demo channel is `pl_retail`, with
languages `pl-PL` (default) and `en-US`, and **both are prefixed** (`/pl`, `/en`): an address
without a prefix is first sent to `/pl/…` with `307`, so every page address below carries `/pl`, and
a rule meant for a page address is a language rule (`pl-PL`) or names the prefix. A rule without a
language on an address with no page behind it (`/old-drill.html`) answers before that `307`. The
storefront's `NEXT_PUBLIC_SALES_CHANNEL_CODE` is `pl_retail`.

## 1. One rule per target kind (User Story 1)

1. ⌘K → "URL redirects" → **New redirect**. Source `/old-drill.html`, target *Product* → pick a
   live product, status 301. Save.
2. Within 60 s: `curl -sI http://localhost:3000/old-drill.html` → `301`, `Location: /pl/p/<key>`.
3. Change the product's URL key in the product editor. Repeat the `curl` → `Location` is the **new**
   key, one hop.
4. Add `/discontinued` → status 410. `curl -sI …/discontinued` → `410`, `X-Robots-Tag: noindex`.
5. Add `/OLD-Page/` → path `/kontakt`. `curl -sI '…/old-page?utm_source=x&SID=1'` → `301`,
   `Location: /kontakt?utm_source=x`.
6. Try target `//evil.example/x` → refused `URL_REDIRECT_TARGET_OFFSITE`.
7. Set a product's visibility to `organization_restricted`, allowed to the demo organisation, and
   add a `pl-PL` rule `/b2b-old` → that product. `curl -s -H 'X-Sales-Channel: pl_retail'
   …:3001/api/v1/storefront/url-redirects/map` contains **neither** `/b2b-old` **nor** the rule's
   id nor the product's address, and its `ETag` is the one it had before the rule was added; the
   rule list shows it with tier `lazy`. Anonymous `curl -sI …/pl/b2b-old` → the storefront's
   ordinary 404; signed in as a buyer of that organisation (`buyer@demo-org.example`; the
   `b2b_session` cookie of `POST …:3001/api/v1/auth/customer/login` works with `curl -b`) → a 308 to
   the product; signed in as another organisation's buyer → 404 (research R-20).
8. Trailing slash: `curl -sI …/old-drill.html/` → **one** `301` to the product. Add a language rule
   (`en-US`) on `/c/power-tools` → `curl -sI …/en/c/power-tools/` → **one** redirect. `curl -sI
   …/kontakt/` → `308` to `/kontakt`, exactly as before this feature (research R-21).
   `curl -sI '…//old-drill.html'` → Next's own `308` to `/old-drill.html` first, then the rule's
   `301`: two hops, as ruled (R1); §8 shows the optional proxy hardening.
9. Try source `^/shop/(.*)\.html$` → refused `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`.
10. `curl -sI …/gone` → the ordinary 404 (the page renders only behind the middleware's rewrite).

## 2. Import with a dry run (User Story 2)

1. Import/export centre → entity **URL redirects** → import
   `specs/213-url-redirects/fixtures/migration-sample.csv` (created by the tests task; 1 000 rows with a
   planted loop, chain, off-site target and live-page shadow). The centre always checks the file
   first (`dryRun=true`). The file names the channels `retail` and `wholesale`: replace `retail`
   with the demo's `pl_retail` first; the `wholesale` rows then stay refused
   `UNKNOWN_SALES_CHANNEL`.
2. The report refuses the planted loop (`/loop/a`, `/loop/b`), chain and off-site rows; nothing is
   written (`GET /api/v1/admin/url-redirects/rules?origin=import` is empty). The full report,
   `fixtures/migration-sample.expected.json`, holds only in `rule-import.test.ts`'s environment:
   its entity ids, its live pages (the shadow warnings) and its second channel are not the demo's,
   so on a demo stack the counts differ.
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

1. Add an "always" `pl-PL` rule over a live category's `/c/<slug>` → `/c/<other>`, and one over a
   live product's `/p/<key>` (it needs `confirmShadowing`). No category address source exists
   before T041b (spec 214), so the category rule is saved with no shadowing refusal.
2. `curl -s http://localhost:3000/sitemap.xml | grep '/c/<slug>'` → only the `/en/` address; the
   backend sitemap (`GET /api/v1/catalog/sitemap.xml` with the channel header), which lists
   products only, leaves out `/pl/p/<key>` and keeps `/en/p/<key>`. Delete the rules → listed again.
3. Add an "always" `pl-PL` rule over a live product's address → the restricted product of §1.7. The
   form warns `LAZY_RULE_OVER_LIVE_PAGE`; the address stays listed in **both** sitemaps (ruling R2).

## 4. Automatic redirects (User Story 4)

Categories are tracked from T041b on (spec 214, step (3) of the *Release gate* in `tasks.md`); until
then run steps 1, 3 and 4 with CMS pages. A CMS page needs content in a language to be served there.

1. Rename a category slug `drills` → `power-drills`. `curl -sI …/pl/c/drills` and `…/en/c/drills` →
   `308` to the new address in each language.
2. Rename a CMS parent page whose child includes the parent path → the child's former address
   redirects too.
3. Create a new category with slug `drills` → `/pl/c/drills` serves the new category (the automatic
   rule is shadowed, shown as such in the rule list).
4. Durability: stop the API process right after renaming another category (or flush the job queue so
   the change event's reconcile never runs; for a CMS page, change `cms_page_sales_channels.slug` in
   the database, which emits no event). Within 15 minutes the periodic reconcile creates the rule
   anyway.

## 5. Not-found log and hits (User Story 6)

1. Request `/pl/nothing-here` five times, `/returns/track/abc` and `/en/returns/track/abc` once
   each, and `/x/AbC123dEf456GhI789jKl0` once.
2. After ≤ 6 min (60 s flush + 5 min persistence): Not found log lists `/pl/nothing-here` (5 hits),
   and none of the other three. **Create redirect** → saved → the entry leaves the open list. The
   storefront sends its counts on a later not-found page once 60 s have passed, so request another
   missing address after a minute. Under `next dev`, a route left idle is unloaded with the counts
   it had not sent: run the storefront with `next start`, or keep requesting.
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
nothing — the four documented limits. Use product, category or blog addresses (`/pl/p/<missing>`):
on a closed channel the CMS route answers a signed-in buyer `500` for any address, a page or not,
because it reads the page without the buyer's session — a storefront defect outside this feature,
found in T113.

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

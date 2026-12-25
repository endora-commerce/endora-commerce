# Upgrade note: URL redirects module (spec 213)

This is the upgrade-note section for the release that first carries spec 213. It is kept here, not
on an upgrade page, because 0.116.0 was cut (#2774) before 213 reached `master`. T114 places it on
the upgrade page of the release being prepared when 213's merge request into `master` opens, in
English and Polish, then re-pins the translation:

- replace `0-116-0` in the three heading anchors with that release's version;
- the Polish translation written in PR-9 is in commit `6cd9caa536`, at
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.116.0.md`; start from it;
- step (3) of the *Release gate* (T041b) adds the category automatic redirects to "What changes
  over time" before any release is cut.

**Placed (T114, 2026-12-20):** on `docs/docs/upgrading-an-instance/0.117.0.md` and its Polish page, with the anchors renamed to `0-117-0`. The pages say that the module is added as a module new in the release (`url_redirects` is not added by `upgrade`: no installed module requires it), so "New tables" names `setup`, not `migrate`. The pages are the copy to edit from now on.

The section as it would appear on the upgrade page follows.

---

## URL redirects module {#after-0-116-0-url-redirects}

The new module `url_redirects` (package `@endora-commerce/mod-url-redirects`) keeps redirect rules
from old storefront addresses to their new pages, per sales channel and language: hand-entered
rules, a CSV import and export, automatic redirects when a CMS page moves, a log of the addresses
visitors did not find, and a tester for a list of old addresses. The *URL redirects* module page
describes it in full. **It is on by default.**

**An instance with no rules answers every storefront request exactly as before.** The upgrade
creates no rule. Every address answers what it answered before, including the `308` from an
address with a trailing slash to the same address without it.

**New tables.** `migrate` creates `url_redirect_rules`, `url_redirect_channel_states`,
`url_redirect_known_addresses`, `url_redirect_imports`, `url_redirect_not_found_paths`,
`url_redirect_test_runs`, `url_redirect_test_results`
(`Migration20261217T160245UrlRedirectsInit`) and `url_redirect_operations`
(`Migration20261220T080011UrlRedirectsOperations`), all empty. Nothing is backfilled: the first pass
after the upgrade records the current address of every CMS page, so no rule is created for a page
that moved before the upgrade.

**What changes over time.** Two things start without anyone adding a rule:

- **A CMS page that gets a new address** — its slug renamed, or moved under another parent — leaves
  an automatic permanent (`308`) redirect from its old address to the page, in each sales channel
  and language it was served in. The same goes for each nested page that moved with it.
- **The addresses visitors did not find are logged**, per sales channel: the path only, without
  its query, with how many times it was asked for and when first and last. No visitor address,
  browser or referring page is sent or stored. A path is kept for 90 days, by default, after it was
  last asked for.

To stop either, per sales channel, switch off `url_redirects.automatic_enabled` or
`url_redirects.not_found_log_enabled`. To switch the whole module off, use **Platform → Modules**:
no rule applies while it is off, nothing is deleted, and the rules apply again when it is switched
back on.

### For operators {#after-0-116-0-url-redirects-operators}

1. **Look for a CMS page with the slug `gone`.** The storefront now serves `/gone` itself, as the
   page a `410` rule answers, so a CMS page with that slug can no longer be reached at `/gone` or
   under a language prefix (`/en/gone`). Search the CMS page list for `gone`, or ask the database:

   ```sql
   select p.id, p.name, c.sales_channel_id
     from cms_pages p
     join cms_page_sales_channels c on c.page_id = p.id
    where lower(c.slug) = 'gone';
   ```

   Give such a page another slug, then add a URL redirects rule from its old address if links to
   it exist.
2. **Add `gone` to `cms.reserved_slug_segments`** if your instance sets it from the reference
   storefront's list (`storefront/app/reserved-segments.ts`), which now includes `gone`. A CMS page
   can then no longer be saved with that slug.
3. **List the storefront server in `TRUSTED_PROXY_ADDRESSES` or `TRUSTED_PROXY_HOPS`** on the
   backend. Without it, the storefront's reports to the not-found log are counted as those of any
   other sender: at most 200 new paths per channel every five minutes instead of 2 000. The listing
   also lets the backend count signed-in buyers' redirect questions per visitor.
4. **Make sure the reverse proxy in front of the storefront sets `X-Forwarded-For`**: it overwrites
   the header with the address it received the request from, or appends that address. The
   storefront forwards the header as it received it, and the backend counts the address its trusted
   hops name.
5. **Optionally, collapse repeated slashes at that proxy.** An address such as `//old-page` takes
   two redirects: the storefront's own to `/old-page`, then the rule's. The module page's *One
   redirect for repeated slashes* gives an nginx example that removes the first.
6. **Grant `url_redirects:read` and `url_redirects:write`** to the roles that should see or manage
   redirects.

### For storefronts {#after-0-116-0-url-redirects-storefronts}

The reference storefront applies the rules in its middleware, before anything else it does with an
address. A storefront scaffolded from an earlier release takes these changes from it:

- **`next.config.js` sets `skipTrailingSlashRedirect: true`**, and the middleware reproduces Next's
  own `308` from an address with a trailing slash, after the rule step. A rule on `/x` then answers
  `/x/` in one redirect, and without a rule `/x/` answers exactly what it answered before.
- **The middleware reads the channel's map** (`GET /api/v1/storefront/url-redirects/map`,
  `storefront/lib/redirects/redirect-map.ts`) at most every 15 seconds and answers with
  `matchRedirect`.
- **The page `app/gone/page.tsx`** renders a `410` rule's answer; `gone` joins the reserved and
  language-neutral segments in `storefront/app/reserved-segments.ts`.
- **The product, category, blog and CMS routes call `notFoundOrRedirect`**
  (`storefront/lib/redirects/lazy-resolve.ts`) instead of `notFound()`, so a rule only some
  signed-in buyers may follow answers them on a would-be not-found page.
- **`notFoundOrRedirect` also reports the address** to the not-found log when the answer is a 404,
  and the redirects the middleware gave are counted, through
  `storefront/lib/redirects/telemetry.ts`. Do not report from `app/not-found.tsx`: Next.js renders
  it along with every page, the found ones included.

A custom storefront applies the rules by reading the same map and matching each request with
`matchRedirect` from `@endora-commerce/contracts`; the module page's *On the storefront* describes
what each answer must be.

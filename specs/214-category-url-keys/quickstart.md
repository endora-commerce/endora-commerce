# Quickstart: verifying category URL keys end to end

Local stack: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`,
`pnpm --filter backend run cli demo seed`, `pnpm run dev`. The demo seed has two channels with
Polish and English: *Retail* (`pl_retail`, the default channel) and *B2B* (`pl_b2b_vip`). The demo
channel prefixes its default language too, so Polish is served under `/pl` and English under `/en`;
an unprefixed `/c/<key>` answers 307 to the visitor's language (`/pl/c/<key>` without an
`Accept-Language` asking for English).

The demo seed has no *Wiertarki*, and its *Drills* category already holds the Global key `drills`.
Before sections 2–6, create *Wiertarki* (URL key `wiertarki`, named *Wiertarki* in both languages)
under *Tools*, and assign one product to it; the English key used below is `drill-drivers`.

## 1. Upgrade keeps addresses (US3)

1. On a database at the commit before PR-1, create two categories with slug `akcesoria` under
   different parents. Note which one `/pl/c/akcesoria` shows. List every `/c/` URL of the storefront
   sitemap and the backend sitemap of each channel.
2. Upgrade (`pnpm --filter backend run migration:up`). The category that was shown keeps `akcesoria`;
   the other is now `<parent slug>-akcesoria` — it was unreachable before (`/pl/c/akcesoria` showed
   the first), so no live address changed. Every other URL in both sitemaps is unchanged.
3. Before upgrading, also create a category with slug `Wiertarki_Akumulatorowe` (through the
   categories file — the admin refuses it) and note `/pl/c/Wiertarki_Akumulatorowe` shows it. Run the
   pre-upgrade queries of data-model.md §5b: the grammar query lists it; the tie query lists the
   `akcesoria` pair with `tie = false` (give the two parents distinct `sort_order` first if it says
   `true`). After upgrading: its slug is `wiertarki-akumulatorowe`; `/pl/c/Wiertarki_Akumulatorowe`
   and `/en/c/Wiertarki_Akumulatorowe` answer 308 to `/pl/c/wiertarki-akumulatorowe` and
   `/en/c/wiertarki-akumulatorowe`, also with URL redirects switched off. `/pl/c/Akcesoria` (case
   only) answers 308 to `/pl/c/akcesoria`.
   Then set *Retail* / English key `cordless-drills` on that category: `/en/c/Wiertarki_Akumulatorowe`
   answers **one** 308 straight to `/en/c/cordless-drills`. The category editor lists
   `Wiertarki_Akumulatorowe` under *Former spellings (upgrade)*, read-only (ruling OQ-5). *Disable*
   (pending confirmation of that addition) → the old spelling answers 404 and the audit log shows
   `category.former_spelling.disable`; undo → the 308 answers again.
4. Start the stack once: search for a product of the renamed `akcesoria` category filtered by the new
   key finds it; the menu shows the new link without a cache flush.
5. The migration raises a PostgreSQL `NOTICE` for each rename, which `migration:up` does not print;
   the record is the table: `select category_id, old_slug, new_slug,
   reason, tie, legacy_redirect, renamed_at, announced_at from category_upgrade_slug_renames` returns
   two rows (`duplicate`, `grammar`), both announced; the renamed category's panel
   shows *Address changed by the upgrade: akcesoria → <parent slug>-akcesoria* (ruling OQ-1).

## 2. Per-language key (US1)

1. Admin → Catalog → Categories → *Wiertarki* → *Different address per sales channel or language* →
   *Retail* / English: `drill-drivers`. Save.
2. `/en/c/drill-drivers` → 200; page head canonical `/en/c/drill-drivers`, alternates `pl`
   `/pl/c/wiertarki`, `en` `/en/c/drill-drivers`, `x-default` `/c/wiertarki`.
3. `/en/c/wiertarki` → 308 `/en/c/drill-drivers`. `/pl/c/drill-drivers` → 307 `/pl/c/wiertarki`.
4. English home page tiles, menu, a product in the category (breadcrumb), the storefront sitemap
   in English and the backend sitemap: all `/en/c/drill-drivers`.

## 3. Uniqueness (US2)

1. Give another category the Global key `wiertarki` → 409, panel names *Wiertarki*.
2. Give another category `drill-drivers` on *Retail* (any language) → 409; on *B2B* → saved.
3. Two terminals, `PATCH` two categories to the same new Global key at once → exactly one 200.

## 4. File and port (US5)

1. Import/export → Categories → Export: columns `urlKey@pl_retail`, `urlKey@pl_retail/en-US`, … present;
   *Wiertarki*'s `urlKey@pl_retail/en-US` = `drill-drivers`.
2. Add a row cell taken by another category, import: report shows a field error on that cell;
   other cells applied. Re-export: cell-identical except the refused cell. On the Import/export
   screen the card says *Imported 14 row(s), but 1 cell(s) were not written…* and lists the cell
   under *Refused cells (the rest of each row applies)*, its *Row #* being the spreadsheet row (the
   header is row 1, so the first data row is 2). Warnings are listed under *Warnings* by the same
   row number: the server sends a warning's 0-based data-row `index`, and the screen shows
   `index + 2` (step 6.3).
3. Export, import the file unchanged: every row matched by `id`, no key written, no audit entry for
   keys. Rename the `slug` header to `urlKey` → same result; keep both headers → the whole file is
   refused, nothing written (ruling OQ-3).

## 5. With spec 213 (US6)

With URL redirects on: change `drill-drivers` → `power-drills`. Within 60 s `/en/c/drill-drivers` → 308
`/en/c/power-drills` (spec 213 observed it through `category.url_keys.updated.v1`). `/en/c/wiertarki`
still answers 214's own 308 (a current key) — no automatic rule fires there. Switch URL redirects off, change it again → the former key answers 404.

## 6. Redirect-shadow warning (ruling OQ-4a)

A rule is compared as the storefront matches it at request time: a rule with no language with the
address the browser asks for, language prefix included (`/en/c/<key>`); a rule with a language with
the address after the prefix is stripped (`/c/<key>`).

1. URL redirects on: create a rule *Retail*, any language, source `/en/c/cordless`, target any page,
   left on the default *always* redirect.
2. Admin: give *Wiertarki* the *Retail* / English key `cordless`, save → a confirmation *Save at
   addresses with redirect rules?* names the address with its channel, *pl_retail: /en/c/cordless —
   the rule always redirects, so visitors will not reach the category there.*, followed by the
   exception for a channel that requires signing in or a target that is not public. (A rule that
   redirects only when no page is found reads *… so the category page takes its place.*) Cancel →
   nothing saved, the edit stays staged (*Save 1 change*). *Save anyway* → saved; the audit entry
   carries `confirmedRedirectShadows`. Through the API the first `PATCH` answers
   `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` with `details.shadows[].path` `/en/c/cordless`.
   A rule *Retail*, English, source `/c/cordless` is named the same way. A rule *Retail*, any
   language, source `/c/cordless` is not: English is served under `/en`, so that rule never meets
   the category page.
3. File: create a second rule *Retail*, any language, source `/en/c/cordless-kit`, and put
   `cordless-kit` in another category's `urlKey@pl_retail/en-US` cell → the key is written, the
   report carries a `url_key_shadows_redirect` warning for that row (`index` 0-based over the data
   rows). The Import/export screen lists it under *Warnings* as *Row <index + 2>, column
   urlKey@pl_retail/en-US: the URL key cordless-kit is the old address of 1 enabled URL
   redirect(s). …* — the row number of the spreadsheet. As in step 2, a rule *Retail*, English,
   source `/c/cordless-kit` is reported too, and a rule *Retail*, any language, source
   `/c/cordless-kit` is not.
4. Switch URL redirects off and repeat step 2 with another rule's address → saved with no question.

## 7. Off-states

`seo` off: steps 2.3 unchanged. `megamenu` off: key save succeeds, no menu revalidation request.

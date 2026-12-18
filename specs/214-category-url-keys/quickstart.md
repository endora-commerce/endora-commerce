# Quickstart: verifying category URL keys end to end

Local stack: `pnpm run build:packages`, `pnpm run dev:infra`, `pnpm run setup`, `pnpm run dev`. The
demo seed has channels with Polish and English; below *Retail* is the default channel, English is
served under `/en`.

## 1. Upgrade keeps addresses (US3)

1. On a database at the commit before PR-1, create two categories with slug `akcesoria` under
   different parents. Note which one `/c/akcesoria` shows. List every `/c/` URL of the storefront
   sitemap and the backend sitemap of each channel.
2. Upgrade (`pnpm --filter backend run migrate`). The category that was shown keeps `akcesoria`; the
   other is now `<parent slug>-akcesoria` — it was unreachable before (`/c/akcesoria` showed the
   first), so no live address changed. Every other URL in both sitemaps is unchanged.
3. Before upgrading, also create a category with slug `Wiertarki_Akumulatorowe` (through the
   categories file — the admin refuses it) and note `/c/Wiertarki_Akumulatorowe` shows it. Run the
   pre-upgrade queries of data-model.md §5b: the grammar query lists it; the tie query lists the
   `akcesoria` pair with `tie = false` (give the two parents distinct `sort_order` first if it says
   `true`). After upgrading: its slug is `wiertarki-akumulatorowe`; `/c/Wiertarki_Akumulatorowe` and
   `/en/c/Wiertarki_Akumulatorowe` answer 308 to `/c/wiertarki-akumulatorowe` and
   `/en/c/wiertarki-akumulatorowe`, also with URL redirects switched off. `/c/Akcesoria` (case only)
   answers 308 to `/c/akcesoria`.
   Then set *Retail* / English key `cordless-drills` on that category: `/en/c/Wiertarki_Akumulatorowe`
   answers **one** 308 straight to `/en/c/cordless-drills`. The category editor lists
   `Wiertarki_Akumulatorowe` under *Former spellings (upgrade)*, read-only (ruling OQ-5). *Disable*
   (pending confirmation of that addition) → the old spelling answers 404 and the audit log shows
   `category.former_spelling.disable`; undo → the 308 answers again.
4. Start the stack once: search for a product of the renamed `akcesoria` category filtered by the new
   key finds it; the menu shows the new link without a cache flush.
5. The migration output carries a NOTICE for each rename; `select category_id, old_slug, new_slug,
   reason, tie, legacy_redirect, renamed_at, announced_at from category_upgrade_slug_renames` returns
   two rows (`duplicate`, `grammar`), both announced; the renamed category's panel
   shows *Address changed by the upgrade: akcesoria → <parent slug>-akcesoria* (ruling OQ-1).

## 2. Per-language key (US1)

1. Admin → Catalog → Categories → *Wiertarki* → *Different address per sales channel or language* →
   *Retail* / English: `drills`. Save.
2. `/en/c/drills` → 200; page head canonical `/en/c/drills`, alternates `pl` `/c/wiertarki`,
   `en` `/en/c/drills`, `x-default` `/c/wiertarki`.
3. `/en/c/wiertarki` → 308 `/en/c/drills`. `/c/drills` → 307 `/c/wiertarki`.
4. English home page tiles, menu, a product in the category (breadcrumb), the storefront sitemap
   in English and the backend sitemap: all `/en/c/drills`.

## 3. Uniqueness (US2)

1. Give another category the Global key `wiertarki` → 409, panel names *Wiertarki*.
2. Give another category `drills` on *Retail* (any language) → 409; on *B2B* → saved.
3. Two terminals, `PATCH` two categories to the same new Global key at once → exactly one 200.

## 4. File and port (US5)

1. Import/export → Categories → Export: columns `urlKey@retail`, `urlKey@retail/en`, … present;
   *Wiertarki*'s `urlKey@retail/en` = `drills`.
2. Add a row cell taken by another category, import: report shows a field error on that cell;
   other cells applied. Re-export: cell-identical except the refused cell.
3. Export, import the file unchanged: every row matched by `id`, no key written, no audit entry for
   keys. Rename the `slug` header to `urlKey` → same result; keep both headers → the whole file is
   refused, nothing written (ruling OQ-3).

## 5. With spec 213 (US6)

With URL redirects on: change `drills` → `power-drills`. Within 60 s `/en/c/drills` → 308
`/en/c/power-drills` (spec 213 observed it through `category.url_keys.updated.v1`). `/en/c/wiertarki`
still answers 214's own 308 (a current key) — no automatic rule fires there. Switch URL redirects off, change it again → the former key answers 404.

## 6. Redirect-shadow warning (ruling OQ-4a)

1. URL redirects on: create a rule *Retail*, source `/en/c/cordless`, target any page.
2. Admin: give *Wiertarki* the *Retail* / English key `cordless`, save → a confirmation names
   `/en/c/cordless` and says the category page will replace the redirect there. Cancel → nothing
   saved. Confirm → saved; the audit entry carries `confirmedRedirectShadows`.
3. File: the same cell on another category's row → the key is written, the report carries a
   `url_key_shadows_redirect` warning for that row.
4. Switch URL redirects off and repeat step 2 with another rule's address → saved with no question.

## 7. Off-states

`seo` off: steps 2.3 unchanged. `megamenu` off: key save succeeds, no menu revalidation request.

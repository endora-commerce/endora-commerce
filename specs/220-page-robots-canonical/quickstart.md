# Quickstart: per-page robots and canonical overrides

Manual walk-through for a reviewer once PR-0, PR-1, PR-1p and PR-2 – PR-4 are on a dev stack
(`pnpm run build:packages && pnpm run dev`). The automated tests are listed in `tasks.md`.

## 1. Prerequisites

- A channel *Retail* with Polish (default, unprefixed) and English (`/en`), a configured storefront
  address, *Default robots* `INDEX, FOLLOW`.
- A category *Wiertarki* and a category *Elektronarzędzia*; products *A* and *B*, both on *Retail*.
- An admin role with `catalog:write`.

## 2. Noindex one language (US1)

1. ⌘K → "SEO" → entity *Category* → *Wiertarki* → language Polish → *Indexing* → *Noindex, follow* → Save.
2. The audit log shows one `seo_meta_override.upsert` with `robots` before `null`, after `NOINDEX, FOLLOW`.

```bash
curl -s https://retail.localhost/c/wiertarki    | grep -E 'robots|canonical|hreflang'  # noindex, follow; no canonical; no hreflang
curl -s https://retail.localhost/en/c/drills    | grep -E 'canonical|hreflang'         # own canonical; no pl and no x-default alternate
```

## 3. Canonical by identity (US2)

1. Product editor → *A* → SEO tab → Global → *Indexing* → canonical → product *B* → Save.
2. Open *A* in English: canonical = *B*'s English address; no `hreflang`.
3. Change *B*'s English URL key; after the cache window, *A*'s canonical follows.
4. Set *B* to *Noindex, follow* at Global: the status list on *A* says "target not indexed"; *A* is
   self-canonical again.
5. Replace *A*'s canonical with the path of *B*'s English address (`/en/p/<B's key>`): the status list
   says "resolves to product *B*" on *Retail* in English, and still "target not indexed" while *B* is
   *Noindex, follow*. Change *B*'s English key again: the stored path is unchanged and the status says
   "target redirects" (ruling OQ-1).

## 4. One rule (US3)

```bash
curl -s 'https://retail.localhost/c/elektronarzedzia?filter[attr.brand]=bosch&filter[attr.voltage]=18'  # listing noindex: no canonical
```

With a canonical override on *Elektronarzędzia* to *Wiertarki*: one filter ⇒ canonical
`/c/wiertarki`; two filters ⇒ `noindex, follow`, no canonical.

## 5. Off-state (US6)

Switch `seo` off on `/platform/modules`: every head above returns to its pre-feature form; switch it on:
the overrides are back.

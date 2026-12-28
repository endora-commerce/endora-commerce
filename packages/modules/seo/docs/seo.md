---
title: SEO
description: Meta-tag resolver, each page's robots directive and canonical page, the sitemap index and its files, the search engine robots settings and llms.txt
---

# SEO (`seo`)

Per-page meta-tag resolution, each page's robots directive and canonical page, the public XML
sitemap, and what search engines are told about a sales channel's storefront as a whole.

## Public surface

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/catalog/sitemap.xml` | storefront, crawlers | The sales channel's sitemap **index**: a `<sitemapindex>` naming its files at the storefront's address. `404` when the channel advertises no sitemap; `503 SITEMAP_NOT_BUILT` with `Retry-After` until the first build. Kept for storefronts that proxy this route |
| `GET /api/v1/storefront/seo/sitemap` | storefront | The sales channel's sitemap as data: whether it has one, why not, and the name, address, page count and last change of each file |
| `GET /api/v1/storefront/seo/sitemap/files/:name` | storefront | One stored file, such as `sitemap-products-1.xml`, with a strong `ETag` and `Last-Modified` |
| `GET /api/v1/storefront/seo/sitemap/pages` | storefront | The file of the storefront's own fixed pages, for the paths it names (`?path=`, repeatable) |
| `GET /api/v1/storefront/seo/robots-policy` | storefront | The request's sales channel's default robots policy, as `{ index, follow }` |
| `GET /api/v1/storefront/seo/crawler-files` | storefront | What the request's sales channel's `robots.txt` and `llms.txt` are built from: its custom instructions and additional content, with the policy, the shop name and whether the store is open to anonymous visitors. Answered on a store closed to them as well |
| `GET /api/v1/storefront/seo/meta/:entityType/:entityId` | storefront | A category's or CMS page's overrides in force at a language of the request's sales channel (`?language=`, else the request's `Accept-Language`, each matched against the channel's languages), field by field; `null` where none is. Only a page a shopper can open on that channel is described: a category that is not active or sits under an inactive category, a CMS page that is not published and active or that the channel does not serve, a language the channel does not serve, and a product answer `404` |
| `GET /api/v1/storefront/seo/directives/:entityType/:entityId` | storefront | A product's, category's or CMS page's own robots directive, the address of its canonical page where that applies, and the language versions it keeps out of the sitemap, at a language of the request's sales channel (`?language=`, else `Accept-Language`). `404` for a page or a language the channel does not serve — see [for a custom storefront](#page-robots-and-canonical-custom-storefront) |
| `GET /api/v1/admin/seo/crawler-files/preview` | admin (`settings:read`) | The preview of a sales channel's `robots.txt` or `llms.txt` — the system default channel when none is named: the part its storefront generates, asked of that storefront, beside the saved text |
| `GET /api/v1/admin/seo/sitemap` | admin (`catalog:write`) | One row per sales channel: storefront address, whether a sitemap is advertised and why not, the state of its build, the last failure, the host its sitemap requests reported, and its number of files, addresses and size |
| `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` | admin (`catalog:write`) | Ask for a complete rebuild of that channel: `202` once it is queued, `200` with the state it ended in when it was built during the request; `409 SITEMAP_NOT_ADVERTISED` (`details.advertised` says why) for a channel that lists no sitemap, and nothing is asked for |
| `GET /api/v1/admin/seo/sitemap/:channelCode/status` | admin (`catalog:write`) | The same row for one channel |
| `GET /api/v1/admin/seo/sitemap/:channelCode/files` | admin (`catalog:write`) | The files of that channel's sitemap, each with its type, module, addresses, size and last change; a file of a module that is off is marked `withheld` |
| `GET /api/v1/admin/seo/sitemap/:channelCode/xml` | admin (`catalog:write`) | That channel's sitemap index, or one of its files (`?file=`), inline or as a download (`?download=1`); `409 SITEMAP_NOT_BUILT` before the first build |
| `GET /api/v1/admin/seo/meta/product/:id` | admin (`catalog:read`) | A product's metadata at a scope (`?channelId=`, `?languageCode=`): each field's own or inherited value, the resolved metadata and where each value came from; `directives` holds the robots directive and canonical page at that scope and where the canonical page applies |
| `GET /api/v1/admin/seo/meta/:entityType/:entityId` | admin (`catalog:read` or `catalog:write`; a CMS page also needs `cms.read` or `catalog:write`) | A category's or CMS page's resolved meta at a language (`?locale=`) + the override row there; `overrideLanguages` names every language with an override; `directives` holds the robots directive and canonical page in force there and, per sales channel, where the canonical page applies |
| `PUT /api/v1/admin/seo/meta/:entityType/:entityId` | admin (`catalog:write`) | Create or update a category's or CMS page's override at a language (`locale` in the body), `robots` and `canonical` included; a refused canonical page answers `422 SEO_CANONICAL_INVALID`, a product `422 VALIDATION_FAILED` |
| `DELETE /api/v1/admin/seo/meta/:entityType/:entityId` | admin (`catalog:write`) | Remove a category's or CMS page's override at a language (`?locale=`); a product answers `422 VALIDATION_FAILED` |
| `GET /api/v1/admin/seo/meta-imports` | admin (`catalog:write`) | The 20 most recent imports of the SEO metadata sheet, newest first: when, the file's name, who, the counts and whether each can still be undone |
| `POST /api/v1/admin/seo/meta-imports/:id/revert` | admin (`catalog:write`) | Undo one of them: every category's or CMS page's override goes back to its state before the import, except one changed since, or one whose page was deleted, which stay and are listed as conflicts. An import already undone, or no longer among the 20 most recent, answers `409 SEO_META_IMPORT_NOT_REVERTIBLE` |

## Search engine robots {#search-engine-robots}

**Settings → SEO → Default robots** decides what search engines are told about every page of a
sales channel's storefront. It is the switch for taking a whole storefront out of search — a
staging copy, a demo, a shop that has not opened yet — without touching any page.

| Choice | Search engines are asked |
| --- | --- |
| `INDEX, FOLLOW` (default) | nothing: every page says what it said before |
| `NOINDEX, FOLLOW` | not to list the storefront's pages, but to follow their links |
| `INDEX, NOFOLLOW` | to list the pages, but not to follow their links |
| `NOINDEX, NOFOLLOW` | not to list the pages and not to follow their links |

The four choices are the directives themselves and read the same in every language. Like any
setting it takes a value for all sales channels and a value per channel; a channel's own value
wins, and resetting it makes the channel inherit again. Changing it takes `settings:write`, and
the change is recorded in the audit log with who made it, when, and the value written. The
command palette (⌘K / CTRL+K) opens the Settings screen under *Search engine robots*.

### What the storefront does with it

For a channel whose default restricts something, the storefront adds the directive to the
responses it serves for that channel, in two forms:

- an `X-Robots-Tag` response header — on every page, including not-found (`404`) pages and the
  offline page, on `/sitemap.xml` and the sitemap's files, on optimised images (`/_next/image`) and
  on the files under `public/`;
- one extra `<meta name="robots">` element in the `<head>` of the pages the shop renders for a
  request.

Three kinds of response are outside it, and none of them is something a search engine indexes:

- the build's own script and style files under `/_next/static` carry neither;
- a redirect declared in the storefront's `next.config.js` (such as the old `/cms/…` addresses)
  carries neither — it is answered before the storefront's middleware runs;
- not-found (`404`) pages and the statically built `/offline` page carry the header but not the
  extra element. Both already declare `noindex, nofollow` for themselves.

**It only adds restrictions.** A page that declares `noindex` for itself — the cart, the
checkout, the account pages — keeps its own tag whatever is chosen here, and such a page then
carries two robots tags. A search engine that reads several robots directives for one address
applies the most restrictive of them, so the default can never make a private page indexable.
With `INDEX, FOLLOW` nothing is added at all, and the storefront's responses are what they were
before the setting existed.

### Why `robots.txt` stays open

*Default robots* does not change `robots.txt`, and a `NOINDEX` channel must not close it with
`Disallow: /`. A crawler has to fetch a page to read that it must not be indexed; a page it is
forbidden to fetch can still be listed, by its address alone, when other sites link to it.

The same holds for what an operator writes into the file — see
[*Do not use it to leave search results*](#do-not-use-it-to-leave-search-results) below.

### How long a change takes

The storefront asks the backend for a channel's policy at most once a minute, so a saved change
is in force on the storefront within a minute or two. Search engines apply it when they next
visit each page, which takes days or weeks; a page already in the index leaves it only after it
has been crawled again.

Reading the policy does not slow the shop down when the backend is slow. A storefront that
already knows a channel's policy gives a refresh a fraction of a second and otherwise goes on
serving what it knows, letting the refresh finish in the background.

### When the module is switched off

Switching `seo` off on the platform modules screen withdraws the default: the storefront stops
sending the header and the extra tag within a minute or two, so **a channel set to `NOINDEX`
becomes indexable again**. The setting turns read-only and keeps its stored value, the command
palette entries disappear, and `GET /api/v1/storefront/seo/robots-policy` answers `503`
`MODULE_DISABLED`. Switching the module back on applies the stored value again.

**Switching `seo` off also withdraws every channel's sitemap.** `/sitemap.xml` and every file it
named answer "not found", and `robots.txt` names no sitemap, so search engines lose the shop's
sitemap-based discoverability. Nothing is built while the module is off, and nothing built is
deleted. Switching it back on serves the last built sitemap again and refreshes every channel's
sitemap with what changed meanwhile — see [Sitemap](#sitemap).

The custom `robots.txt` instructions are withdrawn with it, on the same terms: `robots.txt`
goes back to the rules the storefront generates, without the `Sitemap:` line, and stays available,
the setting turns read-only and keeps its text, and the text is served again when the module is
switched back on.

`llms.txt` goes with it too, and entirely: while the module is off the storefront answers
`/llms.txt` with "not found", because the whole file is this feature's. The additional content
is kept, its setting turns read-only, and the file is served again when the module is switched
back on.

The directive on [filtered listings](#filtered-listings) is withdrawn as well.

### Two limits

- **Files the backend serves are not covered.** Product images and other uploaded media are
  served by the backend, from its own address, and carry no `X-Robots-Tag`. A `NOINDEX` channel's
  pages leave search; its image files can still be found by an image search that reaches them
  directly.
- **A freshly started storefront knows nothing yet.** The storefront keeps the last policy it
  read in the memory of its own process and goes on applying it while the backend cannot be
  reached. A storefront that starts while the backend is unreachable has nothing to apply, and
  serves that channel's pages without the default directive until its first successful read.
  It is also the one moment a response waits for the policy: the first read of a channel after
  a start is waited for, up to two seconds, once. No page is ever answered with an error because
  the policy could not be read.

### A storefront scaffolded before this feature

The directive is applied by the storefront's own `middleware.ts` and `app/layout.tsx`, the
custom instructions by its `app/robots.txt/route.ts`, and `llms.txt` by its
`app/llms.txt/route.ts`. A storefront created from an earlier
release keeps working with an upgraded backend, but it **ignores these settings** until those
files are updated: the Settings screen shows the choice and the text, and nothing in that
storefront acts on them — its `robots.txt` stays the file it was built with, and it has no
`llms.txt`. The Settings screen
says so where it has evidence: when a storefront answers the backend without confirming that it
supports these settings, the *Default robots* row and the two previews say that it may run an
older version that does not apply them. The release notes list the files to copy, and the one to delete: a storefront that keeps its old `app/robots.ts`
beside the new route goes on serving the old file, and the build does not say so.

### For a custom storefront

`GET /api/v1/storefront/seo/robots-policy` is public and resolves the sales channel from the
request's `X-Sales-Channel` header, or the system-default channel when there is none:

```json
{ "data": { "index": false, "follow": false } }
```

The answer is sent with `Cache-Control: no-store`; the consumer is expected to cache it. The
schema is `storefrontRobotsPolicyResponseSchema` in `@endora-commerce/contracts`; a consumer
should ignore members it does not know, so that a later release can add one.

Treat the statuses differently. `503` with `error.code: "MODULE_DISABLED"` and `404` mean there
is no policy — apply none. Any other failure, including a `500`, means the policy could not be
read: keep the last one you read. The endpoint answers `500` rather than "no restriction" when
the stored value is not one of the four choices, which takes a row written around the settings
API.

## Filtered listings {#filtered-listings}

A category page and `/catalog` answer at a new address for every combination of filters, each with a
part of the same products. **Settings → SEO → Do not index filtered listings** keeps those
combinations out of search:

| Choice | A category or catalogue listing with two or more filters |
| --- | --- |
| *Two or more filters* (default) | asks search engines not to index it and to follow its links (`noindex, follow`), and carries no canonical link and no language alternates |
| *Never* | names the listing without filters as its canonical, with its language alternates, as a listing with one filter does |

**What counts as a filter:** every attribute value chosen, and a price range as one, whether it has
one bound or two. The order, the page size, the view and the page do not count. A listing with one
filter keeps the canonical link to the listing without filters.

**Why no canonical.** `noindex` says "do not list this page"; a canonical says "list that one in its
place, they are the same". A search engine given both has to choose, and may carry the `noindex` over
to the listing itself. Language alternates belong to pages that are indexed, so they go too.

**Filter landing pages are always indexable**, however many filter values they stand for: an operator
made that page to be found. The setting does not change them.

**The catalogue with a search phrase** (`/catalog?q=…`) is `noindex, follow` with no canonical and no
alternates, always. It shows search results, so the storefront's route says so itself: there is no
setting, and switching the module off changes nothing about it.

The setting takes a value for all sales channels and a value per channel, and a change is on the
storefront within a minute or two. **Switching `seo` off withdraws it**: listings with two or more
filters then carry their canonical link and alternates again. A storefront that has just started and
has not yet read the policy behaves in the same way until its first successful read.

**For a custom storefront**, the rule is the optional member `listings` of
`GET /api/v1/storefront/seo/robots-policy`:

```json
{ "data": { "index": true, "follow": true, "listings": { "noindexFromFilterCount": 2 } } }
```

`null` means never, and an answer without the member comes from an older backend and means no rule. A
stored value the backend cannot read is answered as `null` and logged. `listingIsNoindex` in
`@endora-commerce/contracts` decides one listing state from the policy, and
`@endora-commerce/contracts/seo-listing-robots.vectors` holds the cases to test against. The reference
storefront's middleware passes the number to the page in a request header that it writes or deletes on
every request, so a visitor cannot set it.

## Custom `robots.txt` instructions

**Settings → SEO → Custom robots.txt instructions** is text the storefront adds to the
`robots.txt` of a sales channel — rules for a particular crawler, an extra `Disallow`, a
`Crawl-delay`. It is empty by default, and an empty text leaves the file exactly as it was.

### What the file contains, and in what order

1. **The rules the storefront generates.** They close the address families that are never
   indexed — the cart, the checkout, the account, the sign-in pages, `/api/` — and, when the
   channel advertises a sitemap, name it in a `Sitemap:` line (see
   [robots.txt and llms.txt](#sitemap-robots-and-llms)). They mirror the storefront's own routes; they are not a setting, and nothing on the
   Settings screen can edit or remove them.
2. **A blank line.**
3. **Your text**, as you wrote it.

For example, with `User-agent: GPTBot` and `Disallow: /` saved for a channel:

```text
User-Agent: *
Allow: /
Disallow: /api/
Disallow: /account
…
Disallow: /offline

Sitemap: https://shop.example.com/sitemap.xml

User-agent: GPTBot
Disallow: /
```

The text is served **as written**: every character is kept, in order — indentation, blank
lines, comments. Two things about line breaks are made uniform: every line break is served as a
line feed, however the text was saved, and the file always ends with exactly one. And one
invisible character is left out: a byte order mark at the very start of the text, which some
editors add when a file is saved — a crawler would not recognise the line it is attached to.
Nothing in the text is checked or corrected; a line a crawler does not understand is served like
any other.

**A group you write for one crawler replaces the generated rules for that crawler.** A crawler
follows the group that names it and ignores the `*` group when one does, so after
`User-agent: GPTBot` and your own rules, GPTBot no longer sees the generated `Disallow` lines.
Repeat them in that group if you still want them to apply to it. The generated lines themselves
cannot be changed, but an `Allow` of the same length as a generated `Disallow` wins over it.
Whether a page can be indexed does not depend on any of this: the pages those rules close say
`noindex` themselves.

Like any setting it takes a value for all sales channels and a value per channel, and a
channel's own value wins — including an empty one, which gives that channel no custom
instructions whatever the all-channels text says. One channel's text is never served in another
channel's file. **Reset** removes the channel's own text, so the channel inherits the
all-channels text again; resetting that as well leaves the generated rules alone. Changing the
text takes `settings:write` and is recorded in the audit log.

### The preview

Below the field, the Settings screen shows the `robots.txt` the sales channel's storefront
serves, as **one block that is the file** — the same text, line for line, that a crawler
downloads:

- the lines the storefront generates come first, with its own `Sitemap:` line, labelled
  **Generated by the storefront · read-only**. They are the storefront's, and the Admin UI asks
  the storefront for them each time rather than keeping a copy that could go stale;
- then a blank line, then your lines, marked with a bar on the left and labelled **Your
  instructions**.

The heading says which file you are looking at. With nothing unsaved it is **robots.txt as
served now**. As soon as the field differs from what is saved, the block follows what you type
and the heading becomes **robots.txt after saving** — the file the storefront will serve once
you save; until then it keeps serving the previous version, and the preview says so. Previewing
changes nothing the storefront serves.

The preview is of the sales channel chosen at the top of the Settings screen. Under **All
channels** it shows the result for one channel you pick in the preview, and names the channels
that have a value of their own — the text for all channels does not reach those, and picking
one of them shows the file that channel serves instead. An administrator who may not list sales
channels is shown the system default channel.

On a sales channel whose *Default robots* is `NOINDEX`, the preview says that `robots.txt`
stays open on purpose, and warns when your text forbids every crawler to fetch anything
(`Disallow: /`) — see [why `robots.txt` stays open](#why-robotstxt-stays-open).

An administrator who may see settings but not change them sees the preview too.

#### When the preview cannot show the file

The preview never shows rules it did not just obtain. In each of these cases your own text is
still shown, on its own, and saving works as usual:

| The preview says | What it means | What to do |
| --- | --- | --- |
| *The storefront could not be reached* | The storefront did not answer within three seconds, refused the connection, answered with an error or a redirect, or answered something that is not a plain-text `robots.txt` | Check that the storefront is running and that the channel's **Storefront URL** is its real address — the address the storefront itself answers at, not one that redirects to it. **Check again** asks once more. The server log names the reason |
| *This sales channel has no storefront address configured* | Neither the channel's **Storefront URL** setting nor `STOREFRONT_BASE_URL` is set, so there is no address to ask | Set **Settings → Sales channels → Storefront URL** for the channel |
| *This storefront did not confirm that it supports custom instructions* | The storefront answered with a `robots.txt`, but without the header by which a current storefront identifies itself. Most often it runs a version from before this feature, which serves only its generated rules — shown as the file — and ignores your text and *Default robots*. A proxy that removes the header, or a storefront that was updated only in part, looks the same | Update the storefront — see [a storefront scaffolded before this feature](#a-storefront-scaffolded-before-this-feature) — and check with `curl -sI <storefront>/robots.txt` that `X-Endora-Crawler-Files` arrives. A matching message appears on the *Default robots* row |
| *This address is shared by every sales channel* | The address comes from `STOREFRONT_BASE_URL`, one address for all channels, so the preview is of that shared storefront | Nothing, on an instance with one storefront. With a storefront per channel, set each channel's **Storefront URL** |

#### What the backend asks the storefront

To show the generated rules, the backend makes one request to the channel's storefront:
`GET <origin of the channel's storefront address>/robots.txt?part=system`, with the channel's
code in `X-Sales-Channel`. It is made only for a signed-in administrator who may read settings,
only to the configured address — nothing the administrator's browser sends is part of it — and
only to the address's origin: a path or query in the configured address is not used, because a
`robots.txt` lives at the root of a site. It follows no redirect, waits at most three seconds,
reads at most 512 KiB, accepts only `text/plain`, and sends no cookie and no credentials. Nothing
it receives is stored.

The storefront must therefore be reachable **from the backend** at the configured address. A
storefront that is public but not routable from the backend's network shows as unreachable in
the preview and is otherwise unaffected.

### The size limit

A text may be at most **64 KiB** (65 536 bytes of UTF-8 — a letter outside ASCII counts as two
bytes or more). A larger text is refused when it is saved, with a message that names the limit,
and the text saved before stays in force. Search engines read only the first 500 KiB of a
`robots.txt`; the limit keeps the whole file far inside that.

### Do not use it to leave search results

`robots.txt` controls what a crawler may **fetch**. It does not control what a search engine
**lists**. A page that may not be fetched can still appear in results — by its address alone,
without a description — when other sites link to it.

To take a storefront out of search, set *Default robots* to `NOINDEX`. And do not add
`Disallow: /` on top of that: a crawler that may not fetch a page never reads the `noindex` on
it, so the rule that looks like the stronger one switches the working one off. Nothing written
here can make a page that declares `noindex` indexable; it can only stop crawlers from seeing
that it does.

### Behind a proxy or a CDN

The file is different for each sales channel, and the storefront learns the channel from the
`X-Sales-Channel` request header. It sends the file with `Cache-Control: public, max-age=60` and
`Vary: X-Sales-Channel`. Two things follow for what stands in front of a storefront that serves
more than one channel:

- the reverse proxy must set `X-Sales-Channel` itself, per host, and must not pass through a
  value a visitor sent — otherwise a visitor chooses whose file they are shown;
- a shared cache that ignores `Vary` on such a header must include the header in its cache key,
  or not cache `/robots.txt` at all — otherwise one channel's file is served for another.

A storefront that serves a single channel needs neither; its proxy can remove the header.

### How long a change to the file takes

The storefront asks the backend for a channel's text at most once a minute and lets a crawler
keep the file for another minute, so a saved change is served within about two minutes. Search
engines fetch `robots.txt` on their own schedule, usually about once a day.

### When the text cannot be read

A storefront that has read a channel's text once goes on serving that version for as long as
the backend cannot be reached. A storefront that has not — one started while the backend was
down — answers `robots.txt` with `503` and `Retry-After: 120` until its first successful read,
instead of serving the generated rules alone.

That is deliberate, and it differs from what pages do. A `robots.txt` answered with `200` is a
complete statement of what may be fetched, so a file that silently left out your `Disallow`
lines would be permission you did not give. A search engine reads a `503` as "ask again later"
and goes on using the copy it already has. No customer reads this file, so nothing a customer
sees depends on it.

The first read of a channel after a start is waited for, up to two seconds — and a request
for `robots.txt` makes two such reads one after the other, the channel's default robots policy
and then its text, so against a backend that accepts connections and does not answer the first
request can take four to five seconds. The storefront then does not ask again for five seconds and
answers at once. While the `seo` module is switched off, and against a backend that does not
have this feature, the storefront serves the generated rules alone with `200` — those are
answers, not failures. With `seo` off they have no `Sitemap:` line.

### Reading the text from a custom storefront

`GET /api/v1/storefront/seo/crawler-files` is public and resolves the sales channel as
`robots-policy` does:

```json
{
  "data": {
    "index": true,
    "follow": true,
    "robotsTxtCustom": "User-agent: GPTBot\nDisallow: /\n",
    "llmsTxtAdditional": "## About\n\nWe sell bolts.\n",
    "shop": { "name": "Endora Demo" },
    "anonymousAccess": true,
    "sitemapUrl": "https://shop.example.com/sitemap.xml"
  }
}
```

`robotsTxtCustom` and `llmsTxtAdditional` are the texts resolved for the channel, exactly as
stored — the backend changes no character of them, line breaks included. `index` and `follow`
repeat the channel's policy, and `shop.name` is its configured shop name or an empty string.
`anonymousAccess` is `false` on a store closed to anonymous visitors — see
[on a store closed to anonymous visitors](#on-a-store-closed-to-anonymous-visitors); a backend
from before that setting does not send it, and its absence means `true`. Unlike every other
anonymous read of such a store, this one is answered. `sitemapUrl` is the address of the
channel's sitemap index, which the `Sitemap:` line of `robots.txt` and the sitemap link of
`llms.txt` name; it is `null` when the channel advertises no sitemap (see
[channels without a sitemap](#channels-without-a-sitemap)), and a backend from before the sitemap
index does not send it. The
schema is `storefrontCrawlerFilesResponseSchema` in `@endora-commerce/contracts`, which also
exports `composeCrawlerFile(base, extra)` — the function the reference storefront joins what it
generates and the text with — and `CRAWLER_TEXT_MAX_BYTES`.

The answer is sent with `Cache-Control: no-store`. Treat the statuses as for `robots-policy`:
`503` `MODULE_DISABLED` and `404` mean there is no custom text; anything else, a `500` included,
means it could not be read, and a `robots.txt` should then be the last version you served, or a
`503` — not a file without the text.

**The parts of the answer fail apart.** A stored value that cannot be served takes a row written
around the settings API, and what the endpoint does with one depends on which file needs it:

- unreadable `robots.txt` instructions — not a text, or longer than can be saved — fail the whole
  answer with `500`, rather than answer an empty text;
- an unreadable *Default robots* value, or unreadable `llms.txt` content, is **named** in an
  extra member, `"unreadable": ["policy"]` or `["llmsTxtAdditional"]`, and the rest is answered.
  `index` and `follow` are then both `false`, and `llmsTxtAdditional` is then empty; neither is to
  be taken for the stored value.

So a `robots.txt`, which needs neither, is still served on a channel whose *Default robots* row
holds something nobody can interpret, and an `llms.txt`, which needs both, is not: answer it with
a `503` while either is named. The member is absent when everything was read; ignore names you
do not know. `robots-policy` itself keeps answering `500` for such a row, so pages keep the
directive they last knew.

The reference storefront's `robots.txt` also answers `GET /robots.txt?part=system` with its
generated rules alone, and its `llms.txt` answers `GET /llms.txt?part=base` with its generated
part alone — both sent with `Cache-Control: no-store`, because each is the file without the
operator's text at an address a cache could mistake for the real one — and it marks every answer
of either file with an `X-Endora-Crawler-Files: 1` header.

## Additional `llms.txt` content

`llms.txt` is a plain-text file at the root of a site that tells AI assistants what the site is
and where its public content starts — a newer and less settled convention than `robots.txt`
([llmstxt.org](https://llmstxt.org)). The storefront serves one for each sales channel, at `/llms.txt`, and
**Settings → SEO → Additional llms.txt content** is text it adds to that file. The setting is
empty by default, and the file is then the generated part alone.

### What the file contains, and in what order

1. **The part the storefront generates**: the shop's name as a heading, links to its main public
   pages — the home page, the catalog, the contact page, the blog — and a link to the channel's
   sitemap, each with a full address. When the channel's default language has a path prefix, the
   pages are linked under it (`/pl/catalog`), so no link answers with a redirect.
2. **A blank line.**
3. **Your text**, as you wrote it — a description of the shop, links to the pages you most want
   an assistant to read, anything the convention allows.

For example, with a short description saved for a channel:

```text
# Endora Demo

## Pages

- [Home](https://shop.example.com/)
- [Catalog](https://shop.example.com/catalog)
- [Contact](https://shop.example.com/kontakt)
- [Blog](https://shop.example.com/blog)

## Sitemap

- [Sitemap](https://shop.example.com/sitemap.xml)

## About

We sell industrial fasteners to businesses across Poland.
```

The shop's name is the **Shop name** setting of the sales channel; a channel without one is named
by the storefront's host. The generated part lists only pages that are public and may be indexed
— the fixed pages of the sitemap's `sitemap-pages.xml`, then the blog — and never an address
`robots.txt` closes to crawlers (the cart, the checkout, the account, the sign-in pages) or the
search page, which is never indexed. A listed page that is not there at the moment is left out:
the blog link is not written while the `blog` module is switched off or the channel has no blog.
The blog link names the address the blog is served at in the channel's default language, with its
language prefix and blog prefix, so it answers without a redirect.
The page links use the channel's storefront address: its **Storefront URL** setting, else the
backend's `STOREFRONT_BASE_URL`, reduced to its origin — the same origin the channel's sitemap
lists and its pages name in their canonical links. A storefront that serves several sales
channels on several hosts names each channel's own host in its file. Only when neither is set do
the links use the storefront's build-time `NEXT_PUBLIC_SITE_URL`. The sitemap link is the channel's sitemap as the backend advertises it, on the channel's own
storefront address, and the *Sitemap* section is left out when the channel advertises none. The
generated part is in English, and cannot be edited on the Settings
screen.

Your text is served **as written**, on the same terms as the `robots.txt` instructions: every
character is kept, line breaks are served as line feeds, the file ends with exactly one, and a
byte order mark at the very start is left out. Like any setting it takes a value for all sales
channels and a value per channel, a channel's own value wins — an empty one included — and one
channel's text is never served in another channel's file. **Reset** removes the channel's own
text. Changing it takes `settings:write` and is recorded in the audit log. The text may be at
most **64 KiB**, the limit of the `robots.txt` instructions, and a larger one is refused with a
message that names the limit.

### When no `llms.txt` is served

**A sales channel whose *Default robots* is `NOINDEX` has no `llms.txt`**, whatever the
additional content holds: the storefront answers `/llms.txt` with "not found". A shop that asks
search engines to stay away does not at the same time invite AI assistants in. The text is kept
and is served again as soon as the channel allows indexing. `NOFOLLOW` alone withdraws nothing.

The file is also not served while the `seo` module is switched off — see
[when the module is switched off](#when-the-module-is-switched-off).

This is the one place where the two files differ. `robots.txt` is served in every state, and
stays open on a `NOINDEX` channel on purpose; `llms.txt` is withdrawn.

### The preview

Below the field, the Settings screen shows the `llms.txt` the sales channel's storefront serves,
in the same way as [the `robots.txt` preview](#the-preview): **one block that is the file**, the
generated lines first and your lines marked with a bar and labelled **Your content**, under a
heading that says **llms.txt as served now** or — while the field differs from what is saved —
**llms.txt after saving**. The channel picker under **All channels**, the note about channels
with a value of their own, and the messages for a storefront that cannot be reached or has no
address configured are the same as there.

On a sales channel whose *Default robots* is `NOINDEX` there is no file to show, and the preview
says so instead: **llms.txt is not served**, with the reason. Changing *Default robots* back and
saving it brings the block back.

*This storefront did not confirm that it serves llms.txt* means that the storefront answered
without the header by which a current storefront identifies itself — most often because it runs
a version that has no `llms.txt` at all. See
[a storefront scaffolded before this feature](#a-storefront-scaffolded-before-this-feature).

To show the generated part the backend asks the channel's storefront for
`/llms.txt?part=base`, under exactly the rules given under
[what the backend asks the storefront](#what-the-backend-asks-the-storefront). One difference in
what the answer tells an administrator who may read settings: when the configured address
answers "not found" without the storefront's header, this preview says that the storefront did
not confirm that it serves the file, rather than that it could not be reached — so an address
where some web server answers can be told from one where nothing does.

### How long a change takes, and when the file cannot be read

As for `robots.txt`: a saved change — to the text, or to *Default robots* — is served within
about two minutes, and the file is sent with `Cache-Control: public, max-age=60` and
`Vary: X-Sales-Channel`, so what stands [in front of the storefront](#behind-a-proxy-or-a-cdn)
has to treat `/llms.txt` as it treats `/robots.txt`. A "not found" answer is sent with
`Cache-Control: no-store`.

A storefront that has read a channel's configuration once goes on serving that version of the
file while the backend cannot be reached. One that has not answers `/llms.txt` with `503` and
`Retry-After: 120` until its first successful read — never a file without your text, and never a
file on a channel that may have been set to `NOINDEX`.

## On a store closed to anonymous visitors

A sales channel whose *open to anonymous visitors* switch is off answers every anonymous visitor
with the sign-in page — a crawler is one. There is nothing on it to fetch, list or read, and it
has no sitemap. Its `robots.txt` and `llms.txt` are still served, and say exactly that:

- **`robots.txt`** closes the whole store to every crawler, and names no sitemap:

  ```text
  User-Agent: *
  Disallow: /
  ```

- **`llms.txt`** names the store, as the generated part does, and says that its content is for
  signed-in customers. It lists no page and no sitemap:

  ```text
  # Endora Trade

  > The content of this store is available to signed-in customers only.
  ```

**The closed store wins over the settings.** Neither the custom `robots.txt` instructions nor the
additional `llms.txt` content is served on a closed store: a group written for one crawler would
replace `Disallow: /` for that crawler and open the store to it, and the additional content
would point at pages nobody can read anonymously. Both texts are kept, and are served again as
soon as the store is opened to anonymous visitors. For the same reason *Default robots* has no
say in either file here: a `NOINDEX` closed store still has its `llms.txt`, because that file
invites nobody anywhere.

The switch reaches the files on the same terms as any other change — within about two minutes.
A store that is open to anonymous visitors serves both files exactly as described above. While
the `seo` module is switched off the storefront cannot tell a closed store from an open one, and
serves the generated `robots.txt` and no `llms.txt`, as it does on every store.

The previews on the Settings screen do not take a closed store into account yet: they show your
text joined to the generated part, while a closed store serves the file above without it.

## What decides what a page tells search engines {#page-head-order}

Several settings and modules decide what a storefront page tells search engines: whether it may be
listed (its robots directive), which address it names as its canonical, which other language
versions it names (`hreflang`), and whether the sitemap lists it. This table puts them together.
Find your case, from the top: **the first row that matches decides**. Two settings are added on top
of whatever row decides, and are listed below the table. Each row links to its full rules.

| Case | Robots directive | Canonical address | Other language versions | Sitemap |
| --- | --- | --- | --- | --- |
| The sales channel is closed to anonymous visitors | — every anonymous visitor, a crawler among them, gets the sign-in page | — | — | No sitemap |
| The address is the source of a redirect rule, or a former address of a product, category or post | — the visitor is redirected, or gets `410` with `X-Robots-Tag: noindex` | — | Other pages do not name this address as one of their language versions | Left out |
| A search page, or the catalogue with a search phrase (`/catalog?q=…`) | Not listed, links followed | None | None | Never listed |
| A category or the catalogue with two or more filters ([*Do not index filtered listings*](#filtered-listings) at its default) | Not listed, links followed | None | None | Not listed |
| A filter landing page that lists no product (the *Filter landing pages* module page, *Search engines*) | Not listed, links followed | None | None | Not listed |
| A page set to stay out of search in this language ([details](#page-robots-and-canonical-precedence)) | Not listed | None | None | Left out in this language; its other languages stop naming it |
| A page that names a canonical page which [applies](#page-robots-and-canonical-inactive) | Listed | The chosen page, in the same language | None | Left out in this language; its other languages stop naming it |
| Page 2 or later of a category, the catalogue or a filter landing page, without filters and in the default order (the *Filter landing pages* module page, *Page numbers*) | As page 1's own settings say (the rows above); otherwise listed | Itself, at 24 products per page; the page without a number at another page size | None | Only page 1 is listed |
| A category or the catalogue with one filter, another sort order, or *Next page* | Listed | The listing without filters | Those of the listing without filters | Only the listing without filters is listed |
| Any other page | Listed | Its own address | Every language version that can be opened, except one kept out of search, one that points to a canonical page, or one whose address a redirect rule covers (the *URL redirects* module page, *Sitemaps*) | Listed in every such language |

**Added on top, whatever the row:**

- [*Default robots*](#search-engine-robots), when it restricts something, is added to every page of
  the channel. It only adds a restriction: no page can undo it, and it removes no canonical address
  and no language version. With `NOINDEX` the channel has no sitemap.
- A page set **not to follow links** adds "do not follow my links" and changes nothing else.

When a language version is left out, the version in the default language included, the others no
longer name it, and they name no `x-default` when it was the default language's. A page in only one
language, from the start or once the others are left out, names no language versions at all, neither
itself nor `x-default`, as its sitemap entry names none.

**When `seo` is switched off**, the page's own settings, *Default robots* and *Do not index filtered
listings* are withdrawn, there is no sitemap, and former addresses of products, categories and posts
no longer redirect; the rules of *URL redirects* still apply. The
search page, the catalogue with a search phrase and an empty filter landing page stay out of search,
because the storefront's route says so itself.

## Robots directive and canonical page of a single page {#page-robots-and-canonical}

*Default robots* speaks for a whole sales channel. Two settings speak for one page — a product, a
category or a CMS page, in one language:

- **The robots directive** says whether search engines may list the page, and whether they should
  follow its links. Choose *Keep out of search, follow links (NOINDEX, FOLLOW)* for a page you need
  for navigation but not in search results: a category that only groups two or three products, a
  page kept for one campaign. Visitors can still open the page, and search engines still reach the
  pages it links to. The choices that do not follow links are for the rare page whose links should
  not count.
- **The canonical page** names the page search engines should show instead of this one. Use it for a
  near-duplicate: two products that differ only by pack size, a CMS page copied for a campaign. The
  page stays open and can still be bought; search engines are asked to list the chosen page in its
  place.

Leave both on *Not set* unless you have a reason. A page with nothing set says what it said before
these settings existed.

### Where to set them {#page-robots-and-canonical-where}

- **A product**: in the product editor, on the SEO tab, in the *Indexing* group. The settings follow
  the editor's scope — all sales channels, one sales channel, or one sales channel in one language —
  and the narrowest value wins. The group shows the value *In force here* and where it comes from:
  *Set here*, *From the sales channel* or *From all sales channels*. For all sales channels nothing is
  inherited, so *Not set* there means that search engines may list the page and that it is its own
  canonical page. Both settings are saved with the product, by its one *Save*, and recorded in the
  same audit entry as the product's other changes.
- **A category or a CMS page**: on the SEO screen, in the *Indexing* section below a language's meta
  tags. A value is for that language on every sales channel, and it is saved with the fields above
  it, as one entry in the audit log. The language is one of the sales channels' languages. A language
  no sales channel uses any more is offered only while this page has an override in it, so that you can
  remove it with *Use inherited*.

Below the fields, *Where the canonical page applies* lists every sales channel and language that
shows the page: whether the canonical page applies there, and whether that language version is *Left
out of the sitemap*. The list shows the saved settings, so save to update it. When a page set to stay
out of search also names a canonical page, the editor warns that the canonical page has no effect.

### What wins when settings disagree {#page-robots-and-canonical-precedence}

Read the table from the top. The first row that matches decides, except that *Default robots* and
*do not follow links* are added on top of whatever the other rows decide. For every case a page can
be in, filters, page numbers and redirects included, see [What decides what a page tells search
engines](#page-head-order).

| When | What the page tells search engines |
| --- | --- |
| The sales channel is closed to anonymous visitors | Nothing. Every anonymous visitor, a crawler among them, gets the sign-in page, so the page's settings are never read |
| *Default robots* restricts something | It applies to every page of the channel, on top of everything below. A page set to *Show in search* cannot undo it. It removes no canonical page and no language versions |
| The page is set to stay out of search | "Do not list me", with no canonical page and no other language versions. This wins over the canonical page. That language version leaves the sitemap, and the page's other languages stop naming it |
| The page names a canonical page that applies | The chosen page's address, in the same language, is the page's canonical address, and the page names no other language versions. That language version leaves the sitemap, and the page's other languages stop naming it |
| The page names a canonical page that does not apply | As if it were set to *This page*: its own address and its own language versions |
| The page is set not to follow links | "Do not follow my links" is added in every case. On its own it changes nothing else: the page stays listed, with its own address and language versions |
| A filtered or re-sorted view of a category | The category's settings apply to every view of its listing: kept out of search when the category is, pointing at the canonical category when that applies. Otherwise the view keeps its own rules, as before |
| Page 2 and later of a category | The same: the category's setting decides for every page number. Otherwise the numbered pages keep their own rules |

A setting in one language leaves the other languages alone. A category kept out of search in Polish
only stays listed in English, and its English version no longer names the Polish one as a language
version. When that language is the channel's default language, the other versions also stop naming
a default version.

Search pages and the catalogue listing are not affected by either setting.

### When a canonical page does not apply {#page-robots-and-canonical-inactive}

A canonical page applies only where it can really be shown instead. It is checked on every sales
channel, in every language, each time the page is shown, and it is never followed further than one
step. When it does not apply, the page keeps its own address, and *Where the canonical page applies*
says why:

| The list says | Why |
| --- | --- |
| *Does not apply: the chosen page no longer exists* | It was deleted or archived, or it is a CMS page while CMS is switched off |
| *Does not apply: visitors cannot open the chosen page here* | It is not published or not active, not on this sales channel, not shown in this language, outside its publication window, or not shown to anonymous visitors |
| *Does not apply: the chosen page is kept out of search* | Its own robots directive keeps it out of search in this language |
| *Does not apply: the chosen page points to another canonical page* | It has a canonical page of its own, other than *This page*, whether or not that one applies. Two pages that point to each other therefore both keep their own address |
| *Does not apply: the address redirects* | The address is a former address of the chosen page, or a redirect rule of the URL redirects module sends it elsewhere |
| *Does not apply: it points to this page* | The typed path is this page's own address |
| *Does not apply: the path is in another language* | The typed path belongs to another language — see the next section |
| *Does not apply: this page is kept out of search* | The page's own robots directive wins over its canonical page |

Where it applies, the list says *Applies:* with the address used. *No canonical page set* means
there is nothing to apply, and *No sales channel shows this page in this language.* means there is
nowhere to apply it.

Whether the chosen page can be opened is reported, not refused, because it can change at any time.
Saving refuses only what can never work: a page that points to itself, a chosen page that no longer
exists, and a path that is not a plain storefront path — a full address with `https://`, a path with
`?` or `#`, a path reserved by the system such as `/api/…`, or a path longer than 2,048 characters.

### Choosing a page or typing a path {#page-robots-and-canonical-target}

Choose a product, a category or a CMS page whenever you can. A chosen page keeps working when its
address changes, applies in every language it is shown in, and is checked as described above.
Listing CMS pages in the editor takes CMS switched on and permission to read CMS pages; without
them the editor says so and keeps a CMS page already chosen.

Type a storefront path only for a page that is none of these, such as a blog post. Write it as it
appears in the address bar after the shop address, language prefix included: `/en/c/drills`.

- **A path belongs to one language**: the one its prefix names, or the channel's default language
  when it has no prefix. In every other language it does not apply. A path set for a product in all
  languages therefore works in one language only; choose the page instead.
- **A path is checked as the page whose address it is.** On each sales channel, in the path's
  language, a path that is the current address of a product, a category or a CMS page is treated
  exactly as if that page had been chosen, and the list says *Resolves to* and
  gives the page's type and name; where the name cannot be read, it gives the type alone. Its own address is then used, so letter case and a trailing slash in what you typed do not
  matter. The same path can be a page's address on one sales channel and not on another, and a page
  that takes the address later is recognised without a new save.
- **A path is never rewritten.** When the page's address changes, the path becomes its former
  address, which redirects, and the canonical page stops applying. A chosen page would have followed
  the change.
- **A path that is no product, category or CMS page address** is used as you typed it and marked
  *Applies, not checked against a page*. Whether that page can be opened and listed cannot be
  checked, so make sure it can.

### The home page {#page-robots-and-canonical-home}

The home page has no robots directive and no canonical page of its own. A CMS page chosen as the
home page keeps its settings, but they have no effect while it is the home page: its own address
leads to the home page. Each sales channel chooses its own home page, so on the other channels the
settings still apply. The SEO screen says where they have no effect, and they apply there again once
another page becomes the home page.

As a canonical page, the CMS page chosen as the home page stands for the home page in the page's
language, such as `/` or `/en`. You can also type `/` or `/en` as a path.

### How long a change takes {#page-robots-and-canonical-timing}

- **On the storefront**, saving drops the storefront's cached copy of the page's settings, so the
  change is on the next request once the storefront's revalidation is configured
  (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`), and within five minutes otherwise.
- **When a chosen page changes** — its address, its status, its own settings, or its deletion — the
  pages that chose it follow at once, on the same terms. Pages that name it by a typed path follow
  within five minutes, and so do all of them when its publication window opens or closes.
- **The sitemap** follows on its own schedule: see [pages kept out of search](#pages-kept-out-of-search)
  and [when it is built](#when-it-is-built).
- **Search engines** apply a change when they next visit the page, which can take days or weeks.

### Copying a product {#page-robots-and-canonical-copy}

Duplicating a product copies its metadata, but not its robots directive or its canonical page. A
copied "stay out of search" would silently hide the new page, and a copied canonical page would
point it at the original's choice.

### When the module is switched off {#page-robots-and-canonical-off}

Switching `seo` off makes every page say what it would say with nothing set. Nothing is deleted, and
every setting applies again when the module is switched back on. While it is off, the SEO screen is
not available, and a product save that changes either setting is refused, as is any change to SEO
fields.

### Who may change them {#page-robots-and-canonical-permissions}

Changing them takes `catalog:write`. An administrator with `catalog:read` alone opens the SEO screen
read-only: the meta tags, both settings and where they apply are shown, every field is locked, and
there is no button to save or to remove an override. The sitemap card, whose requests take
`catalog:write`, is not shown. CMS pages are offered only to an administrator who also has
`cms.read`, because the screen shows the page's own texts, a draft's included. Without
`sales_channels:read`, the list of where a canonical page applies gives each sales channel's code
instead of its name.

In the product editor, an administrator who may see a product but not change it sees both settings
read-only, like the product's other SEO fields.

### For a custom storefront {#page-robots-and-canonical-custom-storefront}

The settings have an effect only in a storefront that reads them. The reference storefront reads them
on the product, category and CMS pages (`storefront/lib/api/seo-directives.ts` and
`storefront/lib/seo/page-head.ts`, called from `storefront/app/(catalog)/p/[slug]/page.tsx`,
`storefront/app/(catalog)/c/[slug]/page.tsx` and `storefront/app/(content)/[...slug]/page.tsx`). The
sitemap follows them whatever the storefront does, because the backend builds it.

**The read.** `GET /api/v1/storefront/seo/directives/:entityType/:entityId`, where `entityType` is
`product`, `category` or `cms_page`, resolves the sales channel from the request's `X-Sales-Channel`
header, or the system-default channel when there is none, and the language from `?language=`, else
from `Accept-Language`, each matched against the channel's languages:

```json
{
  "data": {
    "entityType": "category",
    "entityId": "8c0f2a4e-0d7b-4f6e-9a51-3f2d1c9b7e10",
    "language": "pl",
    "defaultLanguage": "en",
    "robots": { "index": false, "follow": true },
    "canonicalPath": null,
    "excludedLanguages": ["pl"]
  }
}
```

- `robots` is the page's own directive at that language, `null` when none is set.
- `canonicalPath` is the address of the canonical page where it applies, in that language and with
  its language prefix; `null` when none is set or it does not apply.
- `excludedLanguages` are the languages in which the page stays out of search or has a canonical page
  that applies. Name none of them as a language version of the page, and drop the default version
  when `defaultLanguage` is among them.
- Languages are spelled as the channel spells them. The schema is
  `storefrontPageDirectivesResponseSchema` in `@endora-commerce/contracts`; ignore members you do not
  know.

These answers mean "no directives": render the page's own head, exactly as without this feature.

| Answer | Means |
| --- | --- |
| `404` | The channel does not serve that page or that language to an anonymous visitor, the module that owns the page is off, or the backend is older than this feature |
| `503` `MODULE_DISABLED` | `seo` is switched off |
| `403` `SALES_CHANNEL_SIGN_IN_REQUIRED` | The sales channel is closed to anonymous visitors: its pages are not public, so neither are their heads |

Treat any other failure the same way: a head is an addition to a page that must still render.

**Read it anonymously, always.** Never send a buyer's session with this read. The reference
storefront keeps the answer for five minutes in its shared cache under
`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)` (`seo:directives:<type>:<id>`),
which `seo` revalidates through the storefront's revalidation endpoint when the page's settings or its
chosen page change. An answer stored under a shared tag is served to every visitor and every crawler,
so it must never be one a buyer's session produced: on a closed store it would publish the head of a
page that is not public. If you cache the read, cache only the anonymous answer.

**`resolvePageHead`.** `@endora-commerce/contracts` exports the one function that combines the page's
own head with the answer, so a custom storefront applies the same table as the reference storefront.
It is pure and imports nothing:

```ts
import { resolvePageHead } from '@endora-commerce/contracts';

const head = resolvePageHead({
  own: {
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  },
  directives, // the answer's robots, canonicalPath, excludedLanguages and defaultLanguage, or null
});
// head.robots    — null: emit no robots tag of the page's own; else { index, follow }
// head.canonical — null: emit no canonical link
// head.languages — null: emit no language alternates
```

`own` is the page's canonical address and its alternates, keyed by language code and `x-default`.
Pass `directives: null` after any of the answers above, and for the home page, which has no
directives; the result is then `own` unchanged. `routeNoindex`, `listingNoindex` and `emptyLanding`
are optional inputs for a route that is itself kept out of search. Keep *Default robots* where it is
— the middleware's header and the layout's own robots tag — and emit the page's tag only when
`head.robots` is not `null`; a crawler applies the most restrictive of them. The shared test vectors
are `PAGE_HEAD_VECTORS` in `@endora-commerce/contracts/seo-page-head.vectors`.

Pass the alternates through the channel's public URL redirect map before you pass them as `own`:
leave out every language whose address a public rule covers, and the `x-default` together with the
default language, as the reference storefront does in `lib/seo/hreflang-redirects.ts`. The sitemap
leaves those languages out too; the *URL redirects* module page, *Sitemaps*, describes the rule.

## Meta-tag resolution

### Products: Global, Channel, Channel × language

A product's metadata — title, description, Open Graph title, description and image — follows the
product scopes:

| Scope | Addressed by | Applies to |
| --- | --- | --- |
| Global | neither | every sales channel and language |
| Sales channel | `channelId` | every language of that channel |
| Sales channel × language | `channelId` and `languageCode` | that language in that channel |

There is no language-only product scope; the upgrade removes the product overrides that were
stored per language only (see *Upgrading* below). Each field is resolved on its own, from the
narrowest scope that holds it: Channel × language, then Channel, then Global, then the value
derived from the product — its effective name and description at that channel and language. A
field stored deliberately empty at a scope stops the chain there, and the page then uses the
derived value.

**Edited in the product editor.** The product editor's SEO section shows each field at the
editor's scope, with "Use value from *parent scope*", and saves it with the rest of the product
in one Command (`product.scoped_values.save`) — one audit entry whose cells are named
`seo:<field>@<scope>`. The title and the Open Graph title take at most 160 characters, the
descriptions 400 and the image URL 2 048; an image URL is an `http(s)` URL without user
information. A refused field refuses the whole save. The generic `PUT` and
`DELETE /api/v1/admin/seo/meta/product/:id` answer `422 VALIDATION_FAILED`
(`reason: product_seo_saved_with_product`); the SEO screen's editor links to the product editor
for a product. While `seo` is switched off, a product save that names SEO fields is refused with
`503 MODULE_DISABLED`; one that does not is unaffected. Duplicating a product copies its metadata
at every scope. The same tab holds the product's robots directive and canonical page, at the same
scopes: see [robots directive and canonical page of a single page](#page-robots-and-canonical).

**Reading it.** `GET /api/v1/admin/seo/meta/product/:id` (`catalog:read`) answers, at the
scope named by `channelId` and `languageCode`, each field's own value or its inheritance, the
resolved metadata and the source of each value. A language without a channel is refused with
`422 VALIDATION_FAILED`; a channel the product is not in, or a language the channel does not
offer, with `422 SCOPE_INVALID`.

**For other modules.** `seoProductMetaWritePort` reads and writes a product's metadata at any
scope on the caller's transaction, without an audit entry of its own; `catalog`'s save and
duplicate are its callers, and they check the scope first.

**The product page serves them.** The storefront's product page takes its title, description and
Open Graph tags from this resolution at the request's sales channel and language, with its own
address as `og:url`. While `seo` is switched off the page shows the derived metadata, and every
override comes back when the module is switched on.

**Only an image a link preview can fetch.** Every storefront page names an Open Graph image only
when its address is an `http(s)` address, after a relative address is resolved against the page's
origin, as the sitemap lists images. A product whose resolved image is not one, such as an inline
SVG placeholder (`data:image/svg+xml,…`), names its next image that is: its other gallery images in
order, then its other images. With none, the page has no `og:image` and no `twitter:image`. The
product's structured data names the same images, and its own address, and leaves out an empty
description.

**The offer says the availability the page shows.** In a product's structured data, the offer's
`availability` is `InStock`, `OutOfStock`, or `BackOrder` for a product that may be ordered with no
stock left. A product whose stock is not tracked is `InStock`. While `inventory` is switched off, or
the stock cannot be read, the page shows no stock and the offer names no `availability`. The
storefront adds it: the `structuredDataJsonLd` of `GET /api/v1/catalog/products/:idOrSlug` names none.
A storefront of your own takes it from `GET /api/v1/storefront/inventory/stock/:id`.

### Categories and CMS pages

A category's or CMS page's override sits at a language (`locale`) and applies in every sales
channel; a request naming no language is the `en-US` override. A `channelId` on a category or a
CMS page is refused with `422 VALIDATION_FAILED`. Each field is resolved from the language's
override, then from the page itself: a category's name, or a CMS page's own meta title and
description in that language (without a meta title, the page's name in that language; never
another language's text). A category has no description of its own: without an override the
screen shows none, and the storefront's category page has none. The screen shows an empty value
as "—". An override never answers for another language.

**In the admin.** The SEO screen's meta-tag editor loads a category's or a page's language as soon
as it is chosen (**Load** reads it again). Leaving a language with unsaved changes asks first, and
**Use inherited** asks before it removes the override shown.

**The storefront serves them.** A category page and a CMS page take their title, description and
Open Graph title, description and image from these overrides at the language the page is served
in, field by field; a field without an override keeps the page's own value — the category's name
as the title and the Open Graph title, the CMS page's own meta title, description and sharing image.
A category page always has Open Graph tags: its name and address, with or without an override. A
category without a
description override, and a CMS page with neither an override nor a meta description, has no
description: the shop's general sentence is never shown as theirs. A CMS page selected as
the home page carries its overrides at `/`, and there the general sentence fills a missing
description. Saving or removing an override drops the storefront's
cached copy of that category's or page's overrides, so the change is on the next request once the
storefront's revalidation is configured (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`), and within
five minutes otherwise. While `seo` is switched off both pages show their own metadata, and every
override comes back when the module is switched on. Overrides reach only pages a shopper can open
on the visitor's sales channel: a page published only on another channel, or a category under an
inactive one, shows nothing of them.

**Every change is audited.** Saving an override is one `seo_meta_override.upsert` entry in the
audit log, removing one a `seo_meta_override.delete` entry, each with the whole override before
and after. To put back an earlier version, save the values from the entry's *before* state.
Removing an override that does not exist changes nothing and writes no entry.

### Upgrading

The upgrade deletes every product override stored for a language without a sales channel — there
is no such scope any more. Category and CMS page overrides are unchanged. Re-enter at a channel
and language, or at Global, any product metadata that only a language override held.

A derived title is cut to at most 60 characters and a derived description to at most 160, at the
end of a word and with an ellipsis. A product's derived description follows the same rule.
The truncation lives in one helper so changes to the SEO budget happen in
one place.

## Undoing an import

An applied SEO metadata sheet — the category and CMS page overrides imported in the import/export
centre — can be undone as a whole, on the SEO screen under **Recent imports**. A products file has
no such undo: export the products file before an SEO import you may want to take back.

### Recent imports

The section lists the 20 most recent sheet imports, newest first: when the import ran, the file,
who imported it, how many overrides it created, updated and removed, and its status.

| Status | Meaning |
| --- | --- |
| *Can be undone* | **Undo import** is offered. |
| *Undone* | Every override the import touched is back as it was before the import. |
| *Partly undone* | The undo restored what it could and left the rest as they were: overrides changed since the import, and those of deleted pages. |
| *Can no longer be undone* | The import cannot be undone any more. |

An import older than the 20 most recent is no longer listed and can no longer be undone. Seeing
the list and undoing an import need the permission that the SEO editor of the same overrides needs
(`catalog:write`); without it the section says so and shows nothing.

### Undo an import

1. Open **SEO** — the command palette (⌘K / CTRL+K) finds it by "SEO import" — and go to **Recent
   imports**. After a sheet is applied, the import/export centre links straight to it.
2. On the import's row, choose **Undo import**. The dialog states what it is about to undo: the
   overrides the import created (they are removed again), updated (they are restored) and removed
   (they are recreated).
3. Choose **Undo import** in the dialog. The section then says how many overrides were restored
   and lists any it left as they are.

### What the undo restores

Every override the import created is removed, every override it updated is restored and every
override it removed is recreated — each with **every** value it held before the import, a robots
directive or a canonical override included. An override the import created that somebody has
deleted since is already as it was before, and counts as restored.

An override changed by somebody after the import — edited in the SEO editor, deleted, changed by a
later import or, for one the import removed, created again for the same page and language — is
**left as it is** and listed as a conflict: its page (the link, named by the page's key in the sheet
while the page exists and by its type and id once it is deleted, opens the SEO editor on it and moves to the editor), its language and why (*Changed since the import*, *Deleted since the import*). At most 1 000 conflicts
are listed; the rest are counted. The rest of the import is undone. The editor opens in the
conflict's language, and a second click on a link moves to the editor again.

An override whose category or CMS page was deleted since is left too, and listed as *Deleted since the
import*: a deleted page cannot be restored, so nothing uses the override any more.

The undo is one entry in the audit log, `seo_meta_override.import.revert`, naming the import and
the counts, and every override it changes reaches the storefront as a save in the SEO editor does.

### Once, or again

An undo that restored anything is final: the import becomes *Undone* or *Partly undone* and offers
no second undo. An undo that restored **nothing** — every override the import touched has changed
since — leaves the import as it was: it stays *Can be undone* (its undo status stays `none`), so it
can be undone later, for instance once the conflicting overrides have been put back. When the only
overrides left were those of deleted pages, the undo is final as well: the import becomes *Partly
undone*, because a deleted page cannot come back.

An import already undone, or no longer among the 20 most recent, is refused with *"This import was
already undone, or it is no longer among the 20 most recent."* (`409
SEO_META_IMPORT_NOT_REVERTIBLE`): the dialog closes, the section says so and the list is read
again.

### When a module is switched off

The list and the undo belong to `seo`, so they keep working while `import_export` is switched off;
only the link to the import centre goes. While `seo` is switched off the SEO screen is not offered
and both routes answer `503 MODULE_DISABLED`; the imports and what they need to be undone are kept,
and come back when the module is switched on.

### For a custom tool

- `GET /api/v1/admin/seo/meta-imports` — the 20 most recent imports, newest first: `id`,
  `createdAt`, `fileName`, `importedByAdminUserId`, `importedByName` (`null` while `admin_users`
  is switched off, or for an import nobody signed in ran), `counts` (`created`, `updated`,
  `removed`, `unchanged`, `refused`), `revertible`, `undoStatus` (`none`, `reverted`,
  `partially_reverted`) and `revertedAt`.
- `POST /api/v1/admin/seo/meta-imports/:id/revert` — answers `reverted`, `conflictCount`,
  `conflicts` (`entityType`, `entityId`, `language`, `reason`: `changed_since_operation` or
  `missing`) and `undoStatus`; `404 NOT_FOUND` for an unknown import.

Both need `catalog:write`.

## Sitemap

Each sales channel has its own sitemap: an **index** at `/sitemap.xml` on the channel's storefront
address, which names the channel's files. A file holds one type of page, and all language versions
of a page are in the same file. The types are products, categories, CMS pages and, with the `blog`
module, the blog; other modules can add their own ([extension points](#extension-points)). The
storefront's fixed pages, such as the home page, have a file of their own, `sitemap-pages.xml`.

The backend builds every file and stores it. The storefront serves the index and passes each file
through from the backend; it lists no product, category or page itself.

### The index and its files {#sitemap-index-and-files}

- **Names.** A file is `sitemap-<type>-<n>.xml`, numbered from 1 — `sitemap-products-1.xml`,
  `sitemap-products-2.xml`, `sitemap-blog-1.xml` — or `sitemap-pages.xml`. A type code is a
  lower-case letter followed by 1 to 23 lower-case letters or digits. The rule is
  `SITEMAP_FILE_NAME_RE` in `@endora-commerce/contracts`. Every file is at the root of the
  channel's storefront host, where the index names it.
- **The index** names `sitemap-pages.xml` first, then the other files by type code and number.
  Each file except `sitemap-pages.xml` carries its `<lastmod>`: when its content last changed. A
  type with nothing to list has no file, and a file with no address is never named.
- **Size.** A type is cut into files of about 10,000 addresses when it is built. A page's language
  versions are never split between two files. A file that grows to twice that size between two
  full builds makes the next build cut the type again, so no file comes near the protocol's limits
  of 50,000 addresses and 50 MB.
- **Addresses.** Each `<loc>` is the page's full address: the channel's storefront address, the
  language's path prefix and the page's effective URL key, percent-encoded. An address with a query
  string or a fragment is never listed, so a listing such as the catalog is listed at its bare
  address only, never with a search, filter, sort or page parameter. An address longer than 2,048
  characters is not listed either, as an entry or as an alternate. Each such address is left out
  and logged: *an address was left out of the sitemap*, with the reason.
- **Alternates.** A page listed in two or more languages names each listed version as an
  `xhtml:link` alternate, plus `x-default` at the default language's address without a prefix.
  When the default-language version is not listed, there is no `x-default`.
- **Images.** Only products carry an image: in each language, the image the product page's own
  social preview shows, as an `image:image` entry, and only when it is a public file with a full
  `http` or `https` address. No other gallery image is listed.
- **No `<changefreq>` and no `<priority>`.**

`<lastmod>` is the page's real modification time, as the module that owns it records it. It is
never the time of the build or of the request, and a page with no known time has none:

| Type | `<lastmod>` in a language is the latest of |
| --- | --- |
| Products | the product's last change, its sales channel values, its values for that channel and language, and its effective URL key there |
| Categories | the category's last change and its effective URL key in that language |
| CMS pages | the page's last change and its publication, once that is past; the same in every language |
| Blog posts | the post's last change and its publication |
| Blog categories | the category's last change |
| Blog index | the newest post it lists in that language; none while it lists no post |
| Fixed pages (`sitemap-pages.xml`) | none: they have no modification time |

### Channels without a sitemap

A channel advertises no sitemap, and its sitemap routes answer `404`, when:

| Reason (`reason`) | When |
| --- | --- |
| `closed` | The channel is inactive or closed to anonymous visitors |
| `noindex` | *Default robots* starts with `NOINDEX`, or its stored value cannot be read (logged as `seo.sitemap.robots_unreadable`) |
| `origin_unconfigured` | The channel has no storefront address: neither in its settings nor in `STOREFRONT_BASE_URL` |

This is decided on every request, so a change does not wait for a build. Such a channel's
`robots.txt` names no sitemap. The local development address the backend falls back to
(`sitemapOptions.baseUrl`) is never advertised. While the `seo` module is switched off, no channel
has a sitemap.

### What is listed

Only what an anonymous visitor can open:

- **Products** — a member of the channel, not archived or deleted, on in that channel language,
  inside the publication window, and admitted by the effective audience rule (the channel's, else
  the global one). A product off globally but on in the channel is listed; one switched off in the
  channel is not.
- **Categories** — active, with every parent active, and assigned to the channel. A channel with no
  category assignments has all of them. A former spelling of a key is never listed.
- **CMS pages** — published, active and assigned to the channel, in each language it has content
  in. The page chosen as the home page is listed only as `/`, among the fixed pages.
- **Blog** — on a channel with the blog on (`blog.enabled`): the blog index, every enabled
  category and every published, active post assigned to the channel, in each language it is in,
  under that language's blog prefix. Tag pages and the further pages of a list (`?page=2`) are not
  listed.
- **Fixed pages** — the paths the storefront sends, in every language of the channel. The
  reference storefront sends `/`, `/catalog` and `/kontakt`. When every one of them is left out,
  `sitemap-pages.xml` answers `404` and the index does not name it.

**Search pages are never listed**, with or without a query. The reference storefront's search page
declares `noindex, follow` and no canonical, so the sitemap and the page agree. This is a property
of the page, not a setting.

An address that a public redirect rule in force on the channel would redirect is left out, in that
language. While *URL redirects* is off, no address is left out for that reason. An address two
pages share is listed once (logged as `seo.sitemap.duplicate_address`). When the version in the
default language is left out, the others name no `x-default`. Where the default language carries a
prefix, `x-default` is an address of its own (`/promo` beside `/pl/promo`): when a public rule
covers that address, the versions stay listed and name no `x-default`, as the page itself does.
These steps are `seo`'s: they apply
to every type alike, a type another module adds included, and no type applies them itself.

**When the redirect rules cannot be read**, while *URL redirects* is on, the build fails with the
code `redirects_unreadable`, because it could list addresses that redirect. The sitemap built before
stays served, and the build is tried again after five minutes, by itself. A channel that never had
a sitemap keeps answering "not built yet" (`503`). The index stays available: only
`sitemap-pages.xml`, which is rendered for each request, cannot be answered — the backend's
`GET /api/v1/storefront/seo/sitemap/pages` fails with a server error, and the reference storefront
answers `503` for that file. With *URL redirects* switched off there are no rules to read, and the
build succeeds.

The redirects that products and blog posts keep from their former URL keys follow this module's
switch; the rules of *URL redirects* do not. A category's former spellings answer whatever this
switch says: they belong to the category, not to `seo`. Switching `seo` off does not stop
those rules, and switching URL redirects off does not stop the redirects from former keys: the two
switches are independent.

### Pages kept out of search

A language version of a page is not listed when the page's own robots directive says *no index* in
that language, or when its canonical page points at another page and is in force there. That
version is also not named as another language version of the page, and when it is the version in
the default language the others name no `x-default`. The other language versions stay listed. This
applies to products, categories and CMS pages, whichever module lists them. The CMS page chosen as
the home page is listed only as the home page, in the file of fixed pages, and its robots directive
and canonical page have no effect there.

A canonical page that is not in force — it is missing, cannot be opened on the channel, is itself
kept out of search or points further, or is redirected — keeps the page listed.

### When it is built

The files are built in the background, by the process that runs the workers, and stored; a request
reads them. A channel is built once when it has no sitemap yet, and again when its storefront address,
languages or language prefixes change or an administrator asks. In between, only the files that hold a
changed page are rendered again, and only those whose content changed are written.

| What changed | In the sitemap within |
| --- | --- |
| A product, a category, a CMS page, a blog post or blog category, a category's or product's place in a channel, the page chosen as home, a bulk import | 2 minutes |
| A page's robots directive or canonical page, for that page and every page where it was chosen as the canonical page | 2 minutes |
| A product's publication window opens or closes | 7 minutes |
| A redirect rule, or *URL redirects* switched on or off | 2 minutes and one refresh of the channel |
| A change that touches more than ten files of a type, such as a large import | 2 minutes and one refresh of each channel it touches, one channel at a time |
| The storefront address, the languages or their prefixes | 2 minutes and one full build |

Every channel is also refreshed whole every 6 hours, which repairs a change that was missed, for
example one written to the database directly. A failed build leaves the previous files in service and
is tried again after five minutes.

When the page chosen as a canonical page changes its address or stops being available — its URL key
changes, it leaves the channel, it is unpublished — only that page is updated in the sitemap within
2 minutes. The pages that name it follow at the next full build or the 6-hour refresh. A page that
names it by a typed path also follows only then when its robots directive or canonical page changes.
On the storefront itself, a page that names it by a typed path follows within five minutes.

Until a channel's first build is done, its sitemap answers `503` with `Retry-After: 120`, and the
request asks for that build. Repeated requests ask for one build.

Without a queue, as in a single-process development setup, the request that finds the sitemap
missing or older than `sitemapOptions.staleAfterMs` (6 hours by default) builds it.

Run a worker that builds the sitemap of a very large catalogue with a heap limit. A full build of
500 000 products in three languages holds about 60 MB, but Node collects garbage only when it needs
the room: under its default heap limit the worker process grew by 1.7 GB during that build, and with
`NODE_OPTIONS=--max-old-space-size=1024` by 385 MB, in the same time.

### How it is served {#sitemap-serving}

| Answer | Sent with |
| --- | --- |
| The storefront's `/sitemap.xml`, and every `404` | `Cache-Control: public, max-age=300` |
| A file | `Cache-Control: public, no-cache`, a strong `ETag`, and `Last-Modified` except for `sitemap-pages.xml`; `304` to a matching `If-None-Match` |
| A sitemap not built yet | `503`, `Retry-After: 120`, `Cache-Control: no-store` |
| The backend cannot be reached, or the host does not match | `503`, `Retry-After: 300`, `Cache-Control: no-store` |

The answers a cache may keep carry `Vary: X-Sales-Channel`, because the sales channels can share an
address.

A cache in front of the storefront may keep a file, but asks again each time it uses it, so it never
pairs an index with a file the index did not name. A file that an index named keeps answering for
five minutes after a rebuild replaced it. The reference storefront keeps the files it passed through
in its own memory — at most 32 MiB in all and 8 MiB per file — and asks the backend for each of them
again on every request, with `If-None-Match`.

### The storefront's host {#sitemap-host-check}

Every address in a channel's sitemap is on the channel's configured storefront address. A sitemap
asked for on another host is not answered with that host's addresses: it answers `503` with
`Retry-After: 300`.

To check this, the storefront sends the host it was asked on to the backend in the
`x-sitemap-request-host` header: the first value of `X-Forwarded-Host`, else `Host`. The backend
compares it with the channel's configured host, ignoring the ports 80 and 443. On a different host
the storefront answers `503`; the backend logs it as `seo.sitemap.host_mismatch`, and the SEO screen
shows *Host header does not match*. The header is only compared: it never chooses the channel and never becomes part of
a listed address.

**So the proxy in front of the storefront must pass the original host**: set `X-Forwarded-Host` to
the host the visitor asked for, or pass the `Host` header unchanged. With nginx, for example:

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Host $host;
```

A storefront that does not send `x-sitemap-request-host` is not checked: its sitemap is served as
usual, and the SEO screen shows *Host not checked*. Two channels on the same storefront host are
both warned that only one sitemap can be advertised there.

### robots.txt and llms.txt {#sitemap-robots-and-llms}

The `Sitemap:` line of a channel's `robots.txt` names the channel's sitemap index,
`<storefront address>/sitemap.xml`, as the backend advertises it (`sitemapUrl` of
`GET /api/v1/storefront/seo/crawler-files`). It names none on a channel that advertises no sitemap
and while the `seo` module is switched off. `llms.txt` links the same address. The Settings
screen's preview of `robots.txt` shows the same line. A reference storefront on a backend from
before the sitemap index names its own `/sitemap.xml`.

### For a custom storefront {#sitemap-custom-storefront}

The backend has three public routes for a storefront's sitemap. Each resolves the sales channel as
every storefront route does, and answers on a store closed to anonymous visitors too:

- `GET /api/v1/storefront/seo/sitemap` — the manifest: `state` (`ready`, `pending` or `none`), the
  `reason` with `none`, `hostCheck`, `origin`, `indexUrl`, `pagesUrlCount` and the `files`, each with
  its `name`, `type`, `part`, `url`, `lastModified` and `urlCount`. Send the fixed pages you want
  listed as `path` (repeatable) and the host you were asked on as `x-sitemap-request-host`. It is
  sent with `Cache-Control: no-store`.
- `GET /api/v1/storefront/seo/sitemap/files/:name` — one stored file.
- `GET /api/v1/storefront/seo/sitemap/pages?path=/&path=/catalog` — the fixed pages' file. A
  `path` is `/` or starts with `/` followed by lower-case letters, digits, `-` and `/`; at most 32.

Serve them as the reference storefront does (`storefront/lib/seo/sitemap-proxy.ts`):

| Manifest | Your `/sitemap.xml` | Your files |
| --- | --- | --- |
| `ready` | an index: `sitemap-pages.xml` unless `pagesUrlCount` is `0`, then every file's `url` | the backend's file |
| `none`, a state you do not know, `404`, or `503 MODULE_DISABLED` | `404` | `404` |
| `pending` | `503`, `Retry-After: 120` | `503`, `Retry-After: 120` |
| `hostCheck` is `mismatch` or a value you do not know | `503`, `Retry-After: 300` | the same |
| no answer, or not a manifest | `503`, `Retry-After: 300` | the same |

The files must answer at the root of your host, where the index names them. In Next.js, rewrite the
names to one route handler, before the file-system routes:

```js
// next.config.js
async rewrites() {
  return {
    beforeFiles: [
      { source: '/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)', destination: '/seo-sitemaps/:file' },
    ],
  };
},
```

`GET /api/v1/catalog/sitemap.xml` still answers the channel's index, of the backend's files only —
without `sitemap-pages.xml` — with `Cache-Control: public, max-age=300`. It is deprecated: a
storefront that proxies it as its `/sitemap.xml` must also serve the files it names.

A storefront scaffolded before release 0.117.0 keeps serving the sitemap it renders itself, from its
own `app/sitemap.ts`, until it adopts these routes. That sitemap lists at most 5,000 products, does
not leave out addresses that redirect, and is still served while `seo` is off. The upgrade notes for
0.117.0 list the files to delete, copy and change.

### When a module is switched off

The files of a module that is off are left out of the index at once and answer `404`; they are kept,
and return as soon as the module is on, when only that module's files are built again. With `cms`
off, `seo` stays on and the sitemap is still served, without CMS pages; the metadata of CMS pages
answers `404` too.

With `seo` off there is no sitemap: `/sitemap.xml` and its files answer `404`, `robots.txt` names
none, and nothing is built. The stored files are kept. Switching `seo` back on serves them again and
refreshes every channel's sitemap.

The robots directives and canonical pages stored while `seo` was off apply to the sitemap once it is
on again.

### On the SEO screen

The *Sitemap* card, its files, their previews and downloads, and *Rebuild* need the `catalog:write`
permission, which every sitemap route under `/api/v1/admin/seo/sitemap` enforces. Today the SEO
screen itself is opened with that permission too.

The *Sitemap* card has a row per active sales channel: the index address and where the storefront
address comes from, whether `robots.txt` names the sitemap, the state of its build (not built,
queued, building, built, failed), the last build, and its files, addresses and size. Expanding a row
lists the files with their type, addresses, size and last change; each can be previewed or
downloaded; the index itself is previewed or downloaded from the row's action menu. A file of a
module that is off is shown greyed as *withheld*: it is kept, not served. *Rebuild* asks for a new
build and answers at once; the row follows the build until it is done, and the screen says how it
ended — rebuilt with its figures, failed, or ended without a new sitemap, which the row explains. If
the row's state cannot be read three times in a row, the screen stops following it and says so on
the row. While a build is queued, *Rebuild* is unavailable; one asked for during a build runs after
it. On a channel that lists no sitemap *Rebuild* is unavailable too, and the row's message says why.
On a narrow screen the number of files and the size are shown in the opened row, and a row's actions
stay at the right edge of the table while it scrolls sideways.

A problem is shown on the row itself, as a badge and a message that names the fix:

| Message | What to do |
| --- | --- |
| *Storefront URL not set* | Enter the channel's *Storefront URL* in *Settings → Sales channels*, or have the deployment's default storefront address (`STOREFRONT_BASE_URL`) set |
| *Host header does not match* | A sitemap request reported a host other than the channel's. If it is your storefront's address, the proxy in front of it must pass the original host — see [the storefront's host](#sitemap-host-check). The host is reported by the requester and is not verified. The message goes once requests on the channel's host are seen and none on another host for an hour; with no request on the channel's host it stays 24 hours after the last such request |
| *Redirect rules could not be read* | The sitemap was not rebuilt, because it could have listed addresses that redirect. It is retried by itself within minutes; if the message stays, look for `seo.sitemap.build_failed` in the server log |
| *Sitemap rebuild failed* or *was interrupted* | The message names the reason — a module's content with no sitemap source, a worker that stopped, an error — and how old the sitemap still served is |

*Host not checked*, a quiet line in the opened row and not a problem, means that no sitemap request
in the last 24 hours reported the address it came in on, so the screen cannot confirm the storefront
address. That is normal when nobody has asked for the sitemap: open the sitemap's address and look
again. A storefront reports the address by sending the `x-sitemap-request-host` header with its
sitemap requests; one that does not send it is never checked, and the line stays. Two channels on the
same storefront host are both warned that only one sitemap can be advertised there.

The server log names the same problems:

| Event | Level | Logged when |
| --- | --- | --- |
| `seo.sitemap.origin_unconfigured` | warn | A channel has no storefront address, so it advertises no sitemap; at most once an hour per channel and process |
| `seo.sitemap.host_mismatch` | warn | A sitemap request reported another host; with `seenHost` and `configuredHost`, at most once a minute per channel and process |
| `seo.sitemap.build_failed` | error | A build or refresh failed, with `code` — `source_missing` (with `type` and `contributorModuleId`), `interrupted`, `redirects_unreadable`, `render_error` or `error` — and `reason`. The sitemap built before is still served |
| `seo.sitemap.redirects_unreadable` | warn | The index named `sitemap-pages.xml` without counting it, because the redirect rules could not be read |
| `seo.sitemap.robots_unreadable` | warn | A channel's stored *Default robots* value cannot be read; the channel advertises no sitemap |

## Entities

`SeoMetaOverride` (entityType, entityId, salesChannelId?, locale?, title?, description?,
ogTitle?, ogDescription?, ogImageUrl?, robots?, canonicalKind?, canonicalEntityType?,
canonicalEntityId?, canonicalPath?). `robots` is one of the four *Default robots* spellings;
`canonicalKind` is `self`, `entity` (with `canonicalEntityType` and `canonicalEntityId`) or `path`
(with `canonicalPath`, as written); `null` inherits. A product row has neither `salesChannelId`
nor `locale` (Global), a `salesChannelId` (Channel) or both (Channel × language); a category or CMS
page row has a `locale`. On a product row a `null` field inherits and `''` is deliberately empty.
`SeoMetaImport` is one applied import of the SEO metadata
sheet, and `SeoMetaImportItem` one override it changed, with its whole state before and after; the
items are kept for the 20 most recent imports.
An override's `ogImageUrl` is an `http(s)` URL or a path starting with a single `/`; any other
value is refused with `400 VALIDATION_FAILED`.

`SitemapChannelState` is one row per sales channel: the generation being served, the state of its
build and the last failure. `SitemapFile` is one stored file: its type, number, range of entities, XML,
size, page count and the time its content last changed. `SitemapChannelHostCheck` records whether
the storefront is reached at the channel's configured address.

## Extension points

**A new type of page in the sitemap.** Implement `SitemapSource` from `@endora-commerce/contracts`
and register it at boot with the registry `seo` declares, `seoSitemapSourceRegistry`. Build the
source around `createSitemapChangeRelay()`, which gives it `connect` and a `notify` for your own
subscribers:

```ts
ctx.onBoot(() => {
  lazyPort<SeoSitemapSourceRegistry>(ctx, 'seoSitemapSourceRegistry').register(createArticleSitemapSource());
});
```

`list(channel, range, limit)` answers the entities an anonymous visitor may open on the channel now,
ordered by `key`, between `range.after` and `range.before`, at most `limit` of them, each with every
listable language version: its path with the language prefix and without it, and its real
modification time or `null`. `type` becomes part of the file name (`articles` gives
`sitemap-articles-1.xml`); it may not be `pages`. A duplicate or malformed type is refused with a
logged error. When files of that type were built before, every build then fails with
`source_missing` while your module is on, and the files built before stay served. `contributorModuleId` is stored on every file of the type, so the files are withheld
while your module is off and kept by every build.

Redirects, channels without a sitemap, duplicates, the 2,048-character and query rules and rendering
are `seo`'s, for every source alike: your source gets them without doing anything, and cannot skip
them. Set `seoEntityType` when your entities are one of the types *Meta-tag resolution* covers.

Report a change by calling the relay's `notify({ salesChannelIds, entityIds })` from your module's
own event subscribers, after the write has committed: `null` channel ids for every channel, `null`
entity ids for the whole type. It reaches nobody while `seo` is off or absent, and never throws into
your subscriber. Your pages then reach the sitemap within 2 minutes.

`SitemapSource`, `SitemapEntity`, `SitemapEntry`, `SitemapChange` and `SitemapSourceChannel` change
only by addition: a later release may add an optional member. `createSitemapChangeRelay` is stable.
The card on the SEO screen shows a contributed type by its code.

**Paths into your pages.** Implement the optional `entitiesAtPaths(channel, items)` beside
`seoEntityType` so that a canonical page typed as a path into your addresses is checked as your page:
answer which entity holds each language and path on the channel, as its current address (`live`) or
as a former address you still redirect (`former`), keyed by `addressClassKey`. Without it such a path
stays unverified. When a page's robots directive or canonical page changes, `seo` emits
`SEO_PAGE_DIRECTIVES_CHANGED_EVENT` (`seo.page_directives.changed`) on the in-process event bus; it is
not offered to webhooks.

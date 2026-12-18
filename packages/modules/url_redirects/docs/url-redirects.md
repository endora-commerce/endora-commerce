---
title: URL redirects
description: Redirect rules from old storefront addresses to their new pages, per sales channel and language.
---

# URL redirects (`url_redirects`)

Redirect rules from old storefront addresses to their new pages: a migration from another shop
platform, a renamed section, a retired campaign page. A rule belongs to one sales channel or to all
of them, and optionally to one language. This page grows with the feature; it describes what the
module ships today.

## Rules

A rule has a **source** (the old address), a **target** (where the visitor goes) and a **status**.

| Field | Values |
| --- | --- |
| Sales channel | one channel, or all channels |
| Language | none (the address exactly as the browser sends it), or one of the channel's languages (the address within that language, without its prefix) |
| Match type | `exact`, `prefix` or `pattern` |
| Query handling | `ignore` (default), `pass` or `match` |
| Applies | `always`, or `if_not_found` (only when the old address is not a live page) |
| Status | `301` (default), `302`, `307`, `308` or `410` |
| Target | a storefront path, an `https://` address on an allowed host, a catalogue or content entity, or none for a `410` |

### Match types

- **Exact** — that address only. With query handling `match`, the source may carry query
  parameters (`/list?category=7`), and the rule applies only when the request has every one of
  them; other parameters are ignored.
- **Prefix** — the address and everything below it (`/old-blog` matches `/old-blog/2019/post`).
  With *keep the rest* on, the part after the prefix is appended to the target path.
- **Pattern** — literal segments, `*` for exactly one segment or one part of a segment
  (`/shop/*.html`, `/p-*`), and a trailing `**` for one or more segments. A pattern holds at most
  eight wildcards and starts with a literal segment, so `/*` and `/**` are refused. The target may
  reuse what the wildcards matched as `$1` to `$9`, in order.

**Regular expressions are not supported.** A source that looks like one — a leading `^`, a
trailing `$`, `.*`, `\d`, a group such as `(a|b)`, a class such as `[a-z]`, a quantifier such as
`{2}` — is refused with `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`, naming the token. Write the
pattern with `*` and `**` instead. A literal character from that set in a real address is written
percent-encoded: `/price%24` for an address ending in `$`, `/a%28b%29` for `/a(b)`.

### How addresses are compared

Sources and requests are compared in one normalised form, so every spelling of an old address
reaches its target in one hop:

- percent-encoding is canonical (`/żółw` and `/%C5%BC%C3%B3%C5%82w` are one address);
- repeated slashes collapse and one trailing slash is dropped;
- letters are compared without case unless `url_redirects.case_sensitive` is on;
- `.` and `..` segments are refused in a source.

A source is stored with its case as typed, so `/Old-Page` and `/old-page` are two rules. On a channel
that compares letters without case, both would answer the same request, so the second is refused
with `URL_REDIRECT_SOURCE_CASE_VARIANT` — when it is saved or enabled. For the same reason
`url_redirects.case_sensitive` cannot be switched off on a channel while such pairs apply there: the
setting is refused with `URL_REDIRECT_CASE_VARIANTS_EXIST`, which lists them; remove or merge one
rule of each pair first.

Under query handling `ignore` the request's query is dropped except the tracking parameters
(`utm_*`, `gclid`, `fbclid`, `msclkid`), which are carried to the target; under `pass` every
parameter is carried, and a parameter the target names itself wins.

### Addresses a rule may not use

A source may not be a technical storefront address or anything below one: `/api`, `/_next`,
`/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/manifest.webmanifest`, `/auth/federated`,
`/service-unavailable` and `/gone`. The first segments listed in `cms.reserved_slug_segments`
(for example `cart`, `checkout`) are refused as well, except the product and category segments
`p` and `c` and the blog's URL prefixes, whose old addresses are exactly what a migration
redirects.

### Targets

- A **path** starts with `/` followed by a character other than `/` or `\`.
- An **absolute address** must be `https://`, on port 443, without user information or an IP
  address, and its host must be the storefront host of one of the sales channels
  (`sales_channels.storefront_url`) or listed in `url_redirects.allowed_external_hosts`. Host names
  are compared in their ASCII (IDNA) spelling, so a look-alike spelling never matches an allowed
  host.
- An **entity** target names a page by its entity type and id, and the redirect follows the
  entity to its current address. The module that owns the entity registers how its addresses are
  found; an entity type no present module registers is refused.

### Chains, loops and live pages

A save is refused when the new rule would send a visitor through a second redirect
(`URL_REDIRECT_CHAIN`) or in a circle (`URL_REDIRECT_LOOP`). Resend a chain with `flattenChains`
and the upstream rule is pointed at the final target in the same save; the status stays when every
hop is permanent and becomes `302` otherwise. A target that is a product's or blog post's old
address is a chain through that entity's own redirect: point the rule at the entity instead.

The check follows each step in the language the storefront would show it in: `/en/old` is matched
both as that address and, in English, as `/old`. A rule whose target starts with a language prefix
or none can lead to different rules in different languages; when the languages disagree, the chain
cannot be flattened to one target and is refused even with `flattenChains`. A pattern rule whose
target leads back to itself — `/shop/*` → `/shop/$1` — is a loop; any other rule that its target
may reach is the warning `PATTERN_TARGET_MAY_CHAIN`, because the real addresses are only known
when visited.

An `always` rule whose source is a live page would hide that page, and is refused with
`URL_REDIRECT_SHADOWS_LIVE_PAGE` until the save confirms it with `confirmShadowing`. An
`if_not_found` rule over a live page is saved with the warning `SHADOWED_BY_LIVE_PAGE`: it applies
only once the page is gone.

### Limits

A sales channel holds at most 100 000 rules, of which at most 1 000 are prefix or pattern rules.
A rule for all channels counts against every channel.

## Sitemaps

Neither the backend sitemap (`seo`) nor the storefront's own `/sitemap.xml` lists an address that a
rule in force on the channel would redirect or answer `410` for — in that language only: a rule on
`/en/old` leaves out the English address, not the Polish one. Both sitemaps ask the same matcher as
the storefront, over the channel's public rules. A rule whose target only some signed-in buyers may
see is not one of them: it never applies to a live page, so a live page that is such a rule's
source stays listed in both sitemaps, and saving the rule answers the warning
`LAZY_RULE_OVER_LIVE_PAGE`. A rule change, and every change to a channel's compiled map, marks every
cached backend sitemap stale; the storefront reads the map afresh each time it builds its sitemap.
While URL redirects is off, both sitemaps list every address as before.

## Product and blog redirects are separate

The redirects a product or blog post keeps from its own old addresses belong to `catalog` and
`blog`, and follow the `seo` module's switch. Switching `seo` off does not stop the rules of this
module, and switching this module off does not stop product and blog redirects: the two switches
are independent.

## Admin API

Base path `/api/v1/admin/url-redirects`. Every write is one audited change with the rule's full
values before and after.

| Verb + Path | Permission | Purpose |
| --- | --- | --- |
| `GET /rules` | `url_redirects:read` | List rules. Filters: `channelId` (a channel id lists that channel's rules and the all-channels rules; `all` lists the all-channels rules only), `languageCode`, `matchType`, `origin`, `statusCode`, `enabled`, `q`, `targetEntityType`, `targetEntityId`; sort by `source`, `hits`, `lastHitAt` or `createdAt`; 50 per page, at most 200, with a `cursor` |
| `GET /rules/:id` | `url_redirects:read` | One rule |
| `POST /rules` | `url_redirects:write` | Create a rule; `statusCode` defaults to `301`; optional `confirmShadowing` and `flattenChains` |
| `PATCH /rules/:id` | `url_redirects:write` | Update a rule; `expectedVersion` is required |
| `DELETE /rules/:id` | `url_redirects:write` | Delete a rule |
| `POST /rules/bulk` | `url_redirects:write` | Enable, disable or delete up to 1 000 rules by id |
| `POST /rules/validate` | `url_redirects:read` | Every refusal and warning a save would meet, and the normalised source; writes nothing |
| `POST /rules/check-url` | `url_redirects:read` | Which rule answers an address on a channel, what it does, and whether the address is a live page |

An entity target carries `targetLabel` only when the administrator may see that entity.

### Errors

| Code | Status | When |
| --- | --- | --- |
| `URL_REDIRECT_RULE_NOT_FOUND` | 404 | No rule has this id |
| `URL_REDIRECT_SOURCE_INVALID` | 422 | Empty, `/`, not a path, too long, `.` or `..` segments, invalid encoding |
| `URL_REDIRECT_SOURCE_PROTECTED` | 422 | A technical address or a reserved storefront area (`details.segment`) |
| `URL_REDIRECT_SOURCE_TAKEN` | 409 | Another rule has the same channel, language, match type and source (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_CASE_VARIANT` | 422 | Another rule's source differs only in case, on a channel that ignores case |
| `URL_REDIRECT_CASE_VARIANTS_EXIST` | 422 | `url_redirects.case_sensitive` cannot be switched off: rules differing only in case apply there |
| `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` | 422 | The source looks like a regular expression (`details.token`) |
| `URL_REDIRECT_PATTERN_INVALID` | 422 | A wildcard where it is not allowed, more than eight, or no leading literal segment |
| `URL_REDIRECT_TARGET_INVALID` | 422 | A malformed path or address, a `$n` the pattern does not produce, or a target on a `410` |
| `URL_REDIRECT_TARGET_OFFSITE` | 422 | Protocol-relative, a backslash, not `https`, or a host that is not allowed (`details.host`) |
| `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND` | 422 | No module registers that entity type, or the entity does not exist |
| `URL_REDIRECT_LOOP` | 409 | The rule would close a loop (`details.ruleIds`) |
| `URL_REDIRECT_CHAIN` | 409 | The rule would make a chain (`details.chain`); resend with `flattenChains` |
| `URL_REDIRECT_SHADOWS_LIVE_PAGE` | 409 | An `always` rule over a live page; resend with `confirmShadowing` |
| `URL_REDIRECT_LIMIT_REACHED` | 422 | The channel's limit is reached (`details.limit`: `rules` or `patterns`) |
| `URL_REDIRECT_LANGUAGE_NOT_SERVED` | 422 | The channel does not offer the language |
| `URL_REDIRECT_VERSION_CONFLICT` | 409 | Someone changed the rule since it was read |

## Permissions and admin screens

| Permission | Allows |
| --- | --- |
| `url_redirects:read` | View redirects, the not-found log and tester runs |
| `url_redirects:write` | Create, import and delete redirects; run the tester against a storefront |

The **URL redirects** entry sits in the sidebar beside SEO. The command palette (⌘K / CTRL+K)
offers *URL redirects*, *New URL redirect*, *Addresses not found* and *Redirect tester*.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `url_redirects.enabled` | on | The module's switch |
| `url_redirects.case_sensitive` | off | Compare letters with their case |
| `url_redirects.automatic_enabled` | on | Leave a redirect when a category or CMS page gets a new address |
| `url_redirects.allowed_external_hosts` | empty | Hosts outside the platform a target may name, one per line; exact host names only, no wildcard and no IP address |
| `url_redirects.not_found_log_enabled` | on | Log addresses that were not found |
| `url_redirects.not_found_retention_days` | 90 | How long a not-found address is kept, from 7 to 365 days |
| `url_redirects.tester_allowed_hosts` | empty | Hosts other than the channel's own storefront the tester may call; exact host names only |
| `url_redirects.tester_basic_auth` | empty | `user:password` the tester sends to a protected storefront |

## Switching the module off

While URL redirects is off, its API answers `503 MODULE_DISABLED`, the sidebar entry, palette
actions and settings disappear from the admin, and no redirect rule applies. Nothing is deleted:
the rules apply again when the module is switched back on.

---
title: URL redirects
description: Redirect rules from old storefront addresses to their new pages, per sales channel and language.
---

# URL redirects (`url_redirects`)

Redirect rules from old storefront addresses to their new pages: a migration from another shop
platform, a renamed section, a retired campaign page. A rule belongs to one sales channel or to all
of them, and optionally to one language.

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

`301` and `308` are permanent redirects, `302` and `307` temporary ones; `307` and `308` keep the
request's method. `410` answers that the page no longer exists, without a target.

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

### Which rule answers

At most one rule answers an address. Among the rules that match it, the first in this order wins:

1. a rule of the request's sales channel before a rule for all channels;
2. by match type: an `exact` rule with query conditions, then `exact`, then `pattern`, then `prefix`;
3. the more specific rule: for `exact` with query conditions, more required parameters; for
   `pattern`, more literal segments, then fewer wildcards, then `*` before a trailing `**`, then the
   longer source; for `prefix`, the longer prefix;
4. a rule without a language before a language rule;
5. the older rule;
6. the lower rule id, which only makes the order complete.

A rule only some signed-in buyers may follow comes after every other rule: it is asked only when no
other rule answers and the page would not be found (see *Rules only some buyers may follow*).

### How addresses are compared

Sources and requests are compared in one normalised form, so every spelling of an old address
reaches its target in one hop:

- percent-encoding is canonical (`/żółw` and `/%C5%BC%C3%B3%C5%82w` are one address);
- an accented letter written as one character and the same letter written as a base letter followed
  by its accent (Unicode NFC and NFD) are one letter;
- repeated slashes collapse and one trailing slash is dropped;
- letters are compared without case unless `url_redirects.case_sensitive` is on;
- `.` and `..` segments are refused in a source.

A target is an address to send, so it stays exactly as it was typed.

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
`/service-unavailable`, `/gone` and `/seo-sitemaps`, and a sitemap file at the root, such as
`/sitemap-products-3.xml` or `/sitemap-pages.xml`. Neither may it be in a storefront area
a buyer cannot do without, by its first segment: `account`, `api`, `auth`, `cart`, `checkout`,
`consent`, `invitations`, `login`, `newsletter`, `organization`, `paid-orders`, `password-reset`, `q`,
`quote-request`, `quote-requests`, `register`, `register-customer`, `session-expired`, `verify` and
`withdraw`.

The setting *Reserved page-slug segments* (`cms.reserved_slug_segments`), empty on a fresh
installation, adds the deployment's own areas to that list, except the product and category segments
`p` and `c` and the blog's URL prefixes, whose old addresses are exactly what a migration
redirects. Areas such as `catalog`, `search` or `orders` are not protected unless you list them there:
another platform's shop may have had such addresses.

Capital letters, a trailing slash and a language prefix of the channel (`/pl/checkout`) make no
difference. A prefix or pattern rule that covers more, such as `/pl/**`, is accepted and does not
answer for the built-in areas under it. No automatic redirect is ever written for an address in a
built-in area.

### Targets

- A **path** starts with `/` followed by a character other than `/` or `\`, and has no `.` or `..`
  segment, written plainly or percent-encoded (`%2e`, `%2E`): `/a/../b` is refused, `/a/..b` is
  not. A browser resolves such a segment against the address the visitor asked for, so
  `/..//example.com` would lead to another site.
- An **absolute address** must be `https://`, on port 443, without user information or an IP
  address, with no `.` or `..` segment in its path and a path that does not start with `//`, and
  its host must be the storefront host of one of the sales channels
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
address is a chain through that entity's own redirect, which no flattening removes: the refusal says
so (`details.formerKey: true`), and the rule is to point at the entity instead.

The check follows each step in the language the storefront would show it in: `/en/old` is matched
both as that address and, in English, as `/old`. A rule whose target starts with a language prefix
or none can lead to different rules in different languages; when the languages disagree, the chain
cannot be flattened to one target and is refused even with `flattenChains`. A pattern rule whose
target leads back to itself — `/shop/*` → `/shop/$1` — is a loop; any other rule that its target
may reach is the warning `PATTERN_TARGET_MAY_CHAIN`, because the real addresses are only known
when visited.

Deleting a rule, switching it off or moving it to another address can leave a redirect behind that
takes two steps: a prefix rule that keeps the rest of the address, whose own old address the removed
rule answered. Nothing refuses that. The form, the confirmation in the rule list and an import's
report warn with `KEEP_REMAINDER_CHAIN_LEFT` and name the old address left. Add an exact rule from it
to the final page, or make the next redirect keep the rest of the address too. The rule list asks
before switching rules off only when there is such a warning. When the check cannot be made, a delete
says so, and can be confirmed all the same.

A loop can also form without a save, for example when a product moves to another address. The next
compile then leaves out one rule of the loop and keeps the others in force. It is chosen in this
order: a rule at the address of a live page, so the page is shown to everyone who may see it; a rule
that only applies to signed-in buyers; an automatic rule before one an operator wrote; a single address before a pattern, and
a pattern before a prefix; the rule changed last. The rule list marks it *Dropped: loop* and names the
redirects it loops with, up to five; so does **Status per channel**. Change or delete one of them. When
the loop holds no live page, the redirects that stay end at a page not found.

An `always` rule whose source is a live page would hide that page, and is refused with
`URL_REDIRECT_SHADOWS_LIVE_PAGE` until the save confirms it with `confirmShadowing`. An
`if_not_found` rule over a live page is saved with the warning `SHADOWED_BY_LIVE_PAGE`: it applies
only once the page is gone.

A rule is over a live page when it would answer the request for that page. A rule without a
language, at `/en/lamps`, is over the English page; at `/lamps` it is over the page of the default
language when that language's addresses have no prefix. Where the storefront itself only sends an
address on to its page — `/lamps` while the default language has a prefix, or that language's prefix
while it has none — an `always` rule at that address answers before the storefront does and hides no
page. An `if_not_found` rule there waits, and is saved with the warning
`BEHIND_REDIRECT_TO_LIVE_PAGE`.

The path target of a rule with a language is written without the language prefix, like its source:
the storefront adds the prefix, so `/en/c/tools` in an English rule would send to
`/en/en/c/tools`. A save and an import accept such a target with the warning
`TARGET_REPEATS_LANGUAGE_PREFIX`, which names the path to write (`/c/tools`). There is no warning
where the rule's language has no prefix.

The rule form also warns when a path target leads to no page (`TARGET_NOT_A_PAGE`): no product,
category, CMS page or blog page of the channel has that address in any language the visitor may
see it in, and it is not one of the storefront's own pages. The rule can be saved, for a page still
to come. An import does not check this. A target with `$1`, one that keeps the rest of the address,
and a file such as `/robots.txt` are not checked.

### Limits

A sales channel holds at most 100 000 rules, of which at most 1 000 are prefix or pattern rules.
A rule for all channels counts against every channel. For sizing the server: each storefront process
needs about 25 MB of memory per sales channel for 50 000 redirects, and about 50 MB for 100 000.

## Automatic redirects

When a CMS page gets a new address — its slug is renamed, or it is moved under another parent — the
module leaves a rule from the former address, in every sales channel and language the page was
served in. A child page whose address includes its parent's moves with it and gets its own rule.

When a category gets a new address — its Global key, a sales channel's key or a language's key
changes — the module leaves a rule from the former address, in every sales channel and language
where that address was the category's. A category has an address on every sales channel that shows
it: on a channel with no category assigned, every category; on one with categories assigned, a
category assigned there with all its parent categories. Where the former key is still one of the
category's keys at that channel and language, the rule does not apply: catalog serves or redirects
that address itself. A category that a channel stops showing, or shows again, has not moved: it
leaves no rule there, and a rule you add for its address on that channel applies while the channel
does not show it.

An automatic rule is an exact `308` rule that applies `if_not_found`, and its target is the CMS page
or category itself. The list shows it with the origin *Automatic (page moved)*, a category's rule
too. Because the target is the CMS page or category, the rule follows it through later moves; if a
second CMS page or category later takes the former address and moves away too, the rule is pointed
at that second one.

- **When** — a change is picked up a few seconds after it is saved, and a pass every 15 minutes
  compares every tracked address with the one stored, so a move made while the module was off or
  a worker was stopped is still recorded. When the module, or the module that owns the pages, is
  switched back on, the next pass first records the current addresses and leaves no rule for
  moves made while it was off.
- **No rule** — when a manual rule already holds the former address on that channel or for all
  channels, or when `url_redirects.automatic_enabled` is off for the channel. A manual rule without
  a language blocks an automatic redirect when it sits at the same browser address, which is the
  old path under the language's prefix when the language has one. The new address is still
  recorded, so switching the setting back on does not create rules for older moves.
- **When a page returns to its former address** — or another page takes it — the automatic rule from
  that address stops within a few seconds. The storefront asks the backend before it follows an
  automatic rule read more than 2 seconds earlier, and no browser or cache keeps an automatic
  redirect. A visitor in those few seconds can still be sent to the other address.
- **Rule limit** — a move that would take the channel past its rule limit is not recorded and the
  channel status shows the warning `automatic_overflow`; the move is retried on every pass and the
  warning goes once a pass records without reaching the limit.
- **A file import in progress** — the pass waits up to 5 seconds for it and otherwise tries the same
  pages again 30 seconds later; no move is lost.
- **A deleted page** — once a day the module removes the automatic rules that point at a page that
  no longer exists, together with its recorded addresses. Manual rules are left alone. While the
  module that owns the pages is off, none of its pages counts as deleted and nothing is removed.
- **While URL redirects is off** — nothing is recorded and no automatic rule is created, also for
  moves made meanwhile (see *When*).

## The not-found log

The storefront reports the addresses visitors asked for that answered the not-found page, per
sales channel, while `url_redirects.not_found_log_enabled` is on for the channel. Only the path is
kept, without its query, with how many times it was asked for and when first and last: no visitor
address, browser or referring page is sent or stored. The storefront sends what it counted at most
once a minute and the backend writes it every five minutes, so an address shows in the log within
about six minutes. Switching the setting off records nothing new; what is already recorded stays
until it expires.

- **Never logged** — a page number a list does not have (`/c/lamps?page=999`), since the list itself
  exists; an address under a storefront area that is not a page of the catalogue, CMS or
  blog (the [protected areas](#addresses-a-rule-may-not-use), such as the account or the sign-in;
  product `p/…` and category `c/…` addresses and the blog are logged), an address with `@`, and an
  address with a part that looks like a token or a key: a long string of hexadecimal digits, an id
  such as `0b7c6f1e-…`, or a long mix of letters and digits. The language prefix is removed before
  these checks. The backend checks every address again before it keeps it.
- **Bounds** — a path is kept up to 512 characters; a longer one is cut there and shown as
  *Shortened*. Each five-minute window keeps at most 2 000 new paths per channel. A channel keeps
  at most 20 000 paths: beyond that, the paths asked for once go first, then those seen least
  recently. Paths not kept over a bound are counted, and the screen shows how many over the last
  day.
- **Expiry** — a path nobody asked for again within `url_redirects.not_found_retention_days`
  (90 days by default) is removed by the daily cleanup.
- **Fixing an entry** — *Create redirect* opens the rule form with the path and the channel filled
  in; saving the rule takes the entry off the open list. *Dismiss* takes an entry off the list
  without a rule. Both are shown again with *Include dismissed and resolved*; a dismissed path that
  is asked for again stays dismissed.

Each rule's hit count and last hit come from the same reports: the storefront counts the redirects
and `410` answers it gives, and the backend adds them up every five minutes. A rule only some buyers
may follow is counted by the backend itself, each time it answers a buyer with it. The counts are
approximate — a storefront process that stops loses what it had not sent — and updating them does
not change the rule's version, so a rule opened for editing before an update still saves.

Hit counts and not-found counts come from an open route, so they are a guide for sorting and
review, not a measurement; nothing in the module acts on them automatically. Each report is capped
at 1 000 000 per rule, per path and for the dropped count, and a stored count stops growing at
9 007 199 254 740 991.

## Sitemaps

The sitemap (`seo`) lists no address that a rule in force on the channel would redirect or answer
`410` for — in that language only: a rule on `/en/old` leaves out the English address, not the
Polish one. The storefront's fixed pages are checked the same way. The sitemap asks the same matcher
as the storefront, over the channel's public rules. A rule whose target only some signed-in buyers
may see is not one of them: it never applies to a live page, so a live page that is such a rule's
source stays listed, and saving the rule answers the warning `LAZY_RULE_OVER_LIVE_PAGE`. A rule
change, and switching URL redirects on or off, reaches the sitemap within 2 minutes and one refresh
of the channel. When the rules cannot be read, the sitemap is not rebuilt: the one built before stays
served, and the build is tried again by itself. While URL redirects is off, the sitemap lists every
address.

A page's language links (`hreflang`) follow the same rule: a page names no language whose address a
public rule covers, so the page and the sitemap name the same languages. When the default language's
address is covered, the `x-default` link goes with it, and a page left with only its own language
names no other. These links follow a saved rule within about 15 seconds, as redirects do. A page is
never held up for the rules: when they cannot be read at once, it names its languages as before.

## On the storefront

The storefront reads each channel's public rules once and asks the backend again at most every 15
seconds, so a saved, changed or deleted rule is in force, or stops, about 15 seconds after the
channel's map is compiled. A rule answers before anything else the storefront does with an address
— the language redirect, the sign-in page of a closed shop, the blog's own redirects — so an old
address takes one redirect to its target.

A change to a target is compiled the same way when it can move the target's address or change who
may see it: its URL key, status, sales channels or audience. A change to a product's texts, images,
stock or prices compiles nothing. A product whose publication period begins or ends by itself is
noticed within about five minutes.

- **Redirects.** A `301`, `302`, `307` or `308` rule answers with that status and the target as
  `Location`. A permanent answer may be kept by a cache for an hour, per channel
  (`Vary: X-Sales-Channel`); a temporary one is not kept, and neither is an automatic redirect (see
  *When a page returns to its former address*). Nor is any answer to an address the
  storefront would first send to a language chosen by the visitor's `Accept-Language` or language
  cookie, when the channel has a language rule: another visitor's language can meet another rule,
  so such an answer carries `Vary: Accept-Language, Cookie` and `Cache-Control: private, no-store`,
  as the language redirect itself does.
- **A target that leaves the site.** If a target, resolved against the address the visitor asked
  for, would be a path starting with `//`, no rule answers and the storefront serves the address as
  if no rule matched. Saving such a target is refused (see *Targets*); this covers rules saved
  before that refusal.
- **`410`.** A `410` rule answers *This page no longer exists*, with links to the home page and to
  search, in the page's language — the address's language prefix, else the channel's default
  language, the same as the document's `lang` and whatever the browser asks for — with status `410` and `X-Robots-Tag: noindex`. The page lives
  at `/gone`, which only a `410` rule reaches: asking for `/gone` itself answers the ordinary
  not-found page, and a CMS page with the slug `gone` cannot be reached, at `/gone` or under a
  language prefix (`/en/gone`).
- **Trailing slash.** An address ending in `/` is matched without it: a rule on `/x` answers `/x/`
  in one redirect, and a language rule on `/c/x` answers `/en/c/x/`. When no rule answers, the
  storefront sends `/x/` to `/x` with `308`, as it always has.
- **Repeated slashes and backslashes.** `//old-page` and `\old-page` take two redirects: the
  storefront's framework first answers `308` to the address with one slash, then the rule answers.
  Both are permanent. Case, a trailing slash, percent-encoding and query parameters take one. See
  *One redirect for repeated slashes* below to remove the first hop at the proxy.
- **Files.** An image, a download or another file is matched by a rule without a language only.
- **Rules only some buyers may follow.** A rule whose target only some signed-in buyers may see is
  never in the public rules. When a signed-in buyer opens a product, category, blog or CMS address
  that does not exist, the storefront asks the backend once whether such a rule applies to them:
  a `301` or `308` rule then answers `308`, a `302` or `307` rule answers `307`, and a `410` rule
  answers the ordinary not-found page. Everyone else gets the not-found page. On a channel whose
  default language has a prefix, an address without one is sent to the prefixed address before any
  page answers, so such a rule names the address with its prefix (`/pl/old`) or is a language rule.
  The rule form warns when a rule without a language would never apply for this reason, and names
  both ways out.

### The public rules

Each channel's public rules are what `GET /api/v1/storefront/url-redirects/map` answers to anyone,
without signing in. They never contain anything of a rule only some buyers may follow — not its old
address, its id, its target or how many there are — nor the address of a page anonymous visitors may
not see. A channel closed to anonymous visitors answers an empty map, the same as a channel with no
rules. Such rules are answered by the backend, one address at a time, only when the storefront is
about to show its not-found page to a signed-in buyer, and only to a buyer who may see the target.

### Channels closed to anonymous visitors

Every rule of a channel closed to anonymous visitors is answered as a rule only some buyers may
follow. On such a channel:

- an `always` rule over a live page does not apply: the page is served;
- a `410` rule answers the ordinary not-found page;
- a `301` rule answers `308`, and a `302` rule answers `307`;
- a rule on a file path (an image, a download) does not apply.

### Running the storefront behind a proxy

When the storefront asks about a signed-in buyer's address, it forwards the visitor's address
(`X-Forwarded-For`) as it received it. List the storefront server in the backend's
`TRUSTED_PROXY_ADDRESSES` or `TRUSTED_PROXY_HOPS`, so the limit of 60 questions a minute is counted
per visitor as well as per session. The proxy in front of the storefront must overwrite
`X-Forwarded-For` with the address it received the request from, or append that address to it:
the backend counts the address its trusted hops name, and a value the visitor sent that reaches it
unchanged would be counted in their place.

The same listing lets the storefront's reports to the not-found log count as the storefront's: up
to 2 000 new paths per channel every five minutes. A report from any other address, or one that
reaches the backend through the storefront's address with a forwarded address of its own, keeps at
most 200 new paths per sending address and 500 for all such senders together, per channel every
five minutes. Without the storefront in `TRUSTED_PROXY_ADDRESSES` or `TRUSTED_PROXY_HOPS`, its own
reports get those limits too.

A proxy that serves several channels from one storefront names the channel in `X-Sales-Channel`.
Permanent rule answers vary on that header, so a cache in front of the storefront keeps one answer
per channel.

A redirect's `Location` is resolved against the origin of the request the storefront received, and a target on that origin is sent as its path. Start the storefront with `HOSTNAME=0.0.0.0`, as the reference image does: with a loopback `HOSTNAME` such as `127.0.0.1`, Next.js gives the storefront `localhost` as that origin, and redirects then send visitors to `http://localhost:<port>/…`. The language redirects did so before this module as well.

### One redirect for repeated slashes

This is optional. A deployment that puts nginx in front of the storefront can collapse repeated
slashes there, so that `//old-page` reaches the storefront as `/old-page` and the rule answers in one
redirect:

```nginx
location / {
    # A request whose path holds "//" is forwarded with nginx's normalised URI, in which
    # merge_slashes (on by default) has collapsed the repeated slashes. Every other request
    # is forwarded exactly as the visitor sent it.
    if ($request_uri ~ "^[^?]*//") {
        rewrite ^ $uri break;
    }
    proxy_pass http://storefront_upstream;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

The storefront then serves a page at the collapsed address instead of redirecting to it; its
canonical link still names the address with one slash. Backslashes are not rewritten by this
example: a normalisation rule at the CDN is needed for those. Check the result with the tester's
live mode before relying on it.

### When an address still takes two redirects

Apart from repeated slashes, two cases take two redirects, and both are accepted:

- **Right after a URL key changes.** A rule whose target is a product keeps the target address its
  channel's last compile found. For the few seconds until the change is compiled, the rule sends
  visitors to the previous address, which the product then redirects once more to its new one.
- **A trailing slash on an address the catalogue redirects itself**, such as a product's former key:
  the storefront first removes the slash, then the product's own redirect answers. Those addresses
  are not rules, so the storefront does not know them before the page answers.

## Product and blog redirects are separate

The redirects a product or blog post keeps from its own old addresses belong to `catalog` and
`blog`, and follow the `seo` module's switch. Switching `seo` off does not stop the rules of this
module, and switching this module off does not stop product and blog redirects: the two switches
are independent.

## Importing and exporting a file

Redirects travel as a CSV file through the **import/export centre**, as the *URL redirects*
entity: `url_redirects:read` exports, `url_redirects:write` imports. One row is one rule.

| Column | Values | Default |
| --- | --- | --- |
| `action` | `upsert` or `delete` | `upsert` |
| `channel` | a sales channel **code**; empty for all channels | empty |
| `language` | a language of the channel; empty for the address as the browser sends it | empty |
| `match` | `exact`, `prefix` or `pattern` | `exact` |
| `source` | the old address (required) | — |
| `query` | `ignore`, `pass` or `match` | `ignore` |
| `applies` | `always` or `if_not_found` | `always` |
| `status` | `301`, `302`, `307`, `308` or `410` | `301` |
| `target_type` | `path`, `url`, or an entity type such as `product`, `category`, `cms_page`, `blog_post` | `path` or `url`, read from `target` |
| `target` | a path, an `https://` address, or the entity's id or business key | — |
| `keep_remainder` | `true` or `false` (prefix rules) | `false` |
| `enabled` | `true` or `false` | `true` |
| `note` | up to 500 characters | empty |
| `origin`, `id` | written by the export, ignored by the import | — |

`target` is required unless the status is `410`. `target_type` may be left out, the whole column
too: a target beginning with `/` is then a path, and one beginning with `http://` or `https://` a
full address, so a two-column list of old and new addresses from another shop imports as it is.
An old address with a query, such as `/old.php?id=7`, needs `match` in the `query` column.
Any other target needs its `target_type`, and a row without it is refused. A `target_type` that is
given always counts. An entity target may be its
id or its business key: a product SKU, a category slug path such as `tools/drills` or a bare
category key such as `drills`, a CMS page or blog slug. A key is looked up only among the
entities the importing administrator may see, so one they may not see is refused as one that does
not exist. An administrator sees a product with `catalog:read`, within the product visibility
rules, a category with `catalog:read`, a CMS page with `cms.read`, and a blog post or blog category
with `blog.read` — for an id as for a key, and in the export. A column the format does not have refuses the whole file; a file holds at most
100 000 rows.

A row is matched to a stored rule by its channel, language, match type and old address: a match
updates that rule, no match creates one, and `action=delete` deletes it. Every row is checked as a
save is, and loops and chains are checked over the whole file together with the stored rules. A
refused row is reported with its reason and the other rows go ahead; a row whose old address
appears earlier in the file is refused too. An `always` row over a live page is imported with a
warning. Rows the export marks `product` or `blog` are the products' and the blog's own former
addresses: they are skipped. Choosing *Point chains at their final page* points a row that would
chain with another redirect at the final page instead of refusing it.

**Check first.** The centre always checks the file first and writes nothing: it shows how many
rules would be created, changed, left as they are, deleted, skipped and refused, and lists each
row that is not a plain create by its row number, with its reason and warnings in the language the
administrator works in and their codes beside them. *Apply* then imports the same file. The export
writes every rule with its entity target as an id, leaves out a rule whose target the exporting
administrator may not see and says how many it left out, and writes a note beginning with `=`,
`+`, `-` or `@` so a spreadsheet shows it as text; an exported file imports back unchanged.

**While a file is applied.** Other changes to redirects wait until the apply is done. A change
that would wait more than a few seconds is refused with `URL_REDIRECT_BULK_CHANGE_IN_PROGRESS` and
can be made again once the import is done. A redirect saved between the check and the apply that
the file conflicts with — the same old address in other capital letters on a channel that ignores
case, or one rule too many for the channel — makes the apply refuse the whole file, and nothing is
written.

**Undo.** Each applied file is one change in the audit log and is listed under **Imports**, where
it can be undone: the rules it created are deleted and the ones it changed or deleted are put
back. A rule changed since the import is left as it is and listed by its old address; one that a
later import changed, or a bulk delete removed, counts as unchanged once that import or delete is
undone, so several imports can be undone one by one, the newest first. Also left is a rule whose old
address another redirect now uses in other capital letters on a channel that ignores case. An
import can be undone once. The undo checks neither loops nor the per-channel limits: a rule it puts
back may close a loop with a redirect saved after the import — the import changed `/a` → `/b` to
`/a` → `/c`, a later save added `/b` → `/a`, and the undo puts `/a` → `/b` back — and then the next
compile leaves one rule of that loop out (see *Chains, loops and live pages*).
Rules it puts back may also take a channel past its limit when it was filled meanwhile; every rule
is still served, and a new redirect on that channel is refused until enough are deleted.

## Undoing a bulk delete

Redirects deleted together from the rule list can be restored for **180 days**. The confirmation
says so, and after the delete the list offers **Undo** beside its message, until you run another
bulk action or leave the list. Every bulk deletion is also listed under **Bulk deletions**, newest
first, with when, who, how many redirects, until when it can be undone and its status, and can be
undone there by a user with `url_redirects:write`.

**Deleted by** names the administrator: first and last name, or the e-mail address when the account
has no name, and *You* for your own deletions. An administrator whose account was deleted since is
still named. Where the name cannot be read, the column shows the administrator's id; a deletion with
no administrator reads *Unknown*.

**What comes back.** Each redirect returns with its id, its values, its hit count, its last hit and
its creation time, so it keeps its place among overlapping rules: between two equally specific
rules that match one address, the older one still answers. A redirect that came from an import
keeps that link only while the import is still listed. The undo is one change in the audit log,
under the same id as the deletion.

**What stays deleted.** The undo never overwrites a redirect and never changes another one. A
redirect it cannot restore is listed with its old address and the reason, and every other one is
restored:

| Reason | What it means | How to clear it |
| --- | --- | --- |
| Another redirect now has this old address | A redirect created since uses the same old address, or the same in other capital letters on a channel that ignores case | Delete or change the newer redirect, then undo again — or keep it |
| Restored and changed since | The redirect was brought back another way and edited after | Nothing to do: the edited redirect stays as it is |
| A loop | It would send visitors in a circle with redirects saved since | Change one redirect of the loop, then undo again |
| A chain | Its new address is another redirect's old address, or the other way round | Change the other redirect, then undo again |
| Not accepted if saved today | A save would refuse it now — a reserved storefront area, a host no longer allowed, a page that no longer exists, a language the channel no longer offers, or the channel's limit — with the reason beside it | Fix the cause, then undo again |

When the channel's limit leaves room for only some redirects, the oldest come back first. An undo
that restored only part of the deletion can be run again: it tries only the redirects not yet
restored, so a redirect restored and deleted once more stays deleted. A deletion that is fully
undone cannot be undone again.

**What cannot be undone.** Turning redirects on or off together — the opposite bulk action reverses
it — and saving or deleting one redirect. An import has its own undo, under **Imports**. After 180
days the daily maintenance removes the deletion; an import's undo likewise ends 180 days after the
import.

## Redirect tester

The **Tester** screen checks a list of old addresses before a migration goes live. The list is
pasted or read from a file: one address per line, or a CSV with a `url` column and an optional
`expected` column for the address each one should end at. A list holds at most 10 000 addresses.
Each row of the report shows the first status, the number of redirects followed, the final address
and status, and a result; addresses are compared after the same normalisation the rules use. The
report downloads as a CSV.

| Result | Meaning |
| --- | --- |
| *Passed*, *Not as expected* | The row names an expected address, and the final address is that one, or is not. A final page that answers `400` or more, such as `404`, is never the expected one |
| *Redirected* | No expected address; at least one redirect was followed |
| *Removed (410)* | No expected address: the way ends in a `410` |
| *Not redirected* | No expected address: simulate found no redirect for the address; live, the storefront answered without one, see the final status |
| *Not an address* | The line starts with neither `/` nor `http://` or `https://`; a live run sends no request for it |

Only rows with an expected address count as passed or not as expected.

- **Simulate** (`url_redirects:read`) checks the list against the channel's rules as last
  compiled, following rule to rule, with no request to a storefront and nothing saved. An address
  only signed-in buyers who may see the target are redirected from is reported *Only for some
  buyers*. An address a product or blog post keeps as a former key is named as such and followed as
  the storefront follows it, with a `308` to the current address. While the `seo` module is off, or
  where the product or post has no page in that language, it is named and not followed.
- **Live** (`url_redirects:write`) requests each address from a storefront and follows its
  redirects, up to 10. The run is carried out in the background, four addresses at a time, and is
  kept for 14 days. The screen shows its progress and can stop it; the rows already checked are
  kept. A run still queued or running 6 hours after it started — its background work stopped — is
  marked failed by the daily maintenance, with the rows it checked kept.

**Where a live run may send requests.** Two kinds of storefront address are accepted, and every
redirect is checked against them again before it is followed:

- the channel's **own storefront**: the origin of `sales_channels.storefront_url`, or of
  `STOREFRONT_BASE_URL` when the channel has none. It needs no setup, so a staging instance tests
  its own staging storefront;
- a host on **`url_redirects.tester_allowed_hosts`**. Such a host is refused when it resolves to a
  private, loopback or link-local address, unless the deployment lists that network in
  `OUTBOUND_ALLOWED_CIDRS`.

Changing either list needs `settings:write`. A redirect to any other host ends the row as *Left the
allowed hosts*, without a request there. An address only some buyers may see is not requested: a
live run sees the storefront as an anonymous visitor does, and reports it *Only for some buyers*.

**What a request carries and how far it goes.** Each request is a `GET` with the user agent
`EndoraRedirectTester/1` and no cookies. The credentials in `url_redirects.tester_basic_auth`, when
set, are sent to the run's starting address only, and appear in no answer and no report. A request
gets 10 seconds. From the channel's own storefront at most 64 KiB of the page is read: the tester
needs the status and the redirect, not the page. An answer from an allowed host is read whole, up to
1 MiB; one larger than that ends its row as an error (`response_too_large`).

**Limits.** One live run at a time per administrator and two on the instance; at most 50 000
requests per run, the rows beyond ending as an error; and at most five requests a second to one
host, across every run.

| Verb + Path | Permission | Purpose |
| --- | --- | --- |
| `POST /test-runs/simulate` | `url_redirects:read` | Check a list against the rules: `{ channelId, rows: [{ url, expected? }] }` or `{ channelId, csv }`; answers each row inline |
| `POST /test-runs/live` | `url_redirects:write` | Start a live run: the same list and `baseUrl`; answers `202` with the run |
| `GET /test-runs` | `url_redirects:read` | The latest live runs |
| `GET /test-runs/:id` | `url_redirects:read` | A run and a page of its rows (`offset`, `limit` up to 1 000) |
| `GET /test-runs/:id/results.csv` | `url_redirects:read` | The run's report as a CSV |
| `POST /test-runs/:id/cancel` | `url_redirects:write` | Stop a run |

Starting and stopping a live run are each one change in the audit log; a simulation is not.

Every live run is answered with `createdByAdminUserId`, the administrator who started it, and
`createdByName`, that administrator's name as *Deleted by* shows it under *Undoing a bulk delete*,
or `null` when it cannot be read. The audit log records the id only.

| Code | Status | When |
| --- | --- | --- |
| `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` | 422 | The address to test against is neither the channel's own storefront nor an allowed host, or the allowed host resolves to a private address the deployment does not list (`details.host`) |
| `URL_REDIRECT_TEST_LIMIT_REACHED` | 429 | A live run is already going for this administrator, two are going on the instance, or the list has more than 10 000 addresses (`details.limit`: `per_administrator`, `per_instance` or `addresses`) |

## Admin API

Base path `/api/v1/admin/url-redirects`. Every write is one audited change with the rule's full
values before and after.

| Verb + Path | Permission | Purpose |
| --- | --- | --- |
| `GET /rules` | `url_redirects:read` | List rules. Filters: `channelId` (a channel id lists that channel's rules and the all-channels rules; `all` lists the all-channels rules only), `languageCode`, `matchType`, `origin`, `statusCode`, `enabled`, `health`, `q`, `targetEntityType`, `targetEntityId`; sort by `source`, `hits`, `lastHitAt` or `createdAt`; 50 per page, at most 200, with a `cursor` |
| `GET /rules/:id` | `url_redirects:read` | One rule, with the address its target leads to in each language |
| `POST /rules` | `url_redirects:write` | Create a rule; `statusCode` defaults to `301`; optional `confirmShadowing` and `flattenChains`; optional `notFoundEntryId` takes that entry of the not-found log off the open list; an entry that does not exist, or belongs to a channel the rule does not apply to, is refused with `400` |
| `PATCH /rules/:id` | `url_redirects:write` | Update a rule; `expectedVersion` is required |
| `DELETE /rules/:id` | `url_redirects:write` | Delete a rule |
| `POST /rules/bulk` | `url_redirects:write` | Enable, disable or delete up to 1 000 rules by id: `{ affected, operationId }`, where `operationId` is the bulk deletion a delete recorded for its undo and `null` otherwise |
| `POST /rules/bulk/validate` | `url_redirects:read` | What disabling or deleting up to 1 000 rules by id would leave behind: `{ warnings }`; writes nothing |
| `POST /rules/validate` | `url_redirects:read` | Every refusal and warning a save would meet, and the normalised source; writes nothing |
| `POST /rules/check-url` | `url_redirects:read` | Which rule answers an address on a channel, what it does, and whether the address is a live page |
| `GET /target-entity-types` | `url_redirects:read` | The entity types a rule's target may name: those registered by modules that are switched on |
| `GET /channels` | `url_redirects:read` | Each channel's last compile: revision, time, counts, limits in use, since when its compile fails (`failedSince`, `null` once one succeeds), and its warnings, each naming the rule by its source and language |
| `GET /imports` | `url_redirects:read` | The applied imports, newest first: file name, time, counts, and whether each can still be undone |
| `POST /imports/:id/revert` | `url_redirects:write` | Undo an import: `{ reverted, conflicts: [{ ruleId, sourceDisplay, reason }] }` |
| `GET /operations` | `url_redirects:read` | The bulk deletions that can still be undone, newest first: time, administrator (`requestedByAdminUserId` and `requestedByName`), count, `undoStatus`, the last undo's conflicts and `expiresAt`; 50 per page, at most 200, with a `cursor` |
| `POST /operations/:id/undo` | `url_redirects:write` | Undo a bulk deletion: `{ operationId, undoStatus, restored, conflicts: [{ ruleId, sourceDisplay, reason, details }] }` |
| `GET /not-found` | `url_redirects:read` | One channel's not-found log: `channelId` is required; `q`, `includeDismissed`; sort by `hits` or `lastSeenAt`; 50 per page, at most 200, with a `cursor`; `droppedLastDay` counts the paths not kept over the last day |
| `POST /not-found/:id/dismiss` | `url_redirects:write` | Dismiss an entry; dismissing it again changes nothing |

Administrator names are read from the **Admin users** module (`admin_users`), once per answer. Without it,
`requestedByName` and `createdByName` are `null` and the ids stay; nothing else changes. Admin users
cannot be switched off from the modules screen, so this happens only on an instance that does not
install it.

The storefront reports to `POST /api/v1/storefront/url-redirects/telemetry`, for the channel of
the request: `{ hits: [{ ruleId, count, lastAt }], notFound: [{ path, count, firstAt, lastAt }],
dropped }`, at most 2 000 hits and 1 000 paths, at most 64 KB, answered `202` with no body. Each
`count`, and `dropped`, is at most 1 000 000; a rule or a path repeated in one report is summed and
capped there too. A hit on a rule that is not in the channel's public rules is ignored. The route takes 120 requests a minute
per address.

The file itself is imported and exported through the import/export centre:
`GET /api/v1/admin/export/url-redirects.csv` (with the rule list's `channelId`, `languageCode`,
`origin` and `enabled` filters; the `X-Export-Omitted-Not-Visible` header counts the rules left
out) and `POST /api/v1/admin/import/url-redirects` (with `dryRun`, `flattenChains` and
`fileName`; up to 20 MiB).

Each rule carries its `tier` and `health` as the channel's last compile left them: `tier` is
`public` (served to everyone), `lazy` (answered only on a would-be not-found page to a signed-in
visitor who may see the target) or `none`; a rule saved or changed since the last compile is
`not_compiled` until the next one. A rule whose source a release protected after it was saved (see
*Addresses a rule may not use*) is `source_protected` at once, without a compile. A rule that applies to all channels is read on the channel the
list is filtered by, otherwise on the default channel.

`origin=product` and `origin=blog` list the former keys products and blog keep themselves, read-only:
they answer with a permanent redirect when the key is no longer a live one, cannot be edited here,
and have the health `kept_by_owner`. While the `seo` module is off they do not redirect: they are
still listed and exported, turned off (`enabled: false`), with the health `kept_by_owner_inactive`. After `seo` is switched
off or on, the storefront can keep the previous answer for a product's former key for a little over
a minute, the time it caches that answer.

A `health` filter, and `origin=product` or `origin=blog`, are applied after the rows are read, so
one request reads a bounded part of them: at most 5 000 rules, or 10 pages of 200 former keys. A
page may then hold fewer rows than `limit`, or none, while `nextCursor` is set; follow the cursor
until it is `null`. The rules screen follows it itself, up to 20 further requests at a time, and
then offers *Search further* rather than saying nothing matches.

A rule whose target is an entity shows the entity's address in each language (`resolvedTarget`),
also when the administrator may not see that entity. `targetLabel` is the entity's name, present
only when the administrator may see the entity: products, categories, CMS pages, blog posts and
blog categories supply names. It is absent when the module that owns the entity is off, and for an entity the
administrator may not see.

### Errors

| Code | Status | When |
| --- | --- | --- |
| `URL_REDIRECT_RULE_NOT_FOUND` | 404 | No rule has this id |
| `URL_REDIRECT_SOURCE_INVALID` | 422 | Empty, `/`, not a path, too long, `.` or `..` segments, invalid encoding, or a query that does not fit the query handling (`details.reason`: `query_without_match`, `match_without_query`) |
| `URL_REDIRECT_SOURCE_PROTECTED` | 422 | A technical address or a reserved storefront area (`details.segment`) |
| `URL_REDIRECT_SOURCE_TAKEN` | 409 | Another rule has the same channel, language, match type and source (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_CASE_VARIANT` | 422 | Another rule's source differs only in case, on a channel that ignores case |
| `URL_REDIRECT_CASE_VARIANTS_EXIST` | 422 | `url_redirects.case_sensitive` cannot be switched off: rules differing only in case apply there |
| `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` | 422 | The source looks like a regular expression (`details.token`) |
| `URL_REDIRECT_PATTERN_INVALID` | 422 | A wildcard where it is not allowed, more than eight, or no leading literal segment |
| `URL_REDIRECT_TARGET_INVALID` | 422 | A malformed path or address, a `.` or `..` segment in its path (`details.reason`: `dot_segment`), a `$n` the pattern does not produce, or a target on a `410` |
| `URL_REDIRECT_TARGET_OFFSITE` | 422 | Protocol-relative, a backslash, not `https`, an address whose path starts with `//`, or a host that is not allowed (`details.host`) |
| `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND` | 422 | No module registers that entity type, or the entity does not exist |
| `URL_REDIRECT_LOOP` | 409 | The rule would close a loop (`details.ruleIds`) |
| `URL_REDIRECT_CHAIN` | 409 | The rule would make a chain (`details.chain`); resend with `flattenChains`, except for a target that is a former address its owner redirects (`details.formerKey: true`) |
| `URL_REDIRECT_SHADOWS_LIVE_PAGE` | 409 | An `always` rule over a live page; resend with `confirmShadowing` |
| `URL_REDIRECT_LIMIT_REACHED` | 422 | The channel's limit is reached (`details.limit`: `rules` or `patterns`) |
| `URL_REDIRECT_LANGUAGE_NOT_SERVED` | 422 | The channel does not offer the language |
| `URL_REDIRECT_VERSION_CONFLICT` | 409 | Someone changed the rule since it was read |
| `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` | 409 | The import was already undone, or can no longer be undone |
| `URL_REDIRECT_BULK_CHANGE_IN_PROGRESS` | 409 | Redirects are being changed in bulk — an import, or its undo, is being applied; try again in a moment |
| `URL_REDIRECT_OPERATION_NOT_FOUND` | 404 | No bulk deletion has this id, or it is more than 180 days old |
| `URL_REDIRECT_OPERATION_ALREADY_UNDONE` | 409 | Every redirect of the bulk deletion is already restored |

## Permissions and admin screens

| Permission | Allows |
| --- | --- |
| `url_redirects:read` | View redirects, the not-found log and tester runs |
| `url_redirects:write` | Create, import and delete redirects; run the tester against a storefront |

The **URL redirects** entry sits in the sidebar beside SEO. The command palette (⌘K / CTRL+K)
offers *URL redirects*, *New URL redirect*, *Addresses not found* and *Redirect tester*.

- **Rules** lists the redirects with filters for channel, origin, language, match type, redirect
  type, on or off, and health, a search over old and new addresses, and a sort by hits or most
  recently hit. The filters, search and sort stay in the page address, so a link or a return from
  a rule keeps them. Each row shows its health; a rule the last compile serves only to signed-in
  buyers who may see the target, where the page would be not found, is marked *Signed-in buyers
  only*. A rule saved before a release protected its old address is marked *Never redirects*: it stays
  as it is until you give it another old address or delete it. An entity target shows its name, when the operator may see the entity, and its address in
  each language, also when the operator may not see the entity. Selected rules can be turned on, turned off or deleted together, and a bulk delete can be undone right after it — see *Undoing a bulk delete*. The rows *Kept by
  products and blog* are read-only and cannot be opened or selected: those modules keep their
  former addresses themselves.
- **The rule form** checks the rule as it is typed and says while it checks, when it finds no
  problem, and when the check could not run. A refusal about one field, such as an old address
  another rule already has, shows at that field; the rest are listed under the form, each marked
  as blocking the save or as a warning. A rule that would hide a live page, or chain with another
  redirect, asks to confirm the page or to flatten the chain; changing the rule withdraws the
  confirmation. A loop is described once, by the old addresses of its rules, with their languages.
  The
  entity types offered are those the modules switched on register. A product, category or CMS
  page target is picked from its list; any other type by its id, and a saved target shows the
  address it leads to, and a saved blog post or category its name when the operator may see it. Query
  string and *Applies* sit under *Advanced matching*. After a save or a delete the list says
  what was done.
- **Status per channel** shows each channel's last compile: its revision and time, its rules
  against the per-channel limits, marked *Near the limit* from 90 %, and its warnings, each
  linking to its rule by the rule's old address and language. A warning about the whole channel,
  or about a rule deleted since, has no link. Warnings beyond those listed link to the rules list
  for that channel. A channel whose compile fails says since when. The redirects applied before keep
  working, and the compile is tried again every 15 minutes and after each change; a message that
  stays for an hour is one for whoever runs the platform, who finds the cause in the backend's log.
- **Tester** checks a list of old addresses against the rules, or against a storefront, and shows
  where each one ends — see *Redirect tester*.
- **Imports** lists the applied files, newest first, with their counts, and undoes one after a
  confirmation. Rules changed since the import are listed, each linking to its rule. The file is
  checked and applied in the import/export centre, which the screen links to.
- **Bulk deletions** lists the deletions of several redirects at once that can still be undone,
  with their status and the redirects the last undo left out, and undoes one — see *Undoing a bulk
  delete*.
- **Not found** lists one channel's not-found log, most asked-for first or most recently seen
  first, with the first and last time, *Create redirect* and *Dismiss* — see *The not-found log*.
  The channel, the sort and the filter stay in the page address, and a rule saved from an entry
  comes back to the same view.

A user with `url_redirects:read` alone sees every screen; a stored rule opens read-only, with a
notice saying so.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `url_redirects.enabled` | on | The module's switch |
| `url_redirects.case_sensitive` | off | Compare letters with their case |
| `url_redirects.automatic_enabled` | on | Leave a redirect when a tracked page gets a new address — see *Automatic redirects* |
| `url_redirects.allowed_external_hosts` | empty | Hosts outside the platform a target may name, one per line; exact host names only, no wildcard and no IP address |
| `url_redirects.not_found_log_enabled` | on | Log addresses that were not found |
| `url_redirects.not_found_retention_days` | 90 | How long a not-found address is kept, from 7 to 365 days |
| `url_redirects.tester_allowed_hosts` | empty | Hosts other than the channel's own storefront the tester may call; exact host names only |
| `url_redirects.tester_basic_auth` | empty | `user:password` the tester sends to a protected storefront |

## Switching the module off

While URL redirects is off, its API answers `503 MODULE_DISABLED`, the sidebar entry, palette
actions and settings disappear from the admin, and no redirect rule applies: the storefront answers
every address as it did without the module, within 15 seconds. The storefront stops reporting to
the not-found log, and a report that still arrives is refused. Nothing is deleted: the rules apply
again, and the log and the hit counts carry on, when the module is switched back on.

A rule can also point at an entity of **another** module, such as a CMS page or a blog post. While
that module is off, the rule does not apply, because its target has no address. It applies again by
itself when the module is switched back on; nothing needs saving. Both reach the storefront
within about 15 seconds. This holds as well for a module switched from the command line while no
backend process runs, as during an upgrade: a process that starts compares the modules each
channel's redirects were last prepared with against the modules switched on, and prepares them again
where they differ.

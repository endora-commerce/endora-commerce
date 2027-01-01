---
title: Product feeds
description: Provider-shaped product feeds per sales channel — scheduled generation, tokenised pull URLs and SFTP/FTP/HTTP push
---

# Product feeds

The `product_feeds` module turns the catalogue of one sales channel into a
**provider-shaped feed file** — a Google Merchant Center XML document, a Meta catalogue, a
marketplace flat file — publishes it at a **stable, tokenised URL** the provider fetches
anonymously, and regenerates it on a per-feed schedule.

Feeds leave the platform two ways. **Pull** is the original one and still the default: the
provider fetches the tokenised URL, or an administrator downloads the file. **Push** arrived
later — each successful run can also send its file to a partner's server over SFTP, FTP or
HTTP. The two are independent, so a feed can do both.

## For operators

### What a feed is made of

A feed is four choices and nothing else at creation time:

| Choice | Meaning |
| --- | --- |
| **Template** | Which fields the file carries, in which order, and in which format (XML, CSV, TSV). |
| **Sales channel** | Which catalogue the feed publishes. This is also what scopes prices and links. |
| **Language** | Which translation of names, descriptions and category paths is written. |
| **Name** | What you will recognise it by. The public URL is derived from the feed, not the name. |

Everything else — criteria, schedule, price presentation, price book, tax country — has a working
default and is edited afterwards on the feed's **Settings** tab.

### Creating your first feed

1. Go to **Sales channels → Product feeds** and press **New feed**.
2. Pick the **Google Merchant Center** template, the channel you sell that catalogue on, and the
   language. The screen shows the derived settings (currency, price presentation) as you choose.
3. Save, then press **Generate now** on the feed's page.
4. When the run finishes, the **Feed link** card shows the URL. Copy it into Merchant Center as a
   scheduled fetch.

Until the first successful run there is deliberately **no URL on screen**: a link that answers
`404` is worse than no link.

### The five shipped templates

They are not equivalent, and the difference is visible before you choose one.

| Template | Format | Granularity | State |
| --- | --- | --- | --- |
| Google Merchant Center | XML (RSS 2.0 + `g:`) | Per variant | **Ready to use** |
| Meta catalogue | XML | Per variant | **Ready to use** |
| Amazon flat file | TSV | Per product | **Starting point** |
| eBay | CSV | Per product | **Starting point** |
| Allegro | CSV | Per product | **Starting point** |

"Ready to use" means the field list is complete for that provider's required set. "Starting point"
means the template carries only identity, price, availability, link and image — the fields every
marketplace needs — and you are expected to add that marketplace's own attributes in the template
editor. The three marketplaces ship as skeletons because this version has no API integration with
them, so their exact required set is a per-account matter.

System templates cannot be edited. **Duplicate** one and edit the copy; the original stays as the
platform shipped it, and a deleted system template is restored on the next start.

### Building or editing a template

**Sales channels → Feed templates → New template** or **Duplicate**. The editor is a visual list of
output fields: each row is *output name ← source*, with an optional fallback and a "required by the
provider" flag.

- **Bindings are chosen, never typed.** The source picker lists what exists in this installation —
  product fields, attributes and custom fields, images, prices, category paths, the provider
  category. A source the current output format cannot express is shown disabled **with the reason**,
  not hidden.
- **Reordering works by keyboard alone.** Grab a row with `Space`, move with `↑`/`↓` or `Alt+↑/↓`,
  drop with `Space`, cancel with `Escape`. Every move is announced. On touch devices each row has
  explicit move buttons, and long lists offer **⋮ → Move to position…**.
- **The preview evaluates a draft.** Pick a sample product and see, per field, the value the file
  would carry, where it came from (source or fallback), and whether the item would be emitted or
  skipped. It writes nothing — no run, no audit entry.
- **Problems are surfaced continuously**, in a bar above the list. **Save** is never disabled
  because of a validation problem; it tells you what is wrong instead.
- Removing a field the provider requires asks for confirmation once, naming the consequence. It is
  neither silently accepted nor blocked.

Templates move between installations as JSON: **Export…** on a template, **Import** on the templates
list. The document carries no ids, no timestamps, no tokens and no feed bindings, so exporting an
unchanged template twice produces byte-identical files. A field whose source does not exist in the
target installation imports as **unbound** and is reported; a feed on a template with unbound fields
fails its run naming each one, rather than publishing a file with holes.

### Narrowing a feed to part of the catalogue

The **Criteria** region on the Settings tab is the same rule builder promotions use. An empty rule means "every eligible product of this channel". A category criterion includes
the whole subtree. An amount takes a comma or a dot as its decimal sign, *between* has two fields, and
a list is separated with semicolons; when you leave a field, the line below it says how the value was
read. A feed uses only the first value of *is*, *is not*, *contains* and *starts with*, so these take one.

*More than*, *less than*, *from*, *up to* and *between* on an attribute compare numbers as numbers and dates
(`YYYY-MM-DD`) as dates; both ends of *between* count. A product whose value is neither, or has no
value, does not match, and a condition whose bound is empty or a word matches nothing.

The panel shows a **live match count** as you edit. That number is computed from the same prices and
the same channel scoping the next run will use, so it is the number of items the run will consider —
not an estimate.

Two things a rule can never do:

- **widen the feed.** Active, not archived, a member of this feed's channel, and visible to an
  anonymous visitor is a floor no criterion can lift. "Visible to an anonymous visitor" is the whole
  of the answer, not only the `public` switch: a product that is public **but** reserved to named
  organisations stays out, because the file is fetched by Google and a link nobody outside those
  organisations can open is an advertisement for a 404 — and for the existence of an assortment
  somebody else was promised exclusively;
- **silently match everything.** A criterion naming an attribute that has since been deleted fails
  the run with a configuration error, rather than quietly matching the whole catalogue.

If a rule matches nothing, the run ends as `empty` and the **previously published file keeps
serving**. The panel warns you about that before you save, not afterwards.

### Prices in a feed

A feed publishes the prices **anyone** would see on its sales channel — a feed is fetched by a
provider, which is nobody's buyer, so no organization's or customer group's contract price ever
reaches it. Each product is priced at quantity 1, in the feed's currency, by the price books
(the `price_lists` module): its base price, or a catalogue price book for everyone on the channel,
or a sale when it is lower. A product with no price in the feed's currency is skipped with
`missing_price`.

A template that lists **one item per variant**, as the Google and Meta templates do, publishes each
variant at its own price: the one the product page shows when the visitor picks that variant. A
variant without a price is skipped with `missing_price`, and the product's other variants stay. A
template with one item per product publishes the product's own price.

The availability is the variant's too: that of the product's stock while its variants share it, and
of the variant's own stock once the product counts stock per variant, so a sold-out variant is
`out_of_stock` while another is `in_stock`. It goes by the pieces an order can still
take, on hand less reserved, in the warehouses that orders on the feed's channel are placed against, as
the product page does: a product whose pieces are all reserved is `out_of_stock`.
A template with one item per product says `in_stock` when any variant is.

#### Products ordered below zero {#backorder}

A product with nothing left can still be ordered when **Allow ordering below stock (backorder)** is on for it and *Allow
ordering below stock (negative stock)* for the feed's channel. Google has the value `backorder` for it, and shows such an
item only with the date it ships, `availability_date`. The shop does not know that date, so the item is
`out_of_stock` until you give it one:

1. Create a product attribute for the shipping date, with values such as `2027-02-15`, and fill it in.
2. **Duplicate** the Google template and add a field with the output name `g:availability_date` that
   takes this attribute. Use the copy in the feed.

An item is then `backorder`, with its date, while the date is ahead and at most one year away. With no
date, a date gone by, a later one or one not written as an ISO 8601 date, it is `out_of_stock`. The date is left out
of every item that is not `backorder`.

- **The product page has to show the same date**, or Google can refuse the item. Make the attribute
  visible in the shop, for example. Keeping the date true is up to the shop.
- Any template of your own works the same way when it has a field named `availability_date` or
  `g:availability_date` and one bound to *Availability*. A template for Meta does not: its feed has no value for such a
  product, so the item stays `out_of_stock`.
- The *Stock* criterion of a feed goes by the pieces: such a product is out of stock there.

The images of a variant are the ones chosen for it in the product editor, in the order of the
gallery, else all images of the product. Its link opens the product page with that variant chosen
(`?variant=<sku>`).

A price is written at two places. A gross feed — the default presentation — adds the tax rate of
the feed's tax country to the net price and rounds the exact result half-up: 29.50 at 23 % is
published as 36.29, the gross the storefront shows beside the same net price. A price with more
than two decimal places is never rounded — see *A price below one cent* below.

#### A price below one cent

A price book holds up to four decimal places, so a screw can cost 0.0125 PLN. A feed cannot say
that: Google Merchant Center takes at most two decimal places and rounds anything longer itself, so
0.0125 PLN would reach the ad as 0.01 PLN while the product page shows 0,0125 PLN — a price mismatch,
and Google disapproves products for it. So a feed **publishes such a product as a pack**:

- the price is the price of **N pieces**, where N is the smallest of 10, 100, 1 000 and 10 000 that
  makes it exact to the cent — 0.0125 PLN is published as 100 pieces at 1.25 PLN, 9.045 PLN as 10
  pieces at 90.45 PLN. Nothing is rounded on the way;
- a gross feed adds the tax to the pack's net price, as a basket line of that many pieces is
  charged: 1.25 PLN at 23 % is published as 1.54 PLN;
- the price and the price before discount of one product are of the same pack — the larger one
  either of them needs;
- the pack size goes in the template's **pack fields**. The Google Merchant Center template carries
  three: `g:multipack` (N), and `g:unit_pricing_measure` and `g:unit_pricing_base_measure` (both
  `100ct` for a pack of 100), so Google shows the unit price as *1,25 PLN / 100 ct* — the exact pack
  price — rather than a rounded price per piece. A pack of 1 000 or 10 000, which only a price with
  five or six decimal places needs, carries `g:multipack` alone: Google's unit-pricing base takes 1,
  10 or 100 pieces;
- every pack field is **empty, and so left out of the file**, for a product whose price has two
  decimal places. Those products are published exactly as before.

A template with no field bound to **Pack size (prices below one cent)** cannot say what such a price
is the price of, so the product is **left out of that feed** and the run lists it under
`sub_cent_price_without_pack_field`, naming the price and the pack it would need. That is the case
for the Meta catalogue template and the three marketplace starting points, whose providers this
version does not publish a multipack to, and for a copy of the Google template made before 0.109.0.
To publish such products in a template of your own, add a field in the template editor with the
source **Pack size (prices below one cent)** under *Price and stock* — and the two *pack as a count*
sources, if the provider takes Google's unit-pricing fields. A price that would need a pack larger
than 10 000 is left out with `sub_cent_price_beyond_pack_limit`; a price book's four places never
need one.

This applies to every feed; there is no setting for it. The storefront product page shows the price
of one piece; Google's multipack rules ask the landing page to show the multipack's price too, so
watch the Merchant Center diagnostics for products published this way.

A feed can instead be **pinned to one price book**: choose it under *Price book* in the *Prices*
section of the feed's *Settings* tab, or set the feed's `priceListId` through the admin API
(`POST /api/v1/admin/product-feeds`, `PATCH /api/v1/admin/product-feeds/:id`). The picker offers
the price books in the feed's currency; the ones that would not publish for the feed now are listed
disabled, with the reason beside their name, and *No price book* unpins the feed. The book the feed
is already pinned to stays selectable whatever its state. Choosing a book needs the permission to
view price lists as well as to edit product feeds; without it the picker is shown disabled and says
which permission it needs. The picker reads `GET /api/v1/admin/product-feeds/:id/price-book-options`
(`product_feeds:read` and `price_lists:read`): every book in the feed's currency, plus the pinned one
whatever its currency, each with `unpublishableReason` (`null` when it would publish). A pinned feed then publishes that book's own lines — fixed prices, and percentages or
adjustments taken off the catalogue price the channel would charge without that book — and **a
product, or a variant, the book does not price is absent from the feed**. A variant takes the book's
row of its own, else the book's rows for its product over the variant's catalogue price. A base price book publishes its base prices. The pinned book publishes **only
while it applies to anyone on the feed's channel at generation time**:

- it is *Active* or *Scheduled*, and the run falls between its start and end dates;
- it is assigned to the feed's sales channel, and the channel sells in the feed's currency (a base
  price book needs no channel);
- it is for everyone — a book for selected organizations or customer groups never publishes, for
  the same reason an organization's price never reaches an unpinned feed;
- it is in the feed's currency, and it still exists.

While one of these does not hold, the feed's page shows a warning naming which, and the feed
publishes no prices from the book. **When a run finds that the pinned book does not apply, it
withdraws the feed's published file** instead of generating one: the run ends *Withdrawn*, with the
reason on its page, and within a minute at most the feed's link answers as for a feed that has
never been generated, until the book applies again and a later run publishes a new file. This is
not a failed run — no failed-run notification is raised, nothing is delivered — and the last good
file is deliberately not kept serving. The withdrawn file is not deleted: it can still be downloaded
from the run that produced it, and the usual retention removes it after the next publish. While the
feed's last run is the withdrawal, the feed's page says the file was withdrawn. The live match count of
*Criteria* and the price-range criterion use the same prices the next run will publish, read for the
product itself: in a feed with one item per variant the criterion chooses products by the product's
own price, and a chosen product lists every variant that has a price. The *Stock* criterion works the
same way: a product with one variant in stock is in stock, and its sold-out variants are listed as
`out_of_stock`.

### Category mapping (Google and Meta)

Both providers understand their own product taxonomy. The platform ships those taxonomies (Google's
5 595 categories, Meta's 2 967, each in English and Polish), so generating a feed never depends on
reaching Google or Meta.

Open the mapping screen from the command palette (⌘K / CTRL+K → *Feed category mapping*). Map a shop
category to a provider node and every descendant inherits it, unless it carries a mapping of its
own; where several assigned categories apply, the deepest mapped one wins, deterministically. A
coverage strip shows how many categories are mapped, inherited or unmapped.

- An **unmapped** category is not an error: the field is omitted and the item is still emitted, with
  a warning on the run so you can find it.
- When a newer taxonomy revision comes into use and a node you mapped no longer exists, the mapping
  is kept and flagged **stale** — never remapped to a guess and never deleted. The screen lists
  stale mappings for review. A revision only comes into use when you promote it on
  [Taxonomy updates](#taxonomy-updates); installing one changes nothing.
- Above 1 000 shop categories the screen switches from a tree to a paged flat list grouped by
  parent, with the same rows and the same coverage strip.

### Taxonomy updates

Google and Meta reorganise their category lists once or twice a year. The platform can check for a
newer list and install it — and installing one **changes nothing** until you say so.

**It is off by default, and off is a fully supported state.** With the switch off the platform makes
no outbound request at all: no scheduled check, no manual check, no probe at boot. Many
installations run this way on purpose, and an air-gapped one has to. Turning it on is one setting,
on a screen that names the exact addresses that will be contacted before you flip it.

**Turning it on.** *Settings → Taxonomy updates* (`product_feeds_taxonomy`):

| Setting | What it does |
| --- | --- |
| Check for new taxonomy revisions | The master switch. Off by default. |
| When to check | A cron expression with five fields (minute, hour, day of month, month, day of week), interpreted in **UTC**. Defaults to `0 4 * * 1`, Monday 04:00. Any other text is refused; a stored value that is not valid is ignored, the default is used and the log says so. These lists change once or twice a year, so checking more often buys nothing. |
| Google / Meta category list (English, Polish) | The four addresses that will be downloaded. Point them at an internal mirror or a proxy if this platform cannot reach the providers directly — that is the supported answer for a deployment behind a proxy. `https` only. |
| Category lists kept per provider | How many revisions to retain. The list in use, the newest one nobody has decided about, and any list still holding a category one of your mappings points at are never deleted, whatever this is set to. |

**What a check does.** It downloads both language files for a provider, checks that they really are
a category list, and compares them with what you already have. If the list is genuinely different it
is installed **inactive**: your feeds keep using the list they were using, no mapping's status
changes, and the only visible effect is a new row on *Product feeds → Taxonomy updates* (⌘K /
CTRL+K → *Taxonomy updates*). If the file has not changed, nothing is created.

**Reading a check.** The screen lists every check with its outcome and, when something went wrong, a
reason written to tell you **whose side the problem is on**:

| Reason | What it means |
| --- | --- |
| `transport` | This server could not reach the provider — usually no outbound internet, or a proxy or firewall. Point the source address at your proxy or an internal copy. |
| `not_found` | The provider no longer publishes a file at that address. Find the current one in their documentation and update the setting. This is the only failure that raises a notification, and it does so once per transition into failure, not once per check. |
| `http_status` | The provider answered with an error. Usually temporary on their side; the next check retries. |
| `not_taxonomy` | The address returned a web page — often a login screen or a proxy notice. Open it in a browser to see what it actually serves. |
| `empty` / `truncated` / `too_large` | The download was empty, cut short, or larger than the platform will accept. Nothing was installed. |
| `no_nodes` / `implausible` | The file downloaded but no categories, or far too few, could be read from it. Nothing was installed. |
| `incomplete_languages` | One language downloaded and the other did not. A list is installed only when both are complete. |

**In every one of those cases your feeds are unaffected** and keep using the list already installed.
A failed check never fails a generation run, never fails boot and never retries in a storm — the
next scheduled check is the retry, and *Check now* is there for impatience.

**Promoting.** A revision only comes into use when you promote it, and you can only reach the
promote button through the impact preview. That preview is computed from your real data and tells
you what you actually need to know: how many of your mappings would need a new category, how many
would start working again, and — the number that matters — how many of your shop categories would
**stop sending a provider category at all**, counting the ones that inherit through an ancestor.
Promotion is audited, atomic, and reversible: going back to the earlier list is the same action
against the earlier row.

The request carries the impact figure you were shown, so if a colleague edits mappings while your
preview sits open the promotion is refused and the numbers are recalculated. Nothing about this
mechanism can change what a feed emits without somebody reading that screen and pressing the button.

### Scheduling

On the Settings tab, choose a preset (hourly, every 4 hours, daily, …) or **Custom** with a 5-field
cron expression and an IANA timezone. A custom expression is echoed back in plain language ("Every 4
hours, at minute 0") and the next occurrence is always shown.

A custom expression is five numeric fields separated by single spaces: minute (0–59), hour (0–23),
day of month (1–31), month (1–12) and day of week (0–7, where both 0 and 7 are Sunday). Each field
is `*`, a number, a range `a-b`, a step `*/n`, `a/n` or `a-b/n`, or a list of these separated by
commas. Month and day names such as `JAN` or `MON` are not accepted. A step may be larger than the
field (`*/90` in the minute runs at minute 0). A schedule that can never run is refused when it is
saved, and the message names the field that is wrong, for example "The hour must be between 0 and
23.":

- a value outside its field's range;
- a step of 0;
- a range whose start is above its end, such as `5-1`;
- a value named twice in one field, such as `0,0`, `*/15,0`, `1-5,3` or `2,2`, which the scheduler
  refuses. In the day of the week both 0 and 7 are Sunday, so `0,7` and `1-7,0` name it twice; a
  range through 7 on its own, such as `0-7`, names each day once. With a single month the days it
  does not have are left out first, so `30,30,1 2` is 1 February once;
- a day of the month that none of the chosen months has, such as `30 2` (30 February), when the day
  of the week is `*`. Any other day of the week is an alternative to the day of the month, so
  `0 0 31 4,6 1` runs on the Mondays of April and June, `0 0 30 2 1` on the Mondays of February and
  `0 0 31 4 0-7` every day of April.

A feed saved before these schedules were refused may still hold one. It loads and lists as before
and never runs on schedule. Its Settings tab shows the schedule as not valid, with the reason, and
says that it never runs; you can save the rest of the feed without changing it. Choose a valid
schedule to make the feed run again. A schedule that names a value twice in one field ran until the
platform moved to BullMQ 6 (0.118.0), which refuses it: its Settings tab names the field and says
that the feed has stopped being generated on schedule. Save it without the repeat. The list of feeds
shows *Schedule not valid* in the *Next run* column for every such feed, and each start of the
platform writes the name of the feed to the log. The
`product_feeds.taxonomy_fetch_cron` setting is read the same way: a stored value the scheduler
refuses is replaced by the default schedule, and the log says so.

- A tick that arrives while the previous run is still going is **skipped, with a reason** — never
  queued behind it. Skipped ticks appear greyed in the run list.
- The admin warns when a feed's average run duration approaches its interval.
- Disabling a feed stops both the schedule and the public URL.
- Postgres is the source of truth for schedules; the queue is a derived index rebuilt at start, so a
  flushed Redis loses nothing.

#### Choosing the time

A feed changes only when it is generated. A product that is switched off, archived or taken off the
channel stays in the published file until the next run, and in the channel until it fetches that
file. So match the schedule to the channel's own fetch, which you find in the channel's settings:

- **The channel fetches once a day:** generate shortly before the fetch, for example an hour. Leave
  more time than a run takes; the run list shows the duration. A feed generated just after the
  fetch reaches the channel almost a day late.
- **The channel fetches every hour, or you push the file to a partner:** generate every hour. With a
  large catalogue, first check that a run takes much less than an hour.

When a product must leave the feed at once, use **Generate now**: it publishes a new file without
waiting for the schedule. The channel still shows the product until it fetches that file.

**When the last product leaves a feed**, the run ends as `empty`, nothing new is published, and the
previous file, with that product in it, **stays available at the link**. No notification is sent.
If the feed is to stay without products, disable it: that stops the public URL. A file already
delivered to a partner's server stays there, so remove it on their side.

#### Early runs

A schedule set shortly before the channel's fetch is the first choice: it brings every change, prices
and stock included. When a product that is no longer for sale must not wait that long, also switch on
**Also generate early when a product starts or stops being sellable** on the Settings tab. It is off
by default and set for each feed.

- **What counts:** the product's status, also in one channel or language, its publication dates
  (when they come, too), audience, visibility, archiving, deletion, and joining or leaving the
  feed's sales channel. Changes count from the moment you switch it on.
- **What does not:** a change of category, attribute, price or stock. It waits for the schedule,
  also when the feed's criteria use it.
- **When it runs:** after five minutes without another such change, or thirty minutes after the
  first one. The platform checks every five minutes, so it can start up to five minutes later. A
  bulk edit or an import gives one run.
- **How often:** two early runs are at least an hour apart, or ten times the duration of the last
  run when that is longer. None starts when the scheduled run is due within thirty minutes.

The feed's page says that a change is waiting and when the run starts at the earliest. The run list
shows such a run as *Early*.

Most changes do not say which channel they concern, so a run can start for a product this feed does
not contain. **If the feed is pushed to a partner, every early run sends the whole file**, up to 24
times a day; check that the partner accepts that. A channel that fetches the file itself still shows
the old one until its next fetch.

Keep a schedule on the feed as well: a change is not recorded while the module is switched off, and
one can be lost when the server stops at that very moment. An early run that fails is not repeated
early either. The scheduled run, or a run by hand, brings the change in all three cases.

### The link, and rotating it

The public URL contains a random token. The **Feed link** card shows it in full whenever the feed
has a live token, with a copy button, so you can re-copy it every time a provider is reconfigured.
An administrator whose product visibility is restricted sees only its beginning (*Restricted
product visibility* below).

Two things are stored: the token's hash, which is the only thing the public endpoint compares
against, and the token itself encrypted at rest under `SETTINGS_SECRET_ENCRYPTION_KEY` — the same
key the settings and credential secrets already use. The encrypted copy is read only when an
administrator opens the feed, never on a public request. It records the id of the key it was
written under, and also reads under a key listed in `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`;
after a key change, `settings reencrypt-secrets` re-encrypts every stored token under the current key
(see the page *Encryption keys and re-encryption*). `product_feeds reencrypt-secrets` runs the same
command and will be removed in the next release.

Anyone holding the link can read the file, which contains your prices. Treat it as a credential:
share it with the provider that needs it, and rotate if it leaks.

- On a deployment with **no `SETTINGS_SECRET_ENCRYPTION_KEY`**, and for links issued before this
  platform version, the card shows only the beginning of the token. Rotate to get one you can copy.
- **Rotate** issues a new URL and invalidates the old one **immediately**, with no grace period. Any
  provider still configured with the old URL stops receiving updates until you paste the new one.
- **Revoke** leaves the feed with no public URL at all, and drops the stored copy of the token along
  with its hash. The administrator download keeps working.
- The URL serves `Cache-Control: private` and supports `If-None-Match`, so a provider's revalidation
  is cheap.
- The endpoint is rate limited (default 60 requests/minute); providers fetch a few times a day.

Downloading the generated file in the admin requires the **Manage product feeds** permission, not
merely **View product feeds** — the file contains your prices.

### Reading a run

Every generation produces a run row with counts: considered, emitted, skipped, warnings. Open one to
see the per-item problems, **grouped by reason**, with the SKU of each affected item and a CSV
export of the full list.

| Reason | What it means |
| --- | --- |
| `missing_price` | A price field the template requires resolved empty — no price book prices the product on the feed's channel in the feed's currency, or the feed's pinned price book does not price it. The item was skipped. |
| `missing_image` | The product has no publicly reachable image. |
| `private_image_asset` | Images exist but are not public, so no stable URL could be published. |
| `missing_required_field` | A field the provider requires resolved empty with no fallback — the item was skipped. |
| `missing_translation` | Runs before feature 174 only: the feed's language had no value and a fallback language was used. A product's Global text now satisfies every channel and language, so new runs never record it. |
| `unresolvable_link` | No storefront URL is configured for the channel. |
| `unmapped_provider_category` | No category mapping applied; the field was omitted. |
| `stale_provider_category_mapping` | The mapped node no longer exists in the installed revision. |
| `zero_tax_rate_on_gross_feed` | A gross feed found no tax rule for its tax country. |
| `sub_cent_price_without_pack_field` | The price has more than two decimal places, and the template has no pack-size field to publish it as the price of a pack. The item was skipped (*A price below one cent*). |
| `sub_cent_price_beyond_pack_limit` | The price has so many decimal places that no pack of up to 10 000 pieces makes it exact to the cent. The item was skipped. |

Failures are different from item problems: they end the run and publish nothing, and the
previously published file keeps serving.

| Failure | Meaning |
| --- | --- |
| `channel_unavailable` | The feed's channel is missing or switched off. Nothing is published — a feed never widens to the whole catalogue. |
| `unbound_template_fields` | The template has fields bound to nothing (usually after an import). |
| `unknown_attribute` | The criteria name an attribute that no longer exists. |
| `skip_threshold_exceeded` | More than half the considered items were skipped, so a good file was not replaced by a bad one. |
| `storage_unavailable` | The storage backend refused the file. |
| `worker_lost` | The worker died mid-run; the claim was released and the partial file removed. |

A run can also end **withdrawn**: the feed's pinned price book did not apply (*Prices in a feed*
above), so the run removed the published file instead of producing one. It has no failure code;
its reason is the pinned-book reason (`not_found`, `currency_mismatch`, `not_active`,
`outside_schedule`, `not_on_channel`, `audience_restricted`), and it raises no notification.

An administrator notification is raised when a run fails — **once per transition into failure**, not
once per tick, so a feed that has been broken for a day does not fill the bell.

### Permissions

| Code | Grants |
| --- | --- |
| `product_feeds:read` | View feeds, templates, run history, issues and category mappings. |
| `product_feeds:write` | Create and edit feeds and templates, generate, rotate or revoke a link, map categories, download generated files. |

A read-only administrator sees every screen with the write controls **visible but disabled**, each
explaining why — never hidden.

### Restricted product visibility

With the Product visibility rules module (`product_visibility_rules`) present and switched on, an
administrator whose role is mapped to a visibility category, or whose role is left without one and
so sees no products, is **restricted**. A feed's file holds every product of its selection, prices
included, whatever that administrator's category, so seven actions are refused to them:

| Action | Route | `details.code` | Message |
| --- | --- | --- | --- |
| Create a feed | `POST /api/v1/admin/product-feeds` | `product_visibility_restricted_product_feed_create` | "Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility." |
| Duplicate a feed | `POST /api/v1/admin/product-feeds/:id/duplicate` | `product_visibility_restricted_product_feed_duplicate` | "Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility." |
| Replace the link | `POST /api/v1/admin/product-feeds/:id/token/rotate` | `product_visibility_restricted_product_feed_token_rotate` | "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility." |
| Download a file — the published file or a run's file | `GET /api/v1/admin/product-feeds/:id/artefact`, `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact` | `product_visibility_restricted_product_feed_download` | "Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility." |
| Save the delivery settings | `PUT /api/v1/admin/product-feeds/:id/delivery` | `product_visibility_restricted_product_feed_delivery_update` | "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility." |
| Generate a feed | `POST /api/v1/admin/product-feeds/:id/generate` | `product_visibility_restricted_product_feed_generate` | "Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility." |
| Change what a feed selects or prices | `PATCH /api/v1/admin/product-feeds/:id` with a changed selection field (below) | `product_visibility_restricted_product_feed_selection_update` | "Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility." |

Generating, and changing what a feed selects or prices, are refused because a run's outcome — its
counts, its status, whether it published a file, whether a delivery followed — tells an
administrator who wrote the selection and ran it whether a product they cannot see matched it.

The **selection fields** of an edit are `selectionRule`, `salesChannelId`, `priceListId` (the price
book), `currencyCode`, `pricePresentation`, `taxCountry`, `languageCode` and `feedTemplateId`: each
decides which products the file holds or which prices it carries (the language and the template
too, because a product whose required field, link, image or category mapping cannot be filled is
skipped). The name, the slug, the schedule, the switch for early runs and **Enabled** are not selection fields, and a
restricted administrator may still change them. A field counts as changed only when its value
differs from the stored one — the currency and the tax country in any letter case, an empty tax
country as none and the selection rule in any key order are the same value — so saving the
settings form with only a new name works. One changed selection field refuses the whole edit:
nothing is saved, not even the new name sent with it.

Each answers `403 FORBIDDEN` with `details` of exactly
`{ "reason": "product_visibility_restricted", "code": <the code above> }`, so a client can tell it
from a missing permission. The message is translated (English and Polish) and names no category,
condition or product. Nothing is created, changed or returned: no feed, token, public URL or file,
and the stored link and delivery target stay as they were.

- The refusal comes **after the route's permission check** (`product_feeds:write`) and **before
  the feed or the run is looked up and the body is validated**, so the answer is the same whether
  the feed or the run exists, and a body that fails validation answers the refusal, not
  `400 VALIDATION_FAILED`. The edit is the one exception: to tell a change from a re-sent value it
  reads the feed's stored selection fields, and only when a restricted administrator's body carries
  one. An edit of a feed that does not exist answers `404` as before. The comparison is made again
  inside the save, against the feed as it is stored at that moment (locked until the save ends): if
  another administrator changed a selection field in between, re-sending the old value is a change
  and is refused, and the other administrator's change stays.
- It is judged from the administrator's role at the time of the request; a mapping change applies
  from the next request. Each refusal is logged at `warn` with the administrator's id and the
  action.
- **Not refused**: an edit of the name, slug, schedule, early runs or **Enabled**, delete, revoking the link,
  the runs, the templates, the category mappings, and of delivery the read, the attempts list,
  removing the target and **Test connection**, which checks a connection and delivers no product
  data. Some of them answer a restricted administrator differently, as described below.
- **Scheduled runs go on.** A feed's schedule runs in the system scope, whoever last edited the
  feed; only the administrator's own *Generate now* is refused. Editing a feed **template** is not
  refused either, although it changes which products every feed using it skips; that is an open
  point for the owner.
- **Nothing that exists is withdrawn.** Feeds, links, scheduled runs and delivery targets created
  before the role was restricted keep working, whoever created them; a delivery target set earlier
  keeps receiving each run's file. A public URL the administrator obtained before their role was
  restricted — copied then, or received from a create or a link replacement then — stays readable
  through the public route, which checks no administrator. No admin answer gives them a working
  link any more.
- **No control is disabled.** The screens still offer *Duplicate*, *Replace link*, *Download file*,
  *Save delivery settings*, *Generate now* and the selection and price book editors, and the server
  refuses them; the screen shows the refusal's message. *Download file* is a plain link, so it
  opens the refusal as a JSON page. The settings form sends a selection field only when it was
  changed.
- Unrestricted administrators, and everyone while `product_visibility_rules` is absent, disabled or
  switched off, are not refused.

Beyond the refusals, a restricted administrator **reads** less. None of this is a refusal, no
permission changes, and for unrestricted administrators every answer is as before:

- **The link is masked.** The feed list, the detail, the edit (`PATCH …/:id`) and revoking the link
  answer the feed's `token` with `url` built from the token's beginning followed by `…`, a form
  that serves nothing, and `urlIsLive: false`: the same shape as a link issued before the platform
  could store it readably. `prefix`, `rotatedAt` and `revokedAt` are as stored; a revoked feed
  still answers `url: null`. The **Feed link** card shows the beginning with no copy button, and
  the copy written for early links, which tells the administrator to replace the link. For a
  restricted administrator that copy is not accurate, and *Replace link* is refused; this is
  accepted for now. The link itself keeps working for the providers that fetch it, and nothing is
  revoked.
- **The previews show only products they may see.** The template preview
  (`POST /api/v1/admin/feed-previews/template`) answers a hidden product exactly as a product id
  that does not exist (`404`, "Product not found."), and a hidden variant named by id as a variant
  id that does not exist ("Product variant not found."). With no variant named it never picks a
  hidden one, and a product with no visible variant answers as not found. The selection preview
  (`POST /api/v1/admin/feed-previews/selection`) counts in `matchedCount`, and shows in its sample,
  only visible products. A feed's runs and its file are not affected.
- **A run's issues hold only their visible products.** The issue list
  (`GET …/:id/runs/:runId/issues`) and its CSV export (`GET …/issues/export`) keep the rows of
  products, and of variants, the administrator may see, and the rows that name no product. A row
  of a hidden product or variant, or of one that no longer exists, is left out. The severity and
  reason filters and the page limit apply to the rows that are kept.
- **A run's counts are withheld.** A run's counts are taken over the feed's whole selection, so they
  would answer for products the administrator cannot see. They get the run's considered, emitted, skipped and
  warning counts, its issue overflow, its file's item count and size, the feed's published item
  count, and the detail of a run that failed for skipping too many items, as `null`, and each such
  answer carries `countsWithheld: true`: the feed list, detail, edit and token revoke answers, the
  runs list and the run detail. The screens show a withheld count as "—" and say why. A run's
  status, and whether it published a file, are still shown. Unrestricted administrators see the
  counts as before.

A failure to read the administrator's visibility answers the request with an error (`5xx`); it
never answers with the working link or an unnarrowed list.

The Product visibility rules module's page lists every admin surface it narrows, refuses or accepts.

### Settings

Under **Settings → Product feeds**:

| Setting | Default | Effect |
| --- | --- | --- |
| Generated files kept per feed | 3 | Older files are deleted after a successful run; the published one is always kept. |
| Maximum concurrent feed generations | 2 | Per worker process. |
| Skipped-item share that fails a run | 0.5 | Above this fraction the run fails instead of publishing. |
| Stale run timeout (minutes) | 30 | A run with no heartbeat for this long is treated as lost. |
| Recorded issues per run | 1000 | The cap on stored per-item problems; the overflow is reported. |
| Public feed requests per minute | 60 | Rate limit on the anonymous URL. |
| Category-mapping tree limit | 1000 | Above this, the mapping screen uses a paged flat list. |

---

### Delivering a feed to a partner's server

Google and Meta fetch the link themselves, so most feeds need nothing here. Marketplaces and ERP
integrations usually want the opposite: the file dropped on a server they poll. That is what the
feed's **Delivery** tab configures.

A feed carries **at most one** delivery target, and delivery is switched on and off independently
of the target — so you can configure a partner now and start sending next week, or stop sending
without losing the settings.

| Protocol | What it does | Fields |
| --- | --- | --- |
| **SFTP** | Uploads over SSH. The one to prefer. | Host, port, user, password **or** private key, directory |
| **FTP** | Uploads over FTP, asking for FTPS first. | Host, port, user, password, directory |
| **HTTP Server / API / GraphQL** | `POST`s the file to a URL. | Request URL, headers |

The last three are **one mechanism with three names**. The partner's documentation may call their
endpoint an API or a GraphQL endpoint; the platform sends the same request either way, and the
choice only changes the label on your screen.

#### When delivery happens

After a run **publishes successfully**, and only then. A failed run, an empty run, a withdrawn run,
or a run skipped because the previous one was still going sends nothing — the file the partner already has is still
the current one, and re-sending it would announce a change that did not happen.

If the upload fails, the run stays successful and the published link keeps working. The delivery is
retried a few times with a growing delay; if it still fails, it stops and an administrator is
notified. Every attempt — successful or not — is listed under the tab, with the reason.

#### Secrets

Passwords, private keys and any header whose name says it carries a token (`Authorization`,
`X-Api-Key` and the like) are stored encrypted and are **never shown again**. A stored secret
appears as `[redacted]`, and leaving it that way keeps it — so editing a directory path cannot
silently erase your password.

#### Two refusals worth knowing about

- **`http://` is refused for the HTTP protocols.** The authenticating header travels with the
  request, so the address must be `https://`.
- **Private and internal addresses are refused**, including `169.254.169.254` and anything on your
  own network. The feed carries your whole priced catalogue; the platform will only send it
  somewhere reachable from the public internet.

FTP itself is plaintext by design. The platform asks every FTP server for TLS and only falls back
to plain FTP if it refuses, but if the partner offers SFTP, choose SFTP.

#### Test connection

**Test connection** proves the target is reachable and the credentials work, without sending a
feed. On SFTP and FTP it writes and immediately removes one tiny file, because a directory you
cannot write to is the failure a connect-only test would miss. It is rate-limited per feed.

## For engineers

### Shape

```
packages/modules/product_feeds/src/backend/
├── entities/          9 tables, all @GlobalEntity (no tenant column anywhere)
├── services/          selection, resolution, serializers, runs, tokens, taxonomies
├── commands/          feed / template / taxonomy-mapping Commands
├── workers/           generation consumer + stale-run reaper
├── seeds/             the five predefined templates
├── data/taxonomies/   bundled Google + Meta revisions (see PROVENANCE.md)
├── routes.admin.ts    /api/v1/admin/product-feeds
├── routes.templates.ts /api/v1/admin/feed-templates, /feed-previews/*
├── routes.taxonomies.ts /api/v1/admin/feed-taxonomies
└── routes.public.ts   GET /api/v1/public/product-feeds/:token
```

Contracts live in `packages/contracts/src/product-feeds.ts`; the admin layer is
`packages/modules/product_feeds/src/admin/`.

### Refusals of the feed form

A field that names nothing — a template, a sales channel, a price list or a language code with no
row behind it — is answered `400 VALIDATION_FAILED` with `details.field`. A schedule that can never
run has its own code, described below. Three refusals are about the installation's state rather
than the request, and have their own codes. Each also carries `details.field`, so the form can place the sentence under
the field, and the operator reads it in their own language:

| Route | Code | When | `details` |
| --- | --- | --- | --- |
| `POST /api/v1/admin/product-feeds`, `PATCH …/:id` | `400 PRODUCT_FEED_LANGUAGE_INACTIVE` | The language exists but is switched off | `field: "languageCode"`, `languageCode` |
| `POST /api/v1/admin/product-feeds`, `PATCH …/:id` | `400 PRODUCT_FEED_CURRENCY_NOT_OFFERED` | The feed's sales channel does not offer the currency | `field: "currencyCode"`, `currencyCode`, `salesChannelId`, `allowed` (comma-joined) |
| `POST /api/v1/admin/product-feeds`, `PATCH …/:id`, `POST …/:id/duplicate` | `400 PRODUCT_FEED_SLUG_TAKEN` | Another feed already uses the slug | `field: "slug"`, `slug` |

All three were `400 VALIDATION_FAILED` with an English `field: message` text until issue #631. The
module declares these three codes itself. Its older `PRODUCT_FEED_*` codes are declared by
`catalog`.

Selection criteria whose values do not fit their operator are answered
`400 PRODUCT_FEED_RULE_VALUES_INVALID` on the same two routes. `details` carries
`field: "selectionRule"`, `code` (`too_many_values`, `two_values_needed` or `not_a_number`),
`ruleField` and `op`. A `PATCH` that sends back the criteria a feed already holds, unchanged, is
accepted.

A schedule that can never run (see [Scheduling](#scheduling)) is answered
`400 PRODUCT_FEED_SCHEDULE_INVALID` on `POST /api/v1/admin/product-feeds` and `PATCH …/:id`. The
message names the field that is wrong, in the operator's language. `details` carries
`field: "schedule.cron"`, `code` and, unless the expression is not five numeric fields,
`cronField` (`minute`, `hour`, `dayOfMonth`, `month` or `dayOfWeek`). `code` is one of
`invalid_cron_expression`, `<field>_out_of_range`, `<field>_step_below_one`,
`<field>_range_reversed`, `<field>_value_repeated` (where `<field>` is `minute`, `hour`,
`day_of_month`, `month` or `weekday`) and `date_never_occurs`. A `PATCH` that sends back the schedule a feed already holds,
unchanged, is accepted even when that schedule can never run. Until issue #3271 these refusals were
`400 VALIDATION_FAILED` with an English `schedule: …` text that named no field.

### The generation pipeline

```
selection (ids only, keyset on products.id)
  → hydrate a batch of 500
    → resolve each item (pure)
      → serialize (one chunk per item)
        → artefactStore.put(stream)
→ publish by flipping ONE pointer, after put() resolves
```

Four properties this pipeline is responsible for:

- **Nothing buffers.** The item source is an async generator, the serializers emit one chunk per
  item, the storage adapter consumes a `Readable`, and `em.clear()` runs after every batch — in the
  selection loop as well as the hydration loop, because `emFactory()` forks and a manager that lives
  for the whole run retains every row it touched. Measured at 100 000 products: 38 MB of XML in
  205 s with peak live heap **+18.5 MB** over baseline, growing about 107 bytes per additional item
  (`backend/test/perf/product_feeds/generation-100k.test.ts`, `PERF_RUN=true`).
- **An item-level problem never aborts the run.** Skips and warnings are recorded per item; only a
  configuration failure ends the run.
- **Publication is one pointer flip after the object is complete.** A failed, empty or
  over-threshold run never touches `published_artefact_id`. The one run that clears it is a
  `withdrawn` run — a pinned feed's whose price book does not apply (*Pricing* below) — which sets
  the pointer to `null` in the same statement as its terminal status.
- **Overlap is refused, not queued.** The claim is a conditional `UPDATE` on
  `product_feeds.current_run_id`; the loser records `skipped(already_running)`.

The residual memory growth above is not the items: it is the channel's membership id list, which is
materialised before paging (about 90 bytes per product in the channel). That is O(the channel), not
O(the feed).

### Delivery

Delivery is a **post-publication side effect**, wired on the same seam as retention and the
failed-run notification: `deliverArtefact` is an optional port on `FeedGenerationDeps`, invoked on
the publishing branch and nowhere else. That placement is the requirement — a run that did not
publish must not deliver — and it is also what keeps a delivery failure away from the run, which
has already finished by the time the upload is attempted.

```
run publishes  →  deliverArtefact?(feedId, runId, artefactId)   [port, optional]
                    → enqueue on product_feeds.deliver
                      → resolve config + secrets
                        → adapter.send(stream, target)          [transport SPI]
                          → record attempt
```

With no Redis the port delivers **inline** instead of enqueueing. A single-process deployment
otherwise lets an operator configure a target, see no error, and never be delivered to.

Two tables, both owned by the module: `product_feed_deliveries` (one row per feed, enforced by a
unique index) and `product_feed_delivery_attempts` (append-only, bounded per feed).

**No secret column exists.** `credential_code` points at a `credentials`-module configuration, which
owns encryption at rest and masking on read; the split between secret and non-secret headers is
made by `isSecretDeliveryHeader` in the contracts package, deliberately by rule rather than by an
operator checkbox. `credentials` is therefore a *service* dependency in the manifest, not an
FK-driven one.

The transport SPI (`services/delivery/delivery-adapter.interface.ts`) takes a `Readable`, never a
`Buffer`, for the same reason the serializers do — and it is the overlay seam for a partner's
bespoke protocol. `HttpDeliveryAdapter` reuses the address rules in `taxonomy-source-url.ts` rather
than copying them: two SSRF guards in one module is one guard that gets fixed and one that does not.

Nothing recorded on an attempt is a credential. `target` is a redacted display form, and every
failure message goes through `delivery-redaction.ts`, which is **value-driven** — it is handed the
exact secrets in play and removes those strings, rather than guessing what a password looks like.

The test harness injects adapters that refuse every send, for the same reason it injects a taxonomy
fetcher that cannot fetch: no test in this repository may upload a priced catalogue anywhere.

### Availability

`inventoryAvailabilityPort` answers it, once per batch: `resolveAvailabilityBands` for the products
and, where the template lists variants, `resolveVariantAvailability` for the variants. `inventory`
decides whose stock a variant uses, and says with `backorder` that an item with nothing left can be
ordered (issue #3884). `item-field-resolver.ts` writes it only with a shipping date.

### Pricing

A run never reads another module's tables. An unpinned feed prices each batch through one
`resolveLinePrices` call on `price_lists`' `pricingService` port, as a guest (`organization: null`,
`customerGroupId: null`) on the feed's channel and currency, at quantity 1: one line per variant where
the template lists variants, else one per product. A pinned feed reads
`namedListPrices({ priceListId, currencyCode, productIds, variantIds, salesChannelId })` — the book's
rows at quantity 1, over the guest catalogue price of the channel resolved **without the pinned
book**, by product id and by the id of each variant in `variantIds`; a product or a variant the book
does not price is absent from the answer (`services/named-list-price-resolver.ts`). The answer is empty while the book does not
publish: `namedListPublishability({ priceListId, currencyCode, salesChannelId })` on the same
`FeedPricingPort` (`plugin.ts`) says whether it does, and why not — a reason of
`pinnedPriceBookUnpublishableReasonSchema` in `@endora-commerce/contracts` (`not_found`,
`currency_mismatch`, `not_active`, `outside_schedule`, `not_on_channel`, `audience_restricted`),
evaluated at the call, not by `price_lists`' status sweep. `ProductFeedService` asks it for every
pinned feed it lists and puts the reason on the admin feed row as `pinnedPriceBookWarning` (`null`
when unpinned or publishing), which the feed page shows as a warning (`feeds.pinnedBook.<reason>`
in the module's `i18n/`). A run of a pinned feed asks `namedListPublishability` once, after the
configuration checks (so a misconfigured feed still fails and keeps its last good file) and before
the catalogue is walked. When the book does not apply, the run ends with status `withdrawn`
(`feedRunStatusSchema`) and the reason in `withdrawalReason` (column
`product_feed_runs.withdrawal_reason`), writes no artefact, and clears `published_artefact_id`, so
the public URL answers `404` with the one not-available body, as for a feed never generated. It
raises no failed-run notification and triggers no delivery. The earlier artefact is detached, not
deleted — its row and bytes stay, downloadable from its own run, until the retention after the next
publish purges them. The run drops the cached public answers for the feed that its own process
wrote; the cache lives in Redis and is indexed by feed per process, so an entry another process
wrote can serve the old file until its 60 s TTL expires (`services/feed-cache-invalidator.ts`). Neither path catches
`MODULE_DISABLED`: with `price_lists` absent the run fails rather than publishing prices the platform
is not serving.

A sub-cent unit price (issue #430) is decided in the item field resolver, which stays pure:
`services/feed-pack.ts`'s `feedPackQuantity(net)` answers the smallest power of ten N for which
`net × N` has at most two decimal places — 1 for a price with two significant places, `null` past
`MAX_FEED_PACK_QUANTITY` (10 000) — read from the decimal string, never a double.
`resolveFeedItem` takes the largest N any price the template publishes needs (`price`,
`sale_price`); with N > 1 it skips the item as `sub_cent_price_without_pack_field` unless the
template binds a `pack_quantity` field, and as `sub_cent_price_beyond_pack_limit` when N is `null`.
A price field then publishes `lineAmountHalfUp(net, N)` — exact by the choice of N — and on a gross
feed `grossAmountHalfUp` of that at `FeedItemPrice.taxRatePercent`, the rate the hydrator computed
the unit gross at (`null` on a net feed or when no tax rule matched, when the net is published).
The three source kinds `pack_quantity`, `pack_unit_pricing_measure` and
`pack_unit_pricing_base_measure` (`feedFieldSourceKindSchema`) answer `N`, `${N}ct` and `${N}ct`
(the last two only for N ≤ 100), and an empty string — an omitted field — when N is 1, which is what
keeps a two-place price's file byte-identical (`feed-two-place-output.test.ts` pins the files of all
five shipped templates). Whether the template can state a pack is the **whole** template's answer:
`ResolveFeedItemInput.templateFields` carries it when `fields` is one field, as in the editor
preview. The predefined Google template binds the three to `g:multipack`,
`g:unit_pricing_measure` and `g:unit_pricing_base_measure`; the boot reconciler never edits an
installed system template, so migration `20261025T145041_product_feeds_google_template_pack_fields`
adds them, after `g:sale_price`, to one installed before 0.109.0.

### Channel scoping

Membership is read **only** through the injected
`SalesChannelMembershipService.listEntityIdsForChannel` port; the module never queries a
`sales_channel_*` bridge table. The eligibility floor, the operator's rule and the keyset cursor are
composed as an explicit `$and` — never an object spread, which silently drops a duplicated `id` key
and once dropped channel scoping entirely for category criteria.

There is no fail-open branch: an unresolvable or inactive channel raises `ChannelUnavailableError`
and the run fails closed. `backend/test/integration/product_feeds/channel-isolation.test.ts` is the
regression net, and it exercises the public URL as well, because that endpoint is unauthenticated.

### Auditing

Every operator write is a Command: `product_feeds.feed.create|update|delete|duplicate`,
`product_feeds.token.rotate|revoke`, `product_feeds.run.start`,
`product_feeds.template.create|update|duplicate|delete|import`,
`product_feeds.taxonomy_mapping.set`, `product_feeds.taxonomy_revision.promote` and
`product_feeds.taxonomy_check.start`. Each records exactly one audit entry attributed to the acting
administrator; a whole template import is one entry, not one per field.

The last two are worth reading together. Promoting a taxonomy revision is the **only** write in the
refresh mechanism that changes what a feed emits, so it is a Command; starting a check by hand is
audited because it records who asked the platform to make an outbound request, exactly as
`product_feeds.run.start` records who asked for a generation.

Machine work — a scheduled run, the retention sweep, the reaper, the schedule projection into Redis,
the taxonomy install, and **the scheduled taxonomy check together with the inactive revision it may
install** — records **nothing**, and each such write carries a `command-coverage-ignore: <reason>`
marker so the static checker stays honest. A scheduled check is machine work precisely because it
cannot change output: an audit row per weekly check on every installation would bury the operator's
actual decisions in noise, and the check history table is a richer record than an audit entry would
be. Pinned by `backend/test/integration/product_feeds/command-coverage.test.ts`.

### Provider taxonomies

A revision reaches the database by exactly two routes, and both produce the same kind of row.

**Bundled with the platform.** Revisions ship on disk under
`data/taxonomies/<providerCode>/<revision>/<language>.txt` and are installed by a boot reconciler in
one transaction per revision. This path opens no socket and never has. Installing the current drop
(8 562 nodes across four files) takes about **2 seconds**; after that the files are never opened
again, because the database is asked first. A bundled revision is marked current only when the
provider has no current revision yet — on a fresh database that is every first install, and on a
long-lived one it means a platform upgrade cannot silently replace a revision an operator chose.

**Fetched from the provider.** An optional check, **off by default**, downloads the provider's
published files and installs a changed revision **inactive** (see
[Taxonomy updates](#taxonomy-updates)). It cannot become the revision in force by itself.

**Generation never depends on reaching a provider.** A run reads the revision in force from
Postgres and contacts nobody, so a provider that is down, slow or serving nonsense produces a failed
*check*, never a failed or altered *run* — and an installation that leaves the switch off makes no
outbound request at all.

An installation with no bundled data boots normally: the mapping screen reports that no taxonomy is
installed, and `g:google_product_category` resolves as unmapped, which omits the field and still
emits the item.

The provenance, measured sizes and the **open licensing question** for the bundled vendor files are
recorded in `packages/modules/product_feeds/src/backend/data/taxonomies/PROVENANCE.md`. Removing a provider's
revision directory is the whole back-out; no code changes.

### Queues

Two BullMQ surfaces, registered only when `BACKEND_ROLE !== 'api'`:

- `product_feeds.generate` — one job per run; the worker claims, heartbeats per batch, generates,
  publishes and then enforces retention. Idempotent under redelivery.
- a module-wide sweep every 5 minutes releasing claims whose heartbeat has gone stale, marking the
  run `failed(worker_lost)` and deleting the partial object. The same tick starts the
  [early runs](#early-runs) that are due.

An early run starts from a mark on the feed's row (`change_waiting_since`, `change_last_at`), because
each process hears only the changes it made itself. `product.updated.v1` marks every feed with the
switch on when its `changedFields` name a status, the publication window, the audience, the visibility
or the archive; `product.deleted.v1` marks them too, and so does `sales_channels.lifecycle_changed`
with `invalidateAll`, since deleting a channel moves products to the default one without a membership
event. `sales_channels.membership_changed` marks the feeds of its channel. A process writes at most one
such statement in 30 seconds. Whichever run claims the feed next clears the mark.

Per-feed schedules are BullMQ Job Schedulers keyed `feed:<id>`; the reconciler at start upserts
every enabled scheduled feed and removes every `feed:*` scheduler with no live counterpart.

### Storage

Artefacts go through the Assets Library storage adapter, but under this module's own locator prefix
(`product-feeds/…`), always **private**, and never as `Asset` rows: they are not library media, must
not appear in the asset browser, and must not be reachable by a public asset URL. The public feed
route streams the object itself, which is what makes token rotation actually revoke access.

### Testing

```bash
pnpm --filter backend exec vitest run test/unit/product_feeds
pnpm --filter backend exec vitest run test/contract/product_feeds
pnpm --filter backend exec vitest run test/integration/product_feeds
PERF_RUN=true pnpm --filter backend exec vitest run test/perf/product_feeds
```

The shared test harness deliberately wires this module with **no Redis and no BullMQ** — it runs once
per test file in a single fork, and queue connections there have previously taken hundreds of files
down with "too many clients". Tests drive `productFeeds.generation.generateNow(...)` directly. The
harness also points the taxonomy reconciler at a non-existent directory, so only
`taxonomy-bundled-data.test.ts` ever reads the shipped data files.

### Deliberately out of scope in this version

- E-mail delivery, and marketplace-specific APIs (Amazon SP-API, eBay, Allegro). Push delivery
  covers SFTP, FTP and HTTP only — see **Delivery** above.
- Incremental, supplemental or delta feeds — every run regenerates the whole file.
- Multiple countries or currencies in one file; duplicate the feed instead.
- Adopting a newer taxonomy automatically. The optional check (see
  [Taxonomy updates](#taxonomy-updates)) downloads and installs a changed revision **inactive**;
  only an operator's promotion puts it into use.

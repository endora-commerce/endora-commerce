---
title: Product reviews
description: Ratings and texts signed-in customers write about products — how they are written, verified, moderated, published, counted and anonymised.
---

# Product reviews

The **Product reviews** module (`product_reviews`) is where ratings and texts customers write about
products live. A review belongs to a product, never to one of its variants, and carries the sales
channel and the language it was written in. Reviews of a previous shop can be brought in from a file: see
[Importing and exporting reviews](./import.md).

## Switching the module on and off {#switching-the-module}

The module is **off** on a fresh installation. The switch is on the **Modules** screen of the admin
panel (`/platform/modules`), and the setting behind it is `product_reviews.enabled`.

Switching the module off deletes nothing: reviews, reports and settings stay in the database and are
there when it is switched back on. Removing the module for good drops its tables with everything in
them.

## Writing a review {#writing-reviews}

Only a signed-in customer can write a review; there is no anonymous one. The customer, the
organization, the sales channel and the language are taken from the session and the request, never
from what the customer sends.

- A customer writes **one review of a product**, whichever channel they write it on. A second one is
  refused with a link to the first, which they can edit.
- A review has a rating from 1 to 5, and optionally a title (up to 120 characters) and a text (up to
  5,000 characters). Both are stored and shown as plain text.
- It is shown under a public name, by default the customer's first name and the initial of their
  last name ("Anna K."). The customer can choose another, up to 60 characters and without `@`. An
  account without a name is proposed none. A customer who empties the name has none, and their review
  is shown as *Anonymous customer*.
- A customer can make **30 writes in 24 hours**: writing, editing and deleting count together. Past
  that the request is refused and says when to try again.
- Apart from that, an account can send at most **60 write requests an hour**, refused ones included.
  Past that the request is answered `429 RATE_LIMITED`. Each API process counts for itself, so the
  effective limit is 60 times the number of API processes.
- An edit checks the purchase again and goes through publishing again, so an approved review can go
  back to waiting. It also removes the shop's *edited by the shop* marker. The customer can delete
  their review at any time.

The customer can edit or delete a review even on a channel that no longer collects reviews.

Only the customer can do this. An administrator who is signed in on a customer's behalf can read the
customer's reviews, but cannot write, edit, delete or [report](#abuse-reports) one: a review, and a
report, is the customer's own word.

### My reviews {#my-reviews}

While the module is on, the account menu of the storefront has **My reviews** (`/account/reviews`). It
lists the customer's reviews from every sales channel, newest first, each with:

- its status: *Waiting for the shop*, *Published*, or *Not published* with the reason the
  administrator chose. The administrator's internal note is not shown;
- the shop's reply, and whether the shop edited the review;
- **Edit** and **Delete**. Deleting asks for confirmation and cannot be undone.

If the review changed while the customer was editing it, the save is refused and what they typed stays
in the form. In a session an administrator opened on the customer's behalf the list has no **Edit** and
no **Delete**.

### On the product page {#writing-on-the-product-page}

The reviews section of a product page has the form for a new review. In its place a visitor sees a link
to sign in, which leads back to the product; a customer who has already written a review of it sees a
link to **My reviews**; and on a channel for verified buyers only, a customer without a qualifying order
sees why there is no form. In a session an administrator opened on the customer's behalf there is no
form.

## Verified purchase {#verified-purchase}

A review is marked **Verified purchase** when the customer has an order of the product (or of one of
its variants) that:

- they may read — their own, or any order of their organization with the *view the organization's
  orders* permission;
- was placed before they wrote or last edited the review;
- is paid, or on deferred payment terms;
- was not cancelled, not refunded as a whole and not returned in full.

An order awaiting payment or whose payment failed does not count. A partial return keeps the marker,
and so does a complaint settled with money, in part or in full: that customer bought and used the
product. It makes no difference whether the money went back by bank transfer or through a payment
gateway. An order refunded in full without a complaint does not count.

:::note

**Cash on delivery:** such an order stays unpaid until you mark it as paid (*Payment status* on the order's
page). Until then its review is not marked as verified, and the buyer gets no
[review request](#when-requests-are-sent). A review written earlier gets the marker once the order is paid. If the
order is still unpaid when the request is due, the request is closed for good, even if you mark the order as paid later.

The request is due 7 days after the order reaches the chosen status. If the courier settles with you later than that, set
**Days before the request** in **Settings** to a longer time, up to 90 days. It applies to all sales channels.

:::

The shop looks at the customer's 20 newest orders of the product, so an older one that would qualify is
not found behind 20 newer ones that do not.

The purchase is checked again, and a review can gain the marker or lose it:

- **When the customer edits the review.**
- **When something happens to the order**, usually within a minute. A cancelled order, a failed
  payment, a refund or a settled return can take the marker away, unless another order of the
  customer's qualifies. A payment gives the marker to reviews written after that order was placed. A
  settled complaint gives it back when the refund had taken it away.
- **Once a day**, in case an event was missed: up to 5,000 marked reviews not checked for 30 days, and
  up to 5,000 unmarked ones written in the last 90 days.

A customer whose account is deleted or blocked loses the marker at the next check. The review itself
stays, with the same status, and is not moderated again.

**A customer who moves to another organization** keeps the marker while the order it rests on
qualifies, although they may no longer open that order. When that order stops qualifying, the shop does
not look for another one in the former organization. An order of a subsidiary, which a customer sees
through the shared view of subsidiaries, is treated the same way: it can give the marker when the customer writes or
edits the review, but not later, when a payment arrives.

**Without the Returns module** nothing counts as returned when a customer writes or edits a review. A
later check then gives no new marker, and takes one away only when the order is cancelled or not paid,
or the account is deleted or blocked. The reviews are checked in full once the module is back.

## Publishing {#publishing}

A new or edited review is either published at once or waits for the shop (status *pending*). The
**Publishing of new reviews** setting decides it per sales channel:

| Value | A review is published at once when |
| --- | --- |
| Every review waits for the shop (default) | never |
| Publish verified purchases at once | it has the *Verified purchase* marker |
| Publish every review at once | always |

Whatever the setting, a review waits when its title, text or public name contains a link (`http://`,
`https://` or `www.`) or one of the **Words that hold a review**. The words match whole words,
ignoring letter case and Polish diacritics; a phrase matches its words in order. Nothing is ever
rejected automatically, and **the rating plays no part** in any of these decisions.

A review that waits is published when an administrator approves it ([Moderation](#moderation)).

To change the setting, open **Settings**, choose the sales channel under **Editing for**, and set
**Publishing of new reviews** in the **Product reviews** group.

## Moderation {#moderation}

:::warning

Rejecting, hiding or redacting reviews **because they are negative** is a misleading commercial
practice under the EU consumer protection rules as implemented in Polish law, and the Office of
Competition and Consumer Protection (UOKiK) can act on it. Moderate a review for what it contains —
spam, offensive words, personal data, a text about something other than the product — never for its
rating or for criticism of the product or the shop.

:::

An administrator with the **Moderate product reviews** permission can:

- **approve** a review, which publishes it. Approving an approved review changes nothing;
- **reject** a review, with one of the reasons below and an optional internal note of up to 1,000
  characters, required with *Other*. Rejecting closes the review's open abuse reports. A rejected
  review can be approved again, and an approved one rejected;
- **approve or reject up to 200 chosen reviews** at once. Each review is decided on its own and
  audited on its own, and the answer lists the reviews that could not be decided and why. There is no
  action that decides every review matching a filter;
- **answer** a review publicly as the shop (up to 2,000 characters, one answer per review), change the
  answer or remove it;
- **dismiss the abuse reports** of a review, leaving the review as it is;
- **redact** a review ([Redaction](#redaction));
- **delete** a review. A deleted review cannot be restored.

| Reason for a rejection | Use it for |
| --- | --- |
| Spam | Advertising, repeated or automated texts |
| Offensive | Insults, hate speech, vulgar words |
| Off topic | A text about something other than the product |
| Personal data | A text that names or identifies someone |
| Not a product review | A question, a complaint about delivery or service, a message to the shop |
| Other | Anything else; the internal note is required |

No reason refers to the rating, and the queue of reviews waiting for moderation can be neither
filtered nor sorted by rating; it lists the oldest first. The [admin summaries](#admin-api) count the
ratings of rejected reviews beside those of approved ones, so a pattern of rejecting low ratings shows.

Each change checks the version of the review the administrator read: when the customer or another
administrator changed the review in the meantime, the change is refused with `409 VERSION_CONFLICT`
and has to be made again on the review as it is now.

The internal note is never shown to the customer or to shoppers.

## Moderating in the admin panel {#moderating-in-the-admin}

The module adds two entries to the **Catalog** section of the sidebar, both also found by typing
*reviews* in the command palette (⌘K / Ctrl+K):

- **Reviews** (`/product-reviews`) — every review, in the tabs *Pending*, *Approved*, *Rejected* and
  *All*. It opens on *Pending*, the oldest review first, and says how long ago the oldest waiting review
  was written. The bell's notification about reviews to moderate opens this screen.
- **Reported reviews** (`/product-reviews/reported`) — the reviews of every status with an open abuse
  report, the most reported first.

The lists can be searched by title, text and public name, and filtered by sales channel, language,
verification, source and open reports. *More filters* also has a filter by product, for an
administrator with **View catalog**. On every tab except *Pending* they can also be filtered by
rating and sorted by rating; *Pending* offers neither, so the queue cannot be worked through by rating.

Clicking a review opens it in a side panel: the rating, the text, the product, the sales channel and
language, the public name, the customer account (for an administrator with **View customers**), the purchase
verification, the shop's edit, the
abuse reports counted by reason (never who sent them), the internal note and the shop's answer. An
administrator with **Moderate product reviews** approves, rejects, answers, redacts, dismisses reports
and deletes from there. Each of these is saved at once.

The purchase is shown as:

- **Verified purchase**, with a link to the order when the administrator can open it;
- **Verified by the previous shop**, for an imported review the former shop had verified;
- **Not confirmed**, with the date of the last check, for a review written in the shop without a
  qualifying order;
- **No longer confirmed**, with the date of the last check, when the review had the marker and lost
  it. The reason and the order are not shown. If the author edits the review afterwards, it is checked
  as a new text, so it then shows **Verified purchase** or **Not confirmed**;
- **Not verified**, for an imported review.

**Deciding many reviews at once.** Select reviews on the page and choose **Approve selected** or
**Reject selected**; a rejection asks for one reason for all of them. Only the selected rows are
decided — there is no choice that decides every review matching the filters. Neither is
available while the list is filtered or sorted by rating, because deciding a group chosen by its rating
is the practice the [warning](#moderation) describes. After the decision the list says how many were
decided and marks each review that was not, with the reason.

**When a review changed in the meantime.** Each decision names the version of the review the list or
the panel loaded. When the customer or another administrator changed the review after that, it is not
decided: the screen says the review changed since it was loaded and loads it again, so that the
administrator reads it before deciding.

**The Reviews tab.** A product's editor and a customer's record have a **Reviews** tab for
administrators with **View product reviews**. On a product it shows, per sales channel, the number of
approved reviews, their average, how many gave each rating, how many gave each rating among the
rejected reviews, the verified and the waiting ones — and below, the product's reviews in every
status. On a customer it shows the reviews that customer's account wrote. Both tabs offer the same
actions as the list, and each is saved at once, apart from the record's own **Save**. A product with
no review yet says so plainly. While the module is off, neither the screens, the tabs nor the palette
entries are there.

## Redaction {#redaction}

An administrator with the **Moderate product reviews** permission can replace a review's title, text
or public name to remove personal data (a name, a phone number) or offensive words. A redaction needs
a reason — *Personal data*, *Offensive*, or *Other* with an internal note — and works on every review,
including one without an author. The rating can never be changed by the shop. Emptying the public
name leaves the review without one.

A redaction **removes data and must not change what the review says**. Do not shorten criticism, soften
a complaint or remove a negative opinion: that is the misleading practice the warning in
[Moderation](#moderation) describes.

The replaced text is **not kept anywhere**: not on the review, not in a history and not in the audit
log, which records who redacted, when, the reason and which fields changed. A redacted review is marked
as *edited by the shop*. When its author edits the review afterwards, the marker goes.

## Abuse reports {#abuse-reports}

A signed-in customer can report a published review as *Spam*, *Offensive*, *Off topic*, *Personal
data* or *Other*. A report:

- is accepted only for a review the customer can see on the sales channel of the request: approved,
  and of a product available to them. Any other review is answered as one that does not exist;
- is stored once per customer and review. Reporting the same review again is answered the same way and
  changes nothing, also after the shop dismissed the first report, for as long as that report is
  [kept](#retention);
- is refused to the author of the review;
- **does not hide the review**. It stays published until an administrator rejects it. Rejecting closes
  its open reports; dismissing them leaves the review as it is ([Moderation](#moderation)).

An account can send at most **60 reports an hour**, refused ones included. Past that the request is
answered `429 RATE_LIMITED`. Each API process counts for itself.

The review screens show how many open reports a review has and their reasons, never who reported it.
The audit log records the customer who acted, as it does for everything customers write.

## Notification about reviews to moderate {#pending-notification}

When a review starts waiting for moderation, every administrator gets a notification in the bell of
the admin panel. It names the product and the sales channel and says when the oldest waiting review
was written; it never contains the review's text. A review gives at most one notification a day,
however often its author edits it. The notification opens the **Reviews** screen.

The notification needs the **Admin notifications** module. Without it a review is stored and waits
as usual, and nobody is notified. The **Notify about reviews to moderate** setting switches the
notification off for the whole platform.

## Permissions {#permissions}

| Permission | Allows |
| --- | --- |
| View product reviews (`product_reviews:read`) | Opening the **Reviews** and **Reported reviews** screens and the **Reviews** tabs, and reading reviews, their reports and the summaries through the admin API |
| Moderate product reviews (`product_reviews:moderate`) | Everything above, and approving, rejecting, answering, redacting, dismissing reports and deleting, on those screens or through the API. It includes *View product reviews*. Without it the screens show the reviews and offer no action |
| Import product reviews (`product_reviews:import`) | Importing reviews from a file, and everything *View product reviews* allows. An administrator limited to chosen organizations cannot import |

An administrator limited to chosen organizations sees and moderates only the reviews written by
customers of those organizations. A review of a product the administrator may not see is not shown to
them either. The order that verified a purchase is shown only to an administrator who can open that
order, and the name on the customer's account only to one who also has **View customers**.

## What shoppers see {#what-shoppers-see}

While the module is on, a product page has a **Customer reviews** section, and the stars and the count
beside the product's code lead to it. The section shows the average, how many reviews gave each rating,
how the shop checks reviews ([Verification statement](#verification-statement)) and a page of reviews
with links to the others. A product without reviews has the section too, with the statement. Lists of
products — the catalogue, search results, category pages and filter landing pages — show the average and
the count of each product that has reviews, unless **Average on product lists** is off; they lead to the
product's reviews as well. So do the product tiles of the built-in home page and the related products of
a blog article.

A review in another language than the page says which. A signed-in customer can **Report** a review that
is not their own ([Abuse reports](#abuse-reports)).

Reviews never delay a product page. The page is sent at once and its reviews follow in the same
answer; if they cannot be read within three seconds, the page is shown without them. A product list
waits for its averages for at most half a second. The home page and a blog article do not wait: they are
sent at once and the averages follow, or are left out after half a second. While **Average on product lists** is off, or the
channel offers no reviews, the storefront does not ask for the averages at all, and a change of either
setting reaches it at once. In a browser without JavaScript the reviews are in
the page's source but are not displayed.

The storefront shows a product's **approved** reviews, newest first, with the count of reviews, the
average rating and how many gave each rating. The counts cover exactly the reviews that can be
listed. A product a shopper may not see has no reviews for them either.

No answer contains an account, an organization or anything else that identifies the author beyond
the public name.

Each review carries exactly one verification marker, for a storefront to show beside it:

| Marker | When |
| --- | --- |
| Verified purchase | The customer's order verified the purchase ([Verified purchase](#verified-purchase)) |
| Verified purchase (previous shop) | An imported review the previous shop marked as verified |
| Imported, not verified | Any other imported review |
| Not verified | A review written in this shop without a qualifying order |

A review an administrator redacted is also marked *edited by the shop*.

### Verification statement {#verification-statement}

EU consumer law, as implemented in Polish law, requires a shop that shows reviews to say whether and
how it checks that they come from customers who bought or used the product. The answer for a
product's reviews carries that statement for the page's language:

- the text an administrator set in **Review verification statement** for that language, when there is
  one. The setting is a JSON object of language code → text of up to 1,000 characters, per sales
  channel, for example `{"pl-PL": "…", "en-US": "…"}`. A language is matched exactly first, then by its
  main language (`pl` matches `pl-PL`);
- otherwise nothing, and the storefront shows its built-in statement. Which one is decided by the
  answer as well: the statement for *verified buyers only* when every sales channel whose reviews the
  product shows accepts verified buyers only **and** none of the shown reviews written in this shop is
  unverified, else the statement for *any signed-in customer*. A channel switched to verified buyers
  therefore keeps the *any signed-in customer* statement while its older unverified reviews are shown.

The shop is responsible for what its own statement says. Write only what the shop really does.
A channel that shares reviews shows your text beside reviews written on the other sharing channels too, so it has to
be true of those as well, for example where another channel accepts reviews from any signed-in customer.

The built-in statement is put together from the rules the module works by: which orders verify a
purchase, how reviews are published on the channel, and the reasons a review can be rejected for.
Changing **Publishing of new reviews** therefore changes the statement too.

### Structured data {#structured-data}

Search engines read a product page's rating from its structured data (JSON-LD). When the page shows
reviews, its `Product` object carries `aggregateRating` with the average and the counts shown, and
`review` with the reviews listed on that page. A review without a public name is counted but not listed,
because a listed one needs an author.

Google's rules allow ratings only for reviews a visitor can see on the page, and not for reviews of a
shop about itself. So a product without reviews carries no rating, and neither does the shop's own
`Organization` object. The module does not promise stars in
search results: whether they appear is Google's decision.

### Sorting by rating {#sorting-by-rating}

The same lists can be sorted by **Highest rated** while the channel offers reviews and **Average on
product lists** is on. The order counts the reviews behind the stars: those of the channel, or of the
channels it shares reviews with, in every language or in the page's language, as set.

Products are not ordered by the average alone. Otherwise one review of five stars would put a product
above another with fifty reviews averaging 4.8. Every product is reckoned as if it had five more reviews
of 3.5 stars each, so a few reviews weigh little and many decide:

| Reviews | Average shown | Counted as |
| --- | --- | --- |
| 50 | 4.8 | 4.68 |
| 4 | 5.0 | 4.17 |
| 1 | 5.0 | 3.75 |
| 9 | 1.0 | 1.89 |

A list can therefore show a product with 4.8 stars above one with 5. Only the order uses this number:
the stars show the plain average. Products without reviews come last, newest first. The five reviews and
the 3.5 stars are fixed, not a setting.

A newly published review, and a change of the settings, count in the order at once; the storefront keeps
a list for up to a minute. In a list sorted by a kept address on a channel that no longer offers the
order, shoppers see the default order. An address sorted by rating is treated by search engines' rules
like one sorted by price: its canonical address is the list itself.

### Your own storefront {#custom-storefront}

A storefront of your own reads the same answers from the [Storefront API](#storefront-api). It has to:

- show the verification statement beside the reviews, and lead to it from every rating it shows
  elsewhere;
- show the marker of each review;
- add the rating to the `Product` structured data the catalogue returns, only on a page that shows the
  reviews;
- show texts as plain text.

## Review requests {#review-requests}

The shop can ask customers by e-mail to review what they ordered. This is **off** until you switch on
**Ask for reviews by e-mail** for a sales channel, and it only ever writes to a customer who **agreed
to it beforehand**. An e-mail asking for an opinion counts as marketing: in Poland the Electronic
Communications Law (*Prawo komunikacji elektronicznej*, art. 398) allows it only with the recipient's
prior consent. No setting sends it without one.

Before you switch it on for a channel, state who sends the e-mails: the **legal name of the sender** and the
**privacy policy address** in **Settings → E-mail consents**. Customers see that company as the sender and as the
controller of their personal data. While either is missing, customers of the channel
are not asked, nothing is sent, and the settings screen says so beside the switch. *Consents to e-mails* in the
Customer accounts documentation describes both, and what happens when the name changes.

### How a customer agrees and withdraws {#request-consent}

- **At the checkout** a signed-in customer who has not agreed yet sees a box, *E-mails asking for a
  review (optional)*. It is never ticked beforehand and the order does not depend on it. If the consent
  cannot be stored, the order is placed all the same and no request will be sent.
- **In My reviews** (`/account/reviews`) the customer agrees or withdraws at any time.
- **Every e-mail has a link** that withdraws the consent without signing in, and the customer's
  **E-mail consents** page lists it. Both keep working while this module is off.
- **The mail program's own unsubscribe button** works too. Every e-mail carries the headers
  `List-Unsubscribe` and, when the storefront address is `https`, `List-Unsubscribe-Post`
  (RFC 8058). The button withdraws the same consent as the link, at once and without signing in;
  the storefront address `/consent/withdraw/one-click` does it on the mail program's POST only.
  Opening that address withdraws nothing: it leads to the link's page with its button.

The text beside the box names the sender and the shop. Change it under **Settings → Translations**
(`requestConsent.text`) and keep `{company}` in it: without the sender's name no consent is asked for in
that language, and the settings screen says so beside the switch. Consents given before stay valid.
`{shop}`, the name of the sales channel, is optional. How to withdraw, who controls the data and the link to
the privacy policy stand under the box.

**A consent counts for one sales channel.** A customer who agreed in one shop gets no e-mail from another, and
the link in an e-mail withdraws the consent of the shop it came from.

The consent is kept as proof (when, where, on which channel, in which language and the exact texts) in the
register described in the Customer accounts documentation, *Consents to e-mails*. Switching this
module off does not end a consent: it applies again when the module is back. An administrator signed in
on a customer's behalf can withdraw the consent but cannot give it.

The box is a part of the storefront's checkout page that shows only while this module is on. A general way
for modules to add to the checkout is planned
([issue 2681](https://github.com/endora-commerce/endora-commerce/issues/2681)).

### When the e-mail is sent {#when-requests-are-sent}

When an order reaches the chosen status (*completed* by default), one request is scheduled for it, if the
customer who placed it has agreed. It is sent after the chosen number of days (7 by default). A check runs
every 15 minutes and looks at everything again just before sending. Nothing is sent when:

- requests or reviews were switched off for the channel, or the customer withdrew the consent there;
- the sender's legal name or the privacy policy address of the channel is missing, or the name is not the one
  the customer agreed to;
- the order was cancelled;
- the customer has reviewed every product of the order, sent it back, or cannot see it on the channel any
  more;
- the customer's account is blocked or deleted;
- the order is not paid, or was refunded in full without a complaint; while the Returns module is off, any order
  refunded in full;
- the request is more than 14 days overdue, for example because the module was off.

An order gets one e-mail. Only if a server process stops in the moment between sending it and noting that it
was sent, the customer gets it again. It lists up to 20 products of the order the customer has kept and not
reviewed, each with a link to its reviews, in the customer's preferred language if the channel has it. Change its
subject and content on the **Transactional emails** screen (*Review request*). Keep the withdrawal link in
it. While you have the template deactivated, or no mail server is configured, the requests wait and the log
says so. After that, those not more than 14 days overdue are sent.

:::note

The links need the storefront's address: the setting `sales_channels.storefront_url` of the channel, or
the environment variable `STOREFRONT_BASE_URL`. While neither is set the requests wait, and the log says
so.

:::

## Settings {#settings}

All of these are set per sales channel on the **Settings** screen, in the **Product reviews** group,
except the words that hold a review, the notification, and the order status and the number of days of
review requests, which apply everywhere.

| Setting | Default | What it does |
| --- | --- | --- |
| Collect reviews on this channel | on | Off: the channel shows no reviews and accepts none. |
| Who can write a review | any signed-in customer | *Verified buyers only* refuses a review without a qualifying order. |
| Publishing of new reviews | every review waits for the shop | See [Publishing](#publishing). |
| Reviews shown from | this channel only | *Every sharing channel* shows the reviews of every channel set to share. A channel that keeps its own never shows another's. |
| Review languages shown | every language, page language first | *Page language only* shows and counts only reviews in the page's language. |
| Reviews per page | 10 | From 1 to 50. |
| Average on product lists | on | Off: product lists, the home page and blog articles show no average. |
| Review verification statement | none | The shop's own [verification statement](#verification-statement) per language. A language without one shows the built-in statement. |
| Words that hold a review | none | See [Publishing](#publishing). |
| Notify about reviews to moderate | on | Applies to the whole platform. Off: no notification about reviews to moderate. |
| Ask for reviews by e-mail | off | See [Review requests](#review-requests). |
| Order status that asks for a review | `completed` | The status after which a request is scheduled, chosen from the shop's order statuses. A saved status that no longer exists is shown as *Unknown status*, and no request is scheduled until another one is chosen. Applies to the whole platform; choosing needs `orders:read`. |
| Days before the request | 7 | From 0 to 90. Applies to the whole platform and to orders that reach the status from then on. |

## Storefront API {#storefront-api}

| Request | Who | Answers |
| --- | --- | --- |
| `GET /api/v1/product-reviews/products/:productId?page=` | anyone | The approved reviews and their counts |
| `GET /api/v1/product-reviews/summaries?productIds=` | anyone | The count and average of up to 60 products, for product lists |
| `GET /api/v1/product-reviews/listing` | anyone | Whether product lists on the channel show averages: `{ "listingStars": true }` only while the channel offers reviews and **Average on product lists** is on |
| `GET /api/v1/product-reviews/products/:productId/eligibility` | signed-in customer | Whether the customer can review the product, and why not |
| `POST /api/v1/product-reviews` | signed-in customer | Writes a review |
| `GET /api/v1/me/product-reviews?page=` | signed-in customer | The customer's own reviews on every channel, with their status |
| `PATCH /api/v1/me/product-reviews/:id` | signed-in customer | Edits the customer's review; needs the version read |
| `DELETE /api/v1/me/product-reviews/:id` | signed-in customer | Deletes the customer's review |
| `POST /api/v1/product-reviews/:id/reports` | signed-in customer | Reports a review with a reason ([Abuse reports](#abuse-reports)) |
| `GET /api/v1/me/product-reviews/request-consent` | signed-in customer | Whether the channel sends review requests, whether the customer agreed there, and `wording`: the consent's text, the text and the link under it, and their hash |
| `POST /api/v1/me/product-reviews/request-consent` | signed-in customer | Agrees, with the hash of the text that was shown and, from the checkout, the order. A text that changed since is refused with `409` |
| `DELETE /api/v1/me/product-reviews/request-consent` | signed-in customer | Withdraws the consent |

Every answer is for the sales channel of the request. While the module is off every one of them
answers `503 MODULE_DISABLED`.

The public reads may be kept by a cache for up to a minute when nobody is signed in, separately for
each sales channel, address and language; an answer to a signed-in customer is never kept. A change of
a review or of a setting tells the storefront to read its reviews again.

## Admin API {#admin-api}

| Request | Permission | Does |
| --- | --- | --- |
| `GET /api/v1/admin/product-reviews` | View | Lists reviews by status, sales channel, language, product, customer, verification, reports, source, redaction and text — and by rating, except among those waiting — with when the oldest waiting review was written |
| `GET /api/v1/admin/product-reviews/:id` | View | One review with its abuse reports |
| `GET /api/v1/admin/product-reviews/summaries?productId=` | View | Per sales channel, the ratings of approved and of rejected reviews |
| `POST /api/v1/admin/product-reviews/:id/approve` | Moderate | Approves a review |
| `POST /api/v1/admin/product-reviews/:id/reject` | Moderate | Rejects a review with a reason |
| `POST /api/v1/admin/product-reviews/bulk-moderate` | Moderate | Approves or rejects up to 200 chosen reviews |
| `PUT /api/v1/admin/product-reviews/:id/content` | Moderate | Redacts a review |
| `PUT /api/v1/admin/product-reviews/:id/reply` | Moderate | Sets the shop's answer |
| `DELETE /api/v1/admin/product-reviews/:id/reply` | Moderate | Removes the shop's answer |
| `POST /api/v1/admin/product-reviews/:id/reports/dismiss` | Moderate | Dismisses the open abuse reports |
| `DELETE /api/v1/admin/product-reviews/:id` | Moderate | Deletes a review |

Every change names the version of the review it was made on. While the module is off every request
answers `503 MODULE_DISABLED`.

## What is stored {#what-is-stored}

| Data | Table |
| --- | --- |
| The review: rating, title, text, the author's public name, status, the shop's reply, whether the purchase is verified | `product_reviews` |
| Abuse reports shoppers send about a review | `product_review_reports` |
| Counts per product, sales channel and language: approved reviews, the sum of their ratings and how many gave each rating | `product_review_rating_summaries` |
| When a customer submitted, edited or deleted a review, for the limit of writes in 24 hours | `product_review_author_writes` |
| One review request per order: when it is due, whether it was sent or why not | `product_review_requests` |

A customer has at most one review of a product. The counts are never adjusted by one: each change
counts the product's approved reviews again, and the daily maintenance corrects a count that no
longer agrees with the reviews.

An administrator limited to chosen organizations reads the reviews written by customers of those
organizations. A review without an author, imported or anonymised, is visible to administrators
without that limit only.

The audit log records which review changed, which fields, who changed it and the reason code, never
the rating, the text, a name, the answer, the internal note or the author.

## Anonymised customers {#anonymised-customers}

When a customer account is anonymised, its reviews stay with their rating, text and *verified
purchase* marker, and lose the author's name, the link to the account and organization, and the link
to the order. The abuse reports the customer sent, and
their review requests, are deleted.

An anonymisation while the module is off follows *Personal data in a switched-off module* in the
*Module lifecycle* guide: the names stay stored, though nothing shows them, until the first daily
maintenance after the module is switched back on.

## How long data is kept {#retention}

The daily maintenance deletes what is past its period. The periods are fixed.

| Data | Kept |
| --- | --- |
| An abuse report that was dismissed or closed | 180 days after that |
| The internal note on a rejected review | 365 days after the rejection; the review and the reason for the rejection stay |
| The record of a customer's writes | 24 hours |
| A review request | 180 days after it was sent or closed. The consent is kept separately, in the register of consents |

The maintenance, the checks of purchases and the review requests need a process that runs background jobs. Their queues
are `product-reviews-maintenance` and `product-reviews-requests`.

## When organizations are merged {#when-organizations-are-merged}

The reviews, reports and review requests of the duplicate's customers move to the organization that stays. Nothing a
shopper sees changes. See *Merging duplicate organizations* in the Organizations documentation.

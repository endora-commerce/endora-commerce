---
title: Newsletter
description: Own-infrastructure newsletter — subscriber list, tags, segments, one-off campaigns and multi-step automations with per-channel opt-in
---

# Newsletter (`newsletter`)

Own-infrastructure newsletter sending. Lets operators grow a subscriber list,
segment it with **tags** and **custom fields**, and reach it through one-off
**campaigns** and multi-step **automations** (linear send/wait sequences).
Storefront visitors and signed-in customers subscribe with a per-Sales-Channel
**opt-in** model; every email carries a working unsubscribe link. Content reuses
the email-safe renderer and `{{var}}/{{if}}/{{for}}` directive engine from the
`transactional_emails` stack (`@endora-commerce/email-components`). Bulk delivery goes
through the module's own configurable **sending provider** (an SMTP adapter that
reaches Amazon SES SMTP, Mailgun, or any relay), independent of the
transactional-email transport. The whole module can be **enabled/disabled** so
it never collides with an external ESP (MailerLite, GetResponse, …).

## Concepts

- **Subscriber** — keyed by email (global identity). Status is `pending` →
  `active` → `unsubscribed` / `deactivated`. Re-submitting an email merges tags
  and custom fields rather than duplicating. A separate **suppression** list
  (unsubscribe / bounce / complaint), keyed by email, survives deletion and
  overrides all targeting.
- **Opt-in** — per Sales Channel via Settings `newsletter.opt_in_mode`
  (`single` | `double`). Double opt-in issues a signed confirmation link that
  expires after `newsletter.confirm_ttl_hours`; the subscriber remains pending
  when the link expires.
- **Tags & custom fields** — operator-defined; tags drive campaign targeting and
  automation triggers, custom fields enrich subscribers (set via API, Admin UI,
  or signup) and feed automation criteria. A custom-field value is stored only
  when its key is a defined field **and** the value matches the field's type
  (yes/no → `true`/`false`, number → a finite number, date → an existing
  `YYYY-MM-DD` date, text → at most 500 characters; `null` clears the value);
  anything else is dropped without refusing the request.
- **Campaign** — a one-off send to `all` / a manual `group` / a `tag` / a
  `tag_list`. Authored in the shared email Page Builder (same palette as
  transactional emails) with subject + Puck content tree + variables; previewed
  with sample data in the builder's **Preview email** dialog; sent now or
  scheduled. The editor asks for the settings first — name, language, subject
  and audience — and the content below them; a manual group is picked by
  searching the active subscribers by e-mail, and shows who is already in it.
  **Send** saves the campaign and then
  asks for confirmation, naming the subject and how many subscribers the send
  reaches (active and not suppressed — the same rule the dispatch applies); an
  audience that reaches nobody is refused before anything is asked. While no
  usable sending provider is chosen, the editor of a draft or scheduled
  campaign says so before **Send**, with a link to the newsletter settings.
  A dispatched campaign is **Sending** until its last recipient has been tried,
  then ends **Sent** when every e-mail was handed to the provider, **Partly
  failed** when some failed, and **Failed** when every one failed; the
  campaign's statistics count the failures. Right before each e-mail the worker
  checks the recipient again: one who left the newsletter in the meantime, or whose
  address was suppressed, is sent nothing and counts as **Skipped**, which is no
  failure.
- **Consent and the sales channel** — a marketing consent is given in one sales
  channel, so a campaign never goes to a subscriber who gave it only in others,
  whatever the audience and the filters say. What counts is the campaign's sales
  channel, or the default one when it has none. A subscriber with no marketing
  consent recorded, or with one whose sales channel is not known, gets the campaign
  unless the channel filter is on. For a campaign limited to the consents of its
  sales channel, a deleted channel counts as another one: whoever gave their consent
  only there does not get it until they sign up again.
- **Audience filters** — two switches in the campaign editor narrow any audience,
  a manual group too. Both are off unless you switch them on.
  - **By sales channel** — only subscribers with an active marketing consent given
    in the campaign's sales channel. It goes by what was recorded with the
    consent: unbinding or switching the consent off later changes nothing, and a
    subscriber an operator entered counts only when the operator named the
    channel and a marketing consent.
  - **By language** — only subscribers whose own language is the campaign's.

  A subscriber without that record is left out. The sales channel of a consent and
  the language are recorded since 0.118.0, and older subscribers do not have them;
  an imported one, or one from before consents were kept, may have no marketing
  consent at all. The editor shows, as you choose, how many subscribers the
  campaign reaches and how many are left out, each counted once: with a consent
  only in another sales channel (with the filters off too), with one whose channel
  is not known, with no marketing consent recorded, and with no known language.
  A campaign whose filters nobody passes cannot be sent or scheduled, and one that is
  scheduled cannot be changed so that nobody would. The same holds for
  one filtered by a channel that was deleted or is switched off; when that happens
  after it was scheduled, nothing is sent, the campaign ends **Failed**, and its
  page says why. When nobody passes any more at its time, it ends **Sent** without an
  e-mail, and its page says so. Right before each e-mail the consent and the filters are asked
  again.
- **Automation** — a linear `send` / `wait N days` sequence triggered by
  all/tag/tag-list. Send steps use the same email Page Builder. The step model
  is designed to extend to conditional branching later without rework. An
  active automation enrols a subscriber when the subscriber **newly** matches
  its trigger, right after the subscribe or confirmation is saved:
  - `all` — when the subscriber becomes active: a single opt-in sign-up, a
    double opt-in confirmation, or a sign-up again after unsubscribing. A
    subscriber still waiting to confirm is not enrolled.
  - `tag` / `tag_list` — when an active subscriber carries one of the
    trigger's tags (any of them): on becoming active with the tag already
    set, or when a later sign-up adds the tag.

  The **sales channel** in the *Trigger* card is the one the automation writes for:
  its e-mails carry that channel's branding, and a subscriber whose active
  marketing consents were all given in other sales channels neither enters it nor
  gets another e-mail from it. A new automation starts with the default channel; a
  shop with one channel has nothing to choose. The consent is asked for again right
  before each e-mail, and when it no longer allows it, the subscriber's run ends. A
  subscriber with no marketing consent recorded, or with one whose sales channel
  is not known, is written to. The filters of a campaign do not exist here: the
  language of a subscriber is not asked for.

  An automation made before 0.118.0, or through the API, can have no sales channel.
  In a shop with more than one active channel the list and the builder then ask you
  to choose one. Until you do, it writes only to the subscribers of the default
  channel, and holds the next e-mail to those who consented in other ones. To choose, pause
  the automation, save it with its sales channel and activate it: the subscribers
  whose consent fits go on, and the run of the others ends. An e-mail held for seven
  days is not sent any more, as any other that late, and the run counts as
  *Ended, step too late*.

  An active subscriber who signs up in the automation's sales channel later, having
  consented only in others so far, newly matches it then: `all` enrols them, and
  `tag` / `tag_list` when they carry one of the tags. So a shop with a welcome
  automation per channel welcomes them in each. Nobody who was in the automation
  before enters it again this way, whatever its re-entry policy, and a consent an
  operator enters starts nothing by itself.

  Activating an automation does **not** enrol subscribers who already match
  it; only matches from then on are enrolled. Re-submitting the sign-up form
  with nothing new enrols nobody, a suppressed address is never enrolled, and
  how often a subscriber goes through the same automation is its re-entry
  policy, chosen in **Re-entry**, the last field of the builder's **Trigger**
  card (`reentryPolicy` in the API):
  - **Once per subscriber** (`once`, the default) — one time. A running or
    completed run keeps the subscriber out; only after a cancelled run (an
    unsubscribe mid-sequence) can a new match enrol them again.
  - **Every time the trigger matches** (`every_trigger`) — on every new match
    after the previous run ended, a new run starts and the sequence is sent
    again.

  Under either policy a subscriber has at most one running run in an
  automation, so two triggers at the same moment start one run. While the
  module is switched off nobody is enrolled.

  Choosing the policy needs `newsletter:write`, and like the rest of the
  automation it is changed on a draft or a paused automation (an active one is
  refused with `NEWSLETTER_AUTOMATION_ACTIVE`). A change applies from the next
  enrolment; runs already in progress continue. After a switch to **Once per
  subscriber**, a subscriber who has completed a run is kept out; after a
  switch to **Every time the trigger matches**, such a subscriber can enter
  again on their next match.

  **Pausing** an automation holds everybody in it. Nobody new enters, no step
  is sent, and each subscriber already in it stays at the step they wait for.
  After **Activate** they go on from that step: at once when its delay ended
  during the pause, otherwise when the delay ends. Only that one e-mail can be
  late; the wait after it counts from the moment it was sent, so nobody gets
  several late e-mails at once. No step is sent twice, however often the
  automation is paused and activated. Many due steps go out at the pace of
  `newsletter.rate_limit_per_second`. A subscriber who unsubscribes during the
  pause gets nothing after it.

  A step whose job was lost, for example after Redis lost its data, is queued
  again by the worker, which looks every ten minutes for steps that have been due
  for at least fifteen. Nobody has to pause and activate the automation for it.
  A step more than seven days late is not sent any more: the run ends for that
  subscriber, and under **Once per subscriber** they do not enter again. The time
  of a pause does not count. *Subscribers in this automation* on the automation's
  page counts the runs that wait, were completed, ended because the subscriber
  may not be written to any more, or ended this way. Beside *Activate* of a paused automation
  stands the number of subscribers who get their next message at once.

  Every step has an `id`, so the steps of a paused automation can be changed
  without anybody losing their place:

  | Changed during the pause | A subscriber waiting for a step |
  | --- | --- |
  | That step was edited | gets its new content |
  | Steps before it were added, removed or moved | goes on from the step they waited for; an added one is not sent to them |
  | That step was removed | goes on from the step that took its place |
  | No step is left after their place | the run is completed, after the next activation |

  A wait that was shortened or removed counts for those who come to it later. It
  does not shorten the wait of a subscriber who is already in it.

  In the API a step without an `id` is a new one. An update in which no step
  has an `id` is compared with the stored list instead: unchanged steps at its
  beginning and end keep their ids, a step moved between them keeps its own by its
  content, and with the same number of steps the changed ones keep theirs too. Two steps with one `id` are refused with
  `400 VALIDATION_FAILED`.
- **Email blocks** — reusable email-safe fragments edited with the same Puck
  editor. The block **Insert block** puts one into a campaign or an automation
  step: it lists the active ones, which are those an email embeds when it is sent,
  and is not offered when there are none. The module comes with
  `newsletter_default_header` and `newsletter_default_footer`.
- **Unsubscribe link** — an email whose content holds no unsubscribe link gets a
  line with one at its end, in the language of the campaign or automation. Its
  words, and those of the default footer, are the `core` texts
  `emailComponents.newsletterFooter.reason` and
  `emailComponents.defaultFooter.unsubscribe`: change them on the Translations
  screen, for one sales channel if needed. A campaign without a sales channel uses
  the wording set for all sales channels, and every email of one campaign has, as
  a rule, the same words, also when they are changed while it goes out. English fills a language that is not
  translated or not switched on. The preview shows them, with the wording set for
  all sales channels. The page the link opens
  is in the language of the email, when the subscriber's channel has it.
- **Unsubscribe button of the mail program** — every campaign and automation email
  carries `List-Unsubscribe` and `List-Unsubscribe-Post`, so a mail program can offer
  its own button that unsubscribes with one click (RFC 8058). See
  [One-click unsubscribe](#one-click-unsubscribe).
- **Variables** — newsletter catalogue includes `subscriber.email`,
  `customFields.*`, `unsubscribeUrl`, `channel.id`, plus branding
  keys; the admin **Insert variable** picker works on subject and content.
  Double braces without `var`, such as `{{subscriber.email}}`, are sent as they
  stand; the campaign and automation editors name them before you send or
  activate.
- **Branding** — the logo and accent colour come from the campaign's or
  automation's sales channel. One created without a sales channel is previewed
  and sent with the **default** sales channel's branding.
- **Provider** — the SMTP connection (host, port, TLS, user name, password)
  is a reusable **Email adapter** configuration of the SMTP kind, created on
  the **Credentials** screen and chosen in the setting *Email credentials*
  (`newsletter.email_credentials`); the password is stored encrypted and never
  returned. The newsletter's **Sending provider** screen sets the sender
  address and name and the send rate, and tests the connection
  (`GET`/`PUT /api/v1/admin/newsletter/provider`,
  `POST …/provider/test`); the configuration it reads carries `configured`,
  whether a campaign can be sent now. A usable credential is one that resolves and is
  of the SMTP kind; an Amazon SES credential is not usable yet. With none
  chosen, a production instance (`NODE_ENV=production`) refuses to send a
  campaign with `NEWSLETTER_PROVIDER_NOT_CONFIGURED`, and a campaign already
  scheduled marks each recipient failed with the reason. A development or test
  instance writes the e-mails to the server log (the console sink) instead. On
  either, the connection test says that no credential is chosen.

## Consents

The **Consents** screen (*Newsletter → Consents*, also in the command palette)
lists what every newsletter signup form asks a person to agree to, in the order
the forms show it. Opening it needs `newsletter:read`; adding, changing,
reordering and deleting need `newsletter:write`. A consent has:

- **Code** — unique; lowercase letters, digits and underscores, starting with a
  letter. It is fixed once the consent is created, because signup blocks and
  consent records refer to it.
- **Type** — *Marketing*, *Privacy* or *Terms*, the same kinds as the consents
  of the Forms module.
- **Text** — one paragraph per storefront language, with bold, italic and
  links. Text in the platform's default language is required; another language
  without text shows the default language's text on the storefront. On saving,
  the text is cleaned: icons and highlight styles are removed, and a link to
  anything other than `https://…`, `http://…`, `mailto:…` or a page of the shop
  (such as `/privacy-policy`) keeps its words and loses the link.
- **Required** or optional — whether a person must tick it to subscribe.
- **Active** — an inactive consent is shown nowhere.
- **Sales channels** — none chosen means every channel; otherwise the consent
  is shown on the chosen channels only.

Two badges in the list say what needs attention:

- **Not yet reviewed** — the platform creates one consent on installation and on
  upgrade: `newsletter_marketing`, required, marketing, every channel, with the
  platform's wording in English and Polish and a link to `/privacy-policy`. It
  keeps this badge until an operator saves it, unchanged or not. An existing
  consent with that code is never overwritten. While it has the badge, the shop
  shows that link with the address set for the channel in
  `customer_accounts.consent_privacy_policy_url`, or shows its words without a
  link when the channel has none. Once saved, the consent is shown as written.
- **Untranslated: `<languages>`** — the active storefront languages the consent
  has no text in.

The arrows beside each row change the order. A consent nobody has given yet can
be deleted. Once somebody has given it, it cannot be deleted and its code is
never used again: the row offers **Deactivate** instead, which hides it from
every form and keeps it for the evidence.

The storefront reads the consents for its sales channel and page language from
`GET /api/v1/newsletter/consents?language=<code>`: each active consent's code,
type, whether it is required, its position, its text in the requested language
(or the default language when there is none) and the language the text is in.
A change on the Consents screen asks the storefront to drop its cached copy, so
it shows on every page without republishing anything.

### What a signup records {#what-a-signup-records}

The newsletter itself decides which consents a signup needs, never the form.
`POST /api/v1/newsletter/subscribe` and the customer's own
`POST /api/v1/me/newsletter/subscribe` take the ticked codes as `consents` and
the page language as `language`, and work out the consents that apply to the
request's sales channel (the channel named, else the shop's default channel).
A signup that leaves out a **required** one is refused with
`422 NEWSLETTER_CONSENT_REQUIRED`, naming every missing code in
`details.missingConsentCodes` in the *Consents* screen's order, and nothing is
written: no subscriber, no consent record, no e-mail, no audit entry. A code
that is unknown, inactive or not offered on the channel is ignored, and so is
any consent text a client sends — the text recorded is always the consent's own.

An accepted signup records one **consent record** per ticked consent that
applies: the code and type, the text exactly as it was shown (in the page
language, or in the default language when the consent has no text in it, and
that language), the time of the signup and where it came from — *Page signup
block*, *Storefront*, *Registration*, *Customer account*, *Admin* or *API*. A
signup again adds new records and keeps the earlier ones. The subscriber's
*Latest consent* (`consentAt`) is the time of the latest signup that recorded a
consent; a signup that recorded none leaves it as it was, and is empty for a
subscriber who never gave one.

Under double opt-in a form's signup records nothing until its link is followed:
the consents, the tags and the custom fields wait with the signup. The
confirmation then writes them, the records with the time, the text and the source
of the signup, and *Latest consent* with that same time. A signup whose link
nobody follows leaves no consent record.

### The sales channel and the language {#consent-channel-and-language}

Each consent record names the **sales channel** it was given in: the one whose
consents the signup was asked for. A consent is given per channel, so the same
text given in another channel is a record of its own and does not replace the
first.

The subscriber has a **language**: that of the page they signed up on, when the
sales channel has it. A public form sets it when none is known. It changes a
known one only once the link in the confirmation e-mail is followed, so under
single opt-in, which has no such link, it never does. A signed-in
customer's own signup changes it, under double opt-in from the confirmation. It is not the language on a consent
record, which is that of the text shown and can be the default one.

Neither is guessed. *Not recorded* and *Not known* on the subscriber's page mean:

- the consent or the subscription is older than the version that began to keep
  them;
- an operator added the subscriber without naming the channel (`salesChannelId`)
  or the language (`language`);
- the page's language is not one of the sales channel's.

A later signup fills them in. The channel a subscriber first signed up through is
not taken for the channel of a consent.

### Double opt-in for an address already known {#double-opt-in-known-address}

Under double opt-in a public form (the storefront's, the Page Builder block, the
registration page) always answers that a confirmation was sent, and the e-mail
goes out after the answer. What the link then does depends on the address:

| The address | Until the link is followed | When it is followed |
| --- | --- | --- |
| is new, or has not confirmed yet | it is `pending`, without tags and consents of the signup, and gets no campaign | it becomes `active`, with the tags, custom fields and consents of the signup |
| unsubscribed before | it is `pending` and gets no campaign | the same, and it is taken off the suppression list |
| is subscribed | nothing changes: it keeps its status, tags and consents | the tags and custom fields of the signup are added, and each consent whose text differs from the one last given in that sales channel is recorded |

An unsubscribe ends the earlier confirmation, so the address is asked again. The
consent records of the earlier subscription stay, marked as withdrawn, and the
new signup writes its own when it is confirmed. *Confirmed* on the subscriber's page keeps the earlier
time until the new link is followed; every confirmation is also an entry in the
audit log. A link belongs to one signup. The same signup sent again keeps the
links already sent valid; a signup with other consents, tags or fields takes the
place of the one that waits, and an unsubscribe ends it. Their earlier links
answer that they are no longer valid.

One address is sent at most five confirmation e-mails in 24 hours. A signup above
that is answered the same way and sends nothing; the link sent last still works.
An address an operator adds is not counted and not limited. An address that
bounced or complained is sent no confirmation, also when an operator adds it, and
a signup leaves its status as it is; the form answers the same.

Under single opt-in a signup makes the address active at once, also after an
unsubscribe or after an operator deactivated it, unless it bounced or complained.

When the mail server does not take the e-mail, the worker tries again for about
half an hour, each time with the same link; the attempts count once against the
limit. An e-mail the server refuses for good (an SMTP status of 5xx) is not tried
again. It sends nothing for a signup that was confirmed, ended or replaced in the
meantime. A buyer who still does not get the e-mail signs up again. Without Redis
the e-mail is tried once, by the API.

The daily maintenance pass removes confirmation-send timestamps aged 24 hours
or more. The exact link expiry is recorded when the confirmation is queued, even
if its e-mail is never delivered. Maintenance clears a signup proposal only
after that expiry. A pending subscriber stays pending and keeps the same signup
ID, marked expired so an old link cannot activate it; a new signup gets a new
ID. Proposals without a stored expiry are left untouched.

An address an operator adds through `POST /api/v1/admin/newsletter/subscribers`
needs no second confirmation when it was confirmed once.

### The customer account {#customer-account}

A subscriber belongs to the customer account that has **verified** the
subscriber's address, however it signed up: in the footer, while registering, on
the account page or through an operator. It is linked

- at the signup, when an account has verified the address already;
- when a customer verifies the address;
- by the newsletter's daily check, which finds the ones left, for example those
  who verified while the newsletter was off. It works through them in batches. A
  subscriber whose link is refused, because the account's organization is being
  merged or a deployment rule forbids it, is logged and tried again the next day.
  Until then the customer who verified the address can already manage the
  subscription, and the subscriber's page in the admin panel says so, with a link
  to that account.

When a customer changes their address, the subscriber stays with the account and the
newsletter goes on to the earlier address, until another account verifies that
address. The subscriber then goes to the other account, in the same three cases as
above, with its status, tags and consent records unchanged and an entry in the audit
log. From the verification on, the former account neither shows nor ends the
subscription, and deleting or anonymising that account leaves it alone.

A customer who has verified the address sees the true state on the account's
**Newsletter** page: one who unsubscribed and subscribes again there is told to
confirm by e-mail, and one who is subscribed changes their tags at once. When the
newsletter still goes to an address the account used before, the page says so,
without showing the address, and lets the customer end it.

A customer who has not verified the address is asked to do that first, with
**Send again** for the verification e-mail. They can sign up as in a public form,
and the page does not say whether the address is subscribed. Only when the account
already owns the subscription of that address, for example after a change of
address back to it, the page says so and lets the customer end it. The unsubscribe link in every newsletter e-mail works without an
account.

A subscriber an operator adds (the admin screen or
`POST /api/v1/admin/newsletter/subscribers`) is not held to the required
consents: the operator vouches for a consent obtained elsewhere. The codes sent
in `consents` are recorded with source *Admin* (when `source` is `admin`) or
*API*, in the platform's default language and for the channel in
`salesChannelId`. `language` sets the subscriber's language, also of a subscriber
who exists already. A sales channel or a language the platform does not have is
refused with `422`.

Making a consent required applies to new signups only: subscribers who never
gave it stay subscribed and keep receiving campaigns. To find them, filter the
subscriber list by **Missing consent**.

### The confirmation e-mail {#confirmation-email}

The e-mail is written in the language of the page the visitor signed up on, when
the page's sales channel has that language, otherwise in the channel's default
language. The page its link opens is in the same language. It is the
transactional e-mail *Newsletter sign-up confirmation*
(`newsletter_confirmation`): reword it per sales channel and language under
*Transactional emails*. It cannot be switched off, because a signup under double
opt-in could not be completed without it.

### Evidence: the subscriber detail and the export {#consent-evidence}

Each subscriber in *Newsletter → Subscribers* opens a detail page with every
consent record of the subscriber, newest first: the code and type, the text as
it was shown (links included), the language, when and through which surface it
was given, and when it was withdrawn. A subscriber who subscribed before
consents were recorded one by one shows the date of that consent and the note
that it was recorded without an itemised text; nothing is made up for them. The
page also names the customer account the subscriber belongs to.

The **Missing consent** filter lists the subscribers with no record of the
chosen consent that is still in force (never given, or withdrawn). The CSV
export applies the same filter and, after its eight columns of before, adds a
`consents` column: a JSON list of the subscriber's records, newest first, each
with `code`, `type`, `language`, `salesChannelId`, `grantedAt` and `withdrawnAt` —
without the text, which is on the detail page. The last column, `language`, is the
subscriber's.

A sales representative sees a subscriber's records only through a subscriber
of an Organization they serve, like the subscriber itself.

### Withdrawal and erasure {#withdrawal-and-erasure}

Unsubscribing — by the link in an e-mail, on the customer account or by an
operator — marks every record of the subscriber that is still in force as
withdrawn, at the time of the unsubscribe. The records stay, as the history of
what was given and when it was taken back. Unsubscribing again changes nothing.
A bounce, a complaint and a deactivation are not unsubscribes and withdraw
nothing.

There is one subscription for an address, whatever the number of sales channels.
**An unsubscribe therefore ends all of it:** the consents given in every channel
are withdrawn and no newsletter e-mail is sent any more, also when the link was
in an e-mail of one channel. A consent of one channel alone cannot be withdrawn.

Deleting a subscriber deletes its consent records with it; the address stays on
the suppression list, so it is not e-mailed again. When a customer account is
anonymised, the subscribers it owns are deleted the same way, with their
records, and their addresses stay suppressed. A subscriber that belongs to no
account is not touched, even with the same address. Before the records go, a
proof of each is kept: see [The proof of consent after a deletion](#consent-proof-after-deletion).

A subscriber belongs to an account only once the customer has verified the
address (see [The customer account](#customer-account)). **Before you anonymise a
customer who has not verified it, look the address up in the newsletter**
(*Subscribers*, search by e-mail). Delete the subscriber only if the customer has
confirmed that the address is theirs.

Deleting a customer account does not end its subscription by itself: until the
account is anonymised, by default 365 days later, the newsletter goes on. So
the dialog that deletes a customer asks. When the account owns an active or
pending subscription, it shows **Also unsubscribe from the newsletter**,
already selected. Leave it selected for a normal unsubscribe, as described
above: the records stay as proof, and no e-mail is sent. Clear it if the
customer wants to close only the account. Restoring the account later does not
subscribe the customer again. An operator without `newsletter:read` or
`newsletter:write` is not asked, and the subscription goes on.

The dialog that removes a member on an organization's page asks the same. A member
whom the company's own administrator removes is told by e-mail that the subscription
goes on, with a link that ends it, if the shop has that e-mail switched on (see
*Removing a member* in the Organizations module).

A subscription that has the customer's address and belongs to no account is a
question of its own, **not** selected: **End the newsletter subscription of the
same e-mail address**. Select it only when you know that the address is the
customer's.

For an integration, `GET /api/v1/admin/newsletter/subscribers` takes
`customerAccountId` and answers the subscriptions that account owns.
`GET /api/v1/admin/newsletter/accounts/:customerAccountId/subscriptions` answers
what the dialog asks about: the active and pending ones the account owns
(`owned`), and the one with its address that belongs to nobody (`sameAddress`). A subscription
whose address another account has verified since is in the `owned` of that account.

The newsletter hears an anonymisation as it happens. A daily check deletes the
subscribers of accounts whose anonymisation it missed, and of accounts that no
longer exist. While the newsletter is switched off, the platform does the same
once a day; expired sign-ups, and a subscriber that goes to another account, wait until it is on again. **The first daily check after
upgrading to this version also deletes the subscribers of accounts anonymised
before it** — they kept their addresses until now. That cannot be undone, and is
what the GDPR asks for.

A deployment rule that refuses every write for a while — a maintenance switch,
a read-only weekend, written as a `'*'` or prefix `admit` command middleware —
does not stop this deletion. Only a rule that names
`newsletter_subscriber.erase_for_account` exactly can hold it, for example under
a legal hold; the subscribers then stay until the rule lets it through.

When organizations are merged, a subscriber that moves keeps its consent
records unchanged: a record belongs to its subscriber, not to an organization.

### The proof of consent after a deletion {#consent-proof-after-deletion}

Whenever a subscriber is deleted — by an operator, or because the customer account it
belonged to was anonymised — each of its consent records is kept as a proof in the
archive of e-mail consents, the same archive that keeps the consents of anonymised
customer accounts (see *Proofs of e-mail consents* in the Customer accounts module).

- **What is kept:** the consent's code and type, the wording as it was shown, when it
  was given, where (the source and the sales channel), in which language, when the
  double opt-in was confirmed if there was one, when it ended and how (unsubscribed,
  subscriber deleted, or account anonymised), when the last newsletter e-mail went out,
  and the address, encrypted. Nothing else about the subscriber is kept: no tags, no
  custom fields.
- **For how long:** six years after the end of the calendar year in which the consent
  ended or, if later, the last e-mail was sent. The proof is then deleted by itself.
- **Who can see it:** only staff holding `communication_consent_proofs:read`, by a search
  on the *Proofs of e-mail consents* screen with a reason, and every search is in the
  audit log. Nothing is ever sent from a proof.
- **Without the key:** the address is encrypted with `SETTINGS_SECRET_ENCRYPTION_KEY`.
  When that key is not set, or cannot be used, no proof of a subscriber is kept: the
  subscriber is still deleted, and the audit entry says how many consents were not kept
  and why.
- **The delete dialog says it beforehand**, for the subscriber you are deleting: that a
  proof is kept and the address gets one e-mail; that a proof is kept and no e-mail is
  sent (a sign-up nobody confirmed, or an address that hard-bounced); that no proof is
  kept, for want of the key, and no e-mail is sent; or that the subscriber has no consent
  records, so nothing is kept and no e-mail is sent.
- **The address is told once.** After the deletion, the address gets one e-mail,
  *Newsletter subscriber deleted*: it is off the list, no more marketing e-mail follows,
  and a record of the consent is kept in a separate archive until the date the archive
  stored, seen only by authorised staff. It is sent from the subscriber's sales channel,
  in their language. It is sent although the address is on the suppression list for
  newsletters, but not to an address that hard-bounced, not for a sign-up nobody
  confirmed, and not when no proof was kept. An address whose subscriber is deleted twice
  at once — by an operator while the daily check runs — gets it once, and it is never sent
  twice: a message whose sending was interrupted is not sent again. When a notice for the
  address is still waiting, it is not added again; the waiting one gives the later date. Reword it under
  *Transactional e-mails*; it cannot be switched off.
- **The notice leaves no address behind.** It waits in the newsletter's queue of notices
  only until it is sent or given up; then it is removed from there, and its entries in the
  e-mail delivery log keep no address, subject or error text. While the newsletter is switched
  off nothing is sent: a subscriber deleted then gets no notice, and the notices still waiting
  are removed by the daily job.

An operator's delete of a subscriber whose customer account still exists keeps the
proof of the subscriber's consents only; the account's own consents stay on the account.

**Name the archive in your privacy policy.** Say that the record of a newsletter consent
is kept after unsubscribing or deletion, for how long, and why — the policy is the place
for that, not this guide.

**Upgrading:** subscribers deleted before this version have no proof. Their consent records
were deleted with them and cannot be restored.

## Delivery

Dispatch is queue-backed on Redis/BullMQ:

- `newsletter.campaign.plan` — resolves the audience and **atomically claims** a
  `newsletter_send_records` row per recipient (`INSERT … ON CONFLICT DO
  NOTHING`), then enqueues a send job for each recipient who still waits. A
  plan that was interrupted and runs again also queues those it had claimed
  before; a record has at most one such job (`send-<record id>`).
  A campaign keeps the id of its job (`dispatch_job_id`), and only that job sends it, while
  the campaign is scheduled or being sent. So a cancelled campaign is not sent, and one
  scheduled again goes out once, at the new time. Every ten minutes a repeatable job
  queues the campaigns again whose job was lost, or failed for the last time before every
  recipient was queued, and those with recipients who still wait while no send job stands
  for them. Nobody gets a second e-mail. One that is more than 24 hours late by then is not sent any more:
  who still waits is marked failed, the campaign ends as *failed* or *partially_failed*,
  and the log names it.
- `newsletter.send` — renders + dispatches one recipient, throttled by the
  send-worker rate limiter (`newsletter.rate_limit_per_second`). One run at a
  time has a send record (`claim_token`, `claimed_until`: 15 minutes), only that
  run writes its result, and a finished record is neither sent nor written
  again. A run that finds the record taken queues a job for when that time is
  over, so a recipient whose worker stopped still gets the e-mail. A job that failed
  for the last time has its record marked *failed* with the reason, so the
  campaign can end, and the log names the record. If the worker
  stopped after the mail server had accepted the e-mail and before the result
  was written, it goes out a second time, with the same `messageId` (the
  send-record id).
- `newsletter.automation.step` — executes a step; `wait` steps schedule the next
  step as a BullMQ **delayed job**. A run self-cancels if its subscriber
  unsubscribes mid-sequence, and holds while its automation is paused. An
  e-mail is sent, retried and given up as in `newsletter.send`; the subscriber
  moves on when it was sent or has failed for the last time.
  Throttled like the send worker.
- `newsletter.automation.resume` — *Activate* adds a job here, and the worker then
  queues the steps of everybody waiting in that automation. A repeatable job, every
  ten minutes, queues the steps of active automations whose job was lost.
- `newsletter.confirmation` — sends the confirmation e-mail of a signup, tried up
  to eight times. The job carries ids, never the address or the link, and a
  failed one keeps the error's code and SMTP status only. The full answer of the
  mail server is in the delivery log.

Workers run under the separable `worker.ts` entrypoint and pause when the module
is disabled. Producers only enqueue — never inline-execute — so N≥2 workers
never double-send.

## Engagement

Campaign e-mails can carry open and click tracking, added when each
recipient's message is sent. Both kinds are **off** until an operator switches
them on (see the settings below); an untouched instance sends campaigns without
either.

- **Opens** — an invisible 1×1 image,
  `GET /api/v1/newsletter/open.gif?token=…`, is added before the end of the
  message body. Loading it records an open against the recipient's send record.
- **Clicks** — every absolute `http(s)` link is rewritten to
  `GET /api/v1/newsletter/click?token=…&u=<destination>`. The token is signed,
  bound to the send record, to a link id numbered in document order
  (`link-1`, `link-2`, …) and to the destination, so the redirect only ever
  leads to the link the e-mail was sent with. A token that does not verify
  answers `410`; a destination that does not match the token leads to the
  storefront home page. `mailto:` and `tel:` links, in-page anchors, relative
  links and the module's own links (unsubscribe, confirmation) are left as
  they are. The plain-text part of the message is sent unchanged.

Both URLs are built on the public API base URL the unsubscribe link uses, and
both tokens stay valid for one year. Following a tracked link also counts as an
open, so a reader whose mail client blocks images is counted once they click.

Two settings in the **Newsletter** group switch the two kinds independently.
Both are **off** by default, so a campaign is tracked only after an operator
switches them on on the Settings screen. Each can be set per sales channel (a
campaign with no sales channel reads the default sales channel's values):

| Setting | While off (the default) |
| --- | --- |
| `newsletter.tracking.opens_enabled` | no image is added and no opens are counted |
| `newsletter.tracking.clicks_enabled` | links lead straight to their destination and no clicks are counted |

A campaign created through the API with `trackingEnabled: false` is sent with
neither. Automation e-mails are not tracked.

Per-campaign counts of sent / delivered / failed / skipped / opened / clicked (plus
per-link clicks) are aggregated from `newsletter_send_records` and
`newsletter_engagement_events`. An e-mail counts as opened when it was sent and
then opened or clicked, once however often; the rates divide by the sent e-mails.
Opens are approximate: a mail client that
blocks images reports none, and one that loads images for the reader reports
an open that may not be one.

## Permissions

- `newsletter:read` — view subscribers, campaigns, automations, stats and
  consents.
- `newsletter:write` — manage subscribers, campaigns, automations, blocks,
  consents and the sending provider.

A role with `newsletter:read` and not `newsletter:write` opens campaigns,
automations and e-mail blocks read-only. The screen says so, the e-mail canvas
opens read-only (its preview still works) and the fields cannot be changed.
Save, Send, Activate, Pause, the provider's test message, New and Delete are not
offered, and leaving asks nothing about unsaved changes. A saved campaign still
links to its statistics. The e-mail blocks list offers *View* in place of
*Edit* and *Delete*; it opens the block read-only, with *Back* to the list.

## Refusals

The admin API refuses a write the current state does not allow with an error
code of its own and a sentence in the operator's language. The values the
sentence names travel in `details`:

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `NEWSLETTER_CAMPAIGN_NOT_EDITABLE` | 422 | Editing a campaign that is not a draft or scheduled | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE` | 422 | Cancelling a campaign that is not a draft or scheduled | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_NOT_SENDABLE` | 422 | Sending or scheduling a campaign that is not a draft or scheduled | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE` | 422 | Sending or scheduling a campaign filtered by a sales channel that was deleted or is switched off | `campaignId`, `salesChannelId` |
| `NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY` | 422 | Sending or scheduling a campaign whose filters no active subscriber passes | `campaignId` |
| `NEWSLETTER_PROVIDER_NOT_CONFIGURED` | 422 | Sending a campaign on a production instance while no usable e-mail credential is chosen (see *Provider*) | — |
| `NEWSLETTER_AUTOMATION_ACTIVE` | 422 | Editing an active automation; pause it first | `automationId`, `status` |
| `NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN` | 409 | Creating a custom field whose key exists | `key` |
| `NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN` | 409 | Creating an email block whose code exists | `blockCode` |
| `NEWSLETTER_EMAIL_BLOCK_SYSTEM` | 422 | Deleting a system email block | `blockId`, `blockCode` |
| `NEWSLETTER_TAG_CODE_TAKEN` | 409 | Creating a tag whose code exists | `tagCode` |
| `NEWSLETTER_TAG_IN_USE` | 409 | Deleting a tag a campaign targets or an automation is triggered by | `tagId`, `tagCode` |
| `NEWSLETTER_CONSENT_CODE_TAKEN` | 409 | Creating a consent whose code exists | `consentCode` |
| `NEWSLETTER_CONSENT_GRANTED` | 409 | Deleting a consent somebody has given; deactivate it instead | `consentCode` |
| `NEWSLETTER_CONSENT_TEXT_MISSING` | 422 | Saving a consent without text in the platform's default language | `language` |

The public and the customer's signup refuse a signup that leaves out a required
consent the same way, in the visitor's language:

| Code | Status | When | `details` |
| --- | --- | --- | --- |
| `NEWSLETTER_CONSENT_REQUIRED` | 422 | `POST /api/v1/newsletter/subscribe` or `POST /api/v1/me/newsletter/subscribe` without a required consent's code (see *What a signup records*) | `missingConsentCodes` |

Until issue #626 each of these was `VALIDATION_FAILED` with an English
sentence, and the sending-provider and tag-in-use refusals carried the
`details.code` tokens `provider_not_configured` and `tag_in_use`, which are
gone. An automation whose steps are invalid is still refused on activation with
`422 VALIDATION_FAILED` (`details.code` `automation_invalid` and the list of
`issues`), and a sign-up naming an unknown sales channel with
`400 VALIDATION_FAILED`: both are about the request itself.

## Storefront

A reusable signup component (server action, tag-attachable), a double-opt-in
confirmation landing, an unsubscribe page (optional reason), and an account
panel showing subscription status + tags with subscribe/unsubscribe actions
(see [The customer account](#customer-account)).

The confirmation and unsubscribe links in e-mails lead to the API, which redirects to
the page in the shop of the subscriber's sales channel: its **Storefront URL**, else
`STOREFRONT_BASE_URL`. An unsubscribe link ends the subscription it was sent for. Once
that subscriber has been deleted, `POST /api/v1/newsletter/unsubscribe` answers
`ok: false`, and the page says that the link is no longer valid and points to the one in
the latest e-mail. The answer is the same whether or not the address signed up again.

**An unsubscribe link does not expire**, however old the e-mail is. It also ends a
subscription that the same address took up again after the e-mail was sent. The links are signed
with `NEWSLETTER_TOKEN_SECRET`: after that key is changed, the links in e-mails sent before
end nothing.

### One-click unsubscribe

The button of a mail program sends a `POST` to the address of the unsubscribe link, with
the token in the query string (`/api/v1/newsletter/unsubscribe?token=…`) and the form body
of RFC 8058. It needs no session, works on a channel closed to visitors too, and ends the
same subscription as the page behind the link. The answer is an empty `200`, also for a
repeated click and for any link that ends nothing: one that is not known, or whose
subscriber was deleted. Opening the address with `GET`
changes nothing: it leads to the page.

- **The e-mail has to be signed.** Mail programs show the button only for a message with a
  DKIM signature that covers both headers. The mail service you send through signs it;
  check there that `List-Unsubscribe` and `List-Unsubscribe-Post` are among the signed
  headers.
- **The API address has to start with `https`** (`PUBLIC_API_BASE_URL`). Otherwise the
  e-mail carries `List-Unsubscribe` alone, as the RFC asks.
- **Many clicks at once.** A mail provider sends the clicks of all its users from a few
  addresses, so this route has its own limit of 6000 requests a minute for one address.
- **While the module is off** the address answers `503 MODULE_DISABLED` with `Retry-After`,
  so the mail program does not report an unsubscribe that did not happen. No newsletter is
  sent in that time, and the link works again once the module is on.

**Consents on every signup.** Every first-party signup shows the consents of
the *Consents* screen that apply to the page's sales channel, with their text in
the page language (the platform's default language where a consent has no text
in it), one checkbox each, and sends the codes of the ticked ones with the page
language:

- **Registration** shows them under the form. Registration never waits on the
  newsletter: with no newsletter box ticked the account is created without a
  subscription. With some ticked, the browser asks for every required one too;
  if the form is sent anyway and the newsletter refuses the subscription, the
  account is still created and its home page says that no subscription was made.
- **The account's Newsletter page** shows them above *Subscribe*, the required
  ones required. A refusal comes back to the page with an error at each consent
  that was missing.
  The account menu of the storefront leads to this page while the module is on, and
  a customer who signs in from it comes back to it.
- **The reusable signup form** shows them under the e-mail field, the required
  ones required.
- **The contact form's newsletter opt-in** (`cms.ContactForm`) shows them in
  place of its own marketing label while the newsletter is on — none of them
  required, because the message is sent either way — and subscribes with the
  ticked codes. While the newsletter is off it keeps its own label and
  subscribes nobody.

The registration consent is no longer the `newsletter_consent` CMS block, and
the module no longer depends on the CMS: with the CMS switched off, the
newsletter stays on and registration and the account page still show its
consents. A `newsletter_consent` block an earlier version created stays in the
CMS, unused.

### Sign-up block in the Page Builder

The module declares the Page Builder block `newsletter.Signup` (palette section
*Forms*, label **Newsletter sign-up**), so an editor can put a sign-up form on
any CMS page:

| Option | Meaning |
| --- | --- |
| Heading, text | An optional heading (with its level) and rich text above the form. |
| E-mail label, placeholder, button label | The form's own texts. |
| Topics | Up to 12 checkboxes, each a label and a newsletter **tag**; the ticked ones are added to the subscriber as tags. In the admin the tag is chosen from the list of existing newsletter tags by name, and the block stores its code. A stored code the list does not hold stays selected; without the list (no `newsletter:read` permission, the module off) the code is typed as text. **Topics required** asks for at least one, and the topics heading then carries the same red asterisk as a required consent, with "required" read out to screen readers in the page's language. A topic whose tag code is not a valid code is not offered. |
| Subscriber attributes | Up to 10 of the newsletter's **custom fields**, shown after the e-mail field and before the topics. In the admin each is chosen from the existing custom fields, which also records its type and label. A yes/no field is a checkbox; a text, number or date field is the matching input (a text takes at most 500 characters). Each has an optional **label** (else the field's own label), a **placeholder** (not for a yes/no field) and a **Required** switch: a required checkbox must be ticked, any other required field filled in. |
| Consents | The consents the block shows, chosen from the *Consents* screen (with their type, and marked when inactive), in the order given. Every **required** consent that applies to the page and is not chosen is shown too, after the chosen ones, in the *Consents* screen's order — the settings say which. A block with none chosen shows the required ones. A chosen consent that is inactive or does not apply to the page's channel is not shown. Without `newsletter:read` the code is typed as text. |
| Footnote | Optional rich text under the consents, for example the controller's information notice. |
| Layout | Inline (field and button on one line) or boxed. |
| Button placement, field shape | **Beside the field** (default) or **Inside the field**: the e-mail field and the button share one box, **Rounded** (default) or a **Pill**. |
| Button | **Style**, **Fill** and **Size**, as in the form block. Left unset, the button keeps its own look. With a look chosen it follows the brand's buttons, their hover included, in both placements. |
| Topic columns | The topics as a grid of 1–4 columns; left empty, they flow in one wrapping row. |
| Hide the email label | Hides the e-mail field's label visually; it stays the field's label, so screen readers still read it. Use a placeholder so sighted visitors know what to type. |
| Label size, label weight | The e-mail label's, the attributes' labels' and the topics heading's size — **Default**, a type size or **Custom (px)**, per breakpoint — and weight. Left unset, today's 14 px semibold. |
| Topic size, topic weight | The same for the topics' checkbox labels; shown once the block has topics. |
| Consent and footnote size, consent and footnote in italics | The consents' and the footnote's size, per breakpoint, and both in italics — set on the block, so the consent texts and their translations stay as they are. Links keep their underline and the text colour. |
| Email field style | **Filled** (default, the white field) or **Outline**: no fill, a 1 px border, the text and the placeholder in the section's text colour, so the form reads on a dark background such as a footer. Applies to the box with the button inside it as well, and to the attributes' fields. |
| Messages | The texts shown after a sign-up: pending confirmation, subscribed, and the refusals (consent missing — shown at each consent concerned —, invalid e-mail, no topic chosen, service unavailable, *consents changed* — asking to reload when the newsletter names a consent the page does not show — and, with subscriber attributes, a required field missing). Each message left empty, or left as the English text a new block starts with, is shown in the page's language from the shop's own translations; a text of your own is shown as written. |

**Consents of a block saved before.** A block saved before consents existed
chose none, so it shows the required consents — after installation or upgrade,
the platform's `newsletter_marketing` consent (see *Not yet reviewed* above).
Its own former **consent label** is kept but no longer shown; its settings show
it read-only with **Create a consent from this text**, which opens a new consent
on the *Consents* screen with that text, for the operator to review and save.

Every text is translatable with the Page Builder's **Translate** action. At
the top level of a page the block also carries the section settings (anchor,
colour scheme, background, spacing, width).

**How a sign-up travels.** The block is a plain HTML form that posts to the
storefront's own handler, `POST /newsletter/subscribe`
(`storefront/app/newsletter/subscribe/route.ts`), so it works without
JavaScript. The handler:

- answers `404` while the newsletter module is not present;
- checks the e-mail with the same rule as the backend, keeps at most 12 topic
  codes matching `^[a-z0-9_-]{1,64}$` and drops the rest, keeps at most 32
  consent codes matching `^[a-z][a-z0-9_]{0,63}$`, and accepts only a
  same-origin path as `returnTo` (anything else returns to `/`). It checks no
  consent itself: which consents apply and which are required is the
  newsletter's;
- reads the subscriber attributes the block describes (at most 10), turns each
  value into its type — a ticked box is `true`, an unticked one `false`, a
  number when it is one, a date when it is `YYYY-MM-DD`, a text trimmed to at
  most 500 characters — and refuses the sign-up with `reason=fields` when a
  required one is missing;
- subscribes through the existing `POST /api/v1/newsletter/subscribe` in the
  request's sales channel, with the ticked topics as `tags`, the attributes as
  `customFields`, the ticked consents as `consents`, the page language as
  `language` and `source: 'cms-block'`;
- without JavaScript, redirects (`303`) back to the page with
  `?newsletter=pending|active|error&reason=consent|email|topics|fields|unavailable`
  and the section's anchor as the fragment, where the block shows the
  matching message. A refusal for missing consents also carries
  `missing=<codes>` and `nlBlock=<the block's id>`, so only that block marks
  the checkboxes of those consents (another sign-up block on the page shows
  nothing);
- with JavaScript, the block checks the e-mail and that every required consent
  is ticked before sending — an unticked one gets the *consent missing* message
  at its checkbox and the focus, and the typed values stay. It posts with
  `Accept: application/json` and gets `{status: 'pending' | 'active'}` (200),
  `{error: 'consent', missingConsents: […]}` (422) or `{error: …}` (400); the
  message appears in place and the typed address is kept.

Whether the answer is `pending` or `active` follows the channel's opt-in mode.
The subscription is recorded as any other — the ticked consents with source
*Page signup block* (see *What a signup records*) — and the
`newsletter_subscriber.subscribe` audit entry carries `source: 'cms-block'`, so these
sign-ups can be told apart from the others, and a topic code that matches no
existing tag is ignored — no tag is created from the storefront. The module
checks each attribute value again against its own custom-field definitions and
keeps only the values whose type matches (see *Tags & custom fields*).

**A row of topic checkboxes.** To offer topics as a row of checkboxes — for
example in a page footer — create the tags first (**Newsletter → Tags & Fields**), then
in the block add one topic per tag, give it the visitor-facing label and pick
its tag. Leave **Topic columns** empty for one wrapping row, or set 2–4 for a
grid; switch on **Topics required** if a sign-up without a topic should be
refused.

While the module is switched off, the block is not offered in the palette, a
stored one renders nothing, and the handler answers `404`.

`newsletter.Signup` is the platform's own newsletter. The CMS module keeps a
separate **Newsletter signup** form, `cms.NewsletterSignup`, which posts to any
external endpoint for a newsletter service outside the platform.

## In the audit log

Subscribing, resubscribing, confirming, unsubscribing, a bounce or complaint
suppression, deactivating and deleting a subscriber are each an entry in the platform-wide
audit log. That log is read by everybody holding `audit_log:read` whatever they
may see, so an entry names the subscriber by id and holds no e-mail address and
no free text: the status, the source, a suppression's reason code, and whether an
unsubscribe gave a reason (`hasReason`). For consents it holds codes and counts
only: a subscribe or resubscribe adds the consent source and the granted codes
(`consentSource`, `consentCodes`), the sales channel they were recorded for
(`consentSalesChannelId`) and, when the subscriber's language changed, the new and
the earlier language code (`language`, `previousLanguage`), an unsubscribe the number of records it
withdrew (`withdrawnConsentCount`), a delete the number of records deleted with
the subscriber (`consentRecordCount`) — never a consent's text or its language.
A form's signup under double opt-in is marked `awaitingConfirmation`: its codes
are what was asked, and its confirmation names the codes that were recorded.
Linking a subscriber to a customer account is `newsletter_subscriber.link_account`;
it says that the owner changed, not to whom. A subscribe or an unsubscribe that a
customer makes on a subscriber still to be linked to their account is marked
`byAddressHolder`.
Deleting the subscribers of an anonymised customer account is one entry,
`newsletter_subscriber.erase_for_account`, filed under the account with the
numbers of subscribers and records deleted. Both that entry and a
`newsletter_subscriber.delete` say what the archive of e-mail consents answered:
how many consents were kept (`archived`), had been kept already (`alreadyArchived`)
or were not kept (`notArchived`), why not (`reason`: `no_encryption_key` or
`encryption_key_unusable`), and how many notices were queued (`notices`). The address is on the subscriber, the
reason on the subscriber and its suppression. Entries recorded before this change
keep what they were written with.

The entries are recorded under these actions. Entries recorded before issue
#1843 keep the earlier names, so a search, a report or a filter over both periods
must ask for both.

| Action | Before issue #1843 |
| --- | --- |
| `newsletter_subscriber.subscribe` | `newsletter_subscribe` |
| `newsletter_subscriber.resubscribe` | `newsletter_resubscribe` |
| `newsletter_subscriber.confirm` | `newsletter_confirm` |
| `newsletter_subscriber.unsubscribe` | `newsletter_unsubscribe` |
| `newsletter_subscriber.deactivate` | `newsletter_deactivate` |
| `newsletter_subscriber.delete` | `newsletter_delete` |
| `newsletter_suppression.bounce` | `newsletter_bounce` |
| `newsletter_suppression.complaint` | `newsletter_complaint` |

A bounce or a complaint is recorded as `newsletter_suppression.*` whether the
entry names the address's subscriber or, for an address with no subscriber, its
suppression row.

Adding, changing, moving and deleting a consent are recorded as
`newsletter_consent_definition.create`, `.update`, `.move` and `.delete`. The
entry holds the code, the type, the required and active flags, the sales channel
ids, the position, the languages that have text and, for a change, the names of
the changed fields — `texts.pl-PL` when the Polish text changed. It never holds
the text itself.

Every operator change to a tag, a custom field, an e-mail block, a campaign or an
automation is one entry, which names the operator. A refused change records
nothing. A change also lists the names of the fields it changed
(`changedFields`). No entry holds a name, a label, a description, a subject or
e-mail content.

| Record | Actions | The entry holds |
| --- | --- | --- |
| Tag | `newsletter_tag.create`, `.update`, `.delete` | the code |
| Custom field | `newsletter_custom_field.create`, `.update`, `.delete` | the key and the type |
| E-mail block | `newsletter_email_block.create`, `.update`, `.delete` | the code, the active and system flags, the version |
| Campaign | `newsletter_campaign.create`, `.update`, `.send`, `.cancel` | the status, the target type and tag ids, the sales channel id, the language, whether each audience filter is on, whether tracking is on, the scheduled time, the version |
| Campaign group | `newsletter_campaign.set_group` | the number of members before and after |
| Automation | `newsletter_automation.create`, `.update`, `.activate`, `.pause` | the status, the trigger type and tag ids, the sales channel id, the language, the re-entry policy, the number of steps, the version |

`newsletter_campaign.send` is recorded when a campaign is handed to the send
queue, to go now or at its scheduled time. Entries recorded before this change
keep what they were written with, which may include a name or a label.

## Hookable actions {#hookable-actions}

Another module, such as a deployment's overlay module or an installed package,
can take part in a subscription through a command hook. A typical use is giving
a discount code to a new subscriber. Register the hook against the ref in
`NEWSLETTER_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) and list
`newsletter` in your manifest `dependencies`. A `beforeCommit` hook runs inside
the write's transaction. It sees the uncommitted subscriber, may write its own
tables or run a Command through `ctx.run`, and may refuse the write with a code
of its own. A refusal rolls the whole write back: no subscriber, no tags, no
audit entry and no confirmation e-mail. An `afterCommit` handler is delivered
through the platform's outbox after the write commits, at least once. When the
subscriber belongs to a customer, the handler runs in a context pinned to that
customer's Organization. Otherwise it runs in the system scope of the outbox
drain. How hooks run, are ordered and are refused is
described on the *Command Bus* architecture page.

| Action | Ref | Runs when |
| --- | --- | --- |
| `newsletter_subscriber.subscribe` | `NEWSLETTER_HOOKABLE_ACTIONS.subscribe` | An address with no subscriber signs up: `POST /api/v1/newsletter/subscribe` (also the Page Builder block), the customer account's newsletter page, or an operator adding a subscriber |
| `newsletter_subscriber.resubscribe` | `NEWSLETTER_HOOKABLE_ACTIONS.resubscribe` | An address that already has a subscriber signs up again, through the same entry points |
| `newsletter_subscriber.confirm` | `NEWSLETTER_HOOKABLE_ACTIONS.confirm` | The double opt-in link is followed: a `pending` subscriber becomes `active`, or the newer signup of an `active` one is applied |

All three offer both phases. The hook and the outbox row get the same data, and
it contains ids and codes only: `subscriberId`, `status` (after the write),
`previousStatus` (`null` for a new subscriber), `salesChannelId`,
`customerAccountId`, `organizationId` and the subscriber's `tagIds`. They never
get the e-mail address, a confirmation or unsubscribe token, the source or a
custom-field value. A hook that needs more reads the subscriber on `ctx.em`. In
practice:

- under double opt-in, `subscribe` ends `pending` and `confirm` follows when the
  link is opened. A form's signup adds its tags when it is confirmed, so its
  `tagIds` are in the data of `confirm`. Under single opt-in, `subscribe` ends `active` and no
  confirmation follows. To act once per newly active subscriber, act when
  `status` is `active` and `previousStatus` is not;
- a re-submitted sign-up of a subscriber who is already active runs
  `resubscribe` with `previousStatus` equal to `status`. Under double opt-in a
  public signup changes nothing yet, so its `tagIds` are those from before; when
  the link is followed, `confirm` runs with both statuses `active`;
- opening a confirmation link a second time, or a link of a signup that no longer
  waits, runs no hook.

No caller passes extension input (`extensions`) to these writes yet. Unsubscribing,
bounce and complaint suppression, deactivation and deletion are not hookable.

## Events {#events}

After a write has committed, the module emits an event on the platform's event
bus. The names are in `NEWSLETTER_EVENTS` from `@endora-commerce/contracts`:

| Event | Emitted when | Payload |
| --- | --- | --- |
| `newsletter.subscribed.v1` | An address signs up, for the first time or again. Under double opt-in a new address is announced here with the status `pending`; a signup by an address that is subscribed already is announced when its link is followed | `subscriberId`, `email`, `status` |
| `newsletter.subscriber_confirmed.v1` | A `pending` subscriber follows the double opt-in link and becomes `active`. A link opened again, or one of a signup that no longer waits, emits nothing | `subscriberId`, `email`, `salesChannelId` (`null` when the subscriber has none) |
| `newsletter.unsubscribed.v1` | A subscriber unsubscribes | `subscriberId`, `email`, `reason` (or `null`) |

To react to everybody who is now subscribed, listen for `subscribed` with the
`status` `active` **and** for `subscriber_confirmed`. An active subscriber who
signs up again is announced by `subscribed` again, so the handler must accept
the same subscriber more than once.

The events are delivered within the process and are not kept: one is lost when
the process stops at that moment. For work that must not be lost, use the
`afterCommit` phase of a [hookable action](#hookable-actions).

## Schema

Migration `20260629T200954_newsletter_init.ts` creates `newsletter_subscribers`,
`newsletter_tags`, `newsletter_subscriber_tags`, `newsletter_custom_fields`,
`newsletter_suppressions`, `newsletter_email_blocks`(+ channel bridge),
`newsletter_campaigns`(+ group bridge), `newsletter_send_records`,
`newsletter_engagement_events`, `newsletter_automations`, and
`newsletter_automation_runs`. The sender, the send rate and the opt-in mode
live in the **Settings** module, and the SMTP connection in the **Credentials**
module (no bespoke credential table).

Migration `20261202T143450_newsletter_consents.ts` creates
`newsletter_consent_definitions`, its sales-channel bridge
`sales_channel_newsletter_consent_definitions` and
`newsletter_subscriber_consents`, and adds the `newsletter_marketing` consent.

## When organizations are merged {#when-organizations-are-merged}

Subscribers linked to the duplicate are linked to the organization that stays; their
subscription status does not change. See *Merging duplicate organizations* in the Organizations
documentation.

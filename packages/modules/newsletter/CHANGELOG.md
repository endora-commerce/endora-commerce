# @endora-commerce/mod-newsletter

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/cms-components@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/mod-customer-accounts@0.118.1
  - @endora-commerce/page-builder-admin@0.118.1
  - @endora-commerce/page-builder-core@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- d8b2d73: New event `newsletter.subscriber_confirmed.v1`: a double opt-in subscriber followed the link and is now active (#1898). The payload has `subscriberId`, `email` and `salesChannelId`. It is emitted once, after the confirmation has committed; a link opened again emits nothing. `newsletter.subscribed.v1` is unchanged, so "is now subscribed" is that event with the status `active`, or this one.
- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 6c75fd3: The newsletter subscribers CSV export starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. A program that reads the file finds the mark before the first column's name, and must read it as UTF-8 with a byte order mark (#3046).
- 73880cd: The dialog that removes a member on the organization's page asks whether the member's newsletter subscription should end too, as the one that deletes a customer does (#3115). The new `newsletterAccountSubscriptionPort` answers an account's running subscription and the link that ends it.
- 38e8f02: The confirmation e-mail of a newsletter sign-up is sent by the worker, through the new `newsletter.confirmation` queue (#3155). When the mail server does not take it, the worker tries again for about half an hour with the same link, which counts once against the address's limit. An e-mail the server refuses for good is not tried again. A sign-up that was confirmed, ended or replaced meanwhile is sent nothing. Without Redis the API sends the e-mail once, as before.
- 31be10b: A subscriber belongs to the customer account that has verified its address, whichever way it signed up. It is linked at the signup, when the customer verifies the address, or by the daily maintenance check. Under double opt-in the consents, tags and custom fields of a form's signup are recorded when its link is followed. A customer manages the subscription on the account page after verifying the address, and can end one that still goes to an address the account used before. The dialog that deletes a customer also asks, not preselected, about a subscription that has only the customer's address, through the new `GET /api/v1/admin/newsletter/accounts/:customerAccountId/subscriptions`.
- 5a82c0c: Campaign and automation e-mails carry `List-Unsubscribe-Post` beside `List-Unsubscribe`, so a mail program can offer its own button that unsubscribes with one click (RFC 8058). `POST /api/v1/newsletter/unsubscribe?token=…` takes the form body the RFC describes, needs no session and answers an empty `200`. Mail programs show the button only for an e-mail whose DKIM signature covers both headers; the mail service that sends it signs it.
- f7d0588: **Breaking.** Creating or changing a newsletter campaign with a `salesChannelId` the platform does not have is refused with `422 VALIDATION_FAILED` and `details` of `[{ path: 'salesChannelId', issue: 'unknown_channel' }]`; before, any id was stored. Send the id of an existing sales channel, or none. The new channel filter without a sales channel is refused the same way, with the issue `required`. `null` takes the channel off a campaign.

  **Breaking.** A campaign no longer goes to subscribers whose active marketing consents were all given in other sales channels than its own (the default channel for a campaign without one). This holds for existing and scheduled campaigns too. Subscribers with no marketing consent recorded, or with one whose channel is not known, still get it.

  A campaign can be narrowed to the subscribers who gave their marketing consent in its sales channel (`audienceByChannel`) and to those whose language is the campaign's (`audienceByLanguage`). Both are off by default. The editor shows how many subscribers the campaign reaches and how many are left out, and why (`audienceLeftOut`). `POST /api/v1/admin/newsletter/campaigns/audience-estimate` counts an audience before it is saved.

  A filtered campaign is refused with `422 NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY` when nobody passes, and with `422 NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE` when its channel was deleted or is switched off: when it is sent or scheduled, and when a scheduled one is changed. A failed campaign says why on its page (`failureReason`).

  A public sign-up form sets a subscriber's language when none is known, and changes a known one only once the confirmation link is followed; under single opt-in there is no such link, and it stays. A signed-in customer changes it as before.

- f7b5faf: A newsletter consent record keeps the sales channel it was given in, and a subscriber keeps a language. Both come from the sign-up, or from `salesChannelId` and the new `language` of `POST /api/v1/admin/newsletter/subscribers`; a sales channel or a language the platform does not have is refused with `422`. The same consent text given in another sales channel is recorded as a consent of its own. The subscriber's page and the API show both, and in the CSV export `consents` has `salesChannelId` and a last column `language` is new. Consents and subscribers from before the upgrade keep both unknown. Who receives a campaign does not change.
- a7fa278: The worker queues the steps of an automation again when their jobs were lost, for example after Redis lost its data (#3185). It looks every ten minutes, through the new `newsletter.automation.resume` queue. _Activate_ leaves the queueing of the waiting subscribers to the same worker, so it no longer depends on how many there are, or on the queue being reachable. An update whose steps have no ids keeps the id of a step that only moved. A step more than seven days late is not sent: the run ends as `expired`, and the automation's page counts the runs by how they stand. A suppressed address gets no further step. _Activate_ on a paused automation says beforehand how many subscribers get their next message at once.
- 40c6236: The pages after confirming or leaving the newsletter open in the shop of the subscriber's sales channel (its _Storefront URL_, else `STOREFRONT_BASE_URL`). They opened on `STOREFRONT_BASE_URL` whatever the channel. For a channel that was deleted they open in the default channel's shop.
- 93983c2: Links to products and categories in campaigns and automations open the page of their sales channel, in their language, and of the default channel when they have none. `NewsletterContentService.render` is asynchronous and takes `salesChannelId`. The links are looked up once a minute for a mailing and not for every recipient; `renderPreview` always looks them up.
- 69274a5: A campaign checks each recipient again right before the e-mail is sent (#3436). A subscriber who left the newsletter, was deleted or whose address was suppressed since the campaign began gets nothing, and the send record ends as `skipped`. The campaign's statistics count them; they are no failure.
- da2268d: A subscriber's page in the admin panel names the customer account the subscriber belongs to, and says when another account has verified the address and the subscription is still to go to it, with a link to that account (#3511). The audit entry of a subscribe or an unsubscribe that this customer makes until then is marked `byAddressHolder`.
- 86a2863: **Breaking.** A newsletter automation no longer writes to subscribers whose active marketing consents were all given in other sales channels than its own: the rule of the campaigns. They do not enter it, and the consent is asked for again before each e-mail, so the run of a subscriber already inside ends there and counts as `cancelled`. An automation without a sales channel goes by the default one; in a shop with more than one active channel it holds the e-mails to the subscribers of the others until a channel is chosen. An e-mail held for seven days is not sent: that run ends as `expired`, and under the re-entry policy `once` the subscriber does not enter the automation again. Choose a channel for such automations within seven days of the upgrade. Subscribers with no marketing consent recorded, or with one whose channel is not known, still get the e-mails.

  **Breaking.** Creating or changing an automation with a `salesChannelId` the platform does not have is refused with `422 VALIDATION_FAILED` and `details` of `[{ path: 'salesChannelId', issue: 'unknown_channel' }]`; before, any id was stored. Send the id of an existing sales channel, or none. `null` takes the channel off an automation.

  An active subscriber who signs up in the automation's sales channel for the first time newly matches it, unless they were in it before. The automation builder has a field for the sales channel in a shop with more than one, and the list says which automations have none. The list of automations carries `salesChannelId`; `SalesChannelOption` and `useSalesChannelOptions` can say which channel is the default (`systemDefault`).

- da84fb8: _Insert block_ in the e-mail editor of campaigns, automations and e-mail blocks lists the active e-mail blocks of the newsletter, and the canvas and the preview draw the chosen one (#3711). With no active block it is not offered.
- d8246b9: Issue #3755 — a deleted subscriber's consents are kept as proof. Whether an operator deletes the
  subscriber or the customer account it belonged to is anonymised, each of its consent records is kept in
  `customer_accounts`' archive of e-mail consents, in the same transaction as the deletion: the wording as
  shown, when and where it was given, the double opt-in confirmation, how it ended, the last newsletter
  e-mail and the address, encrypted. The address then gets one new transactional e-mail,
  `newsletter_erasure_notice` (English and Polish): it is off the list, no marketing e-mail follows, and a
  record of the consent is kept in a separate archive until the date the archive stored, seen only by
  authorised staff. It goes out although the address is suppressed for newsletters, but not to a
  hard-bounced address, not for an unconfirmed sign-up, and not when no proof was kept. Once it is sent
  or given up, its address is removed from the new `newsletter_erasure_notices` table and from its
  delivery records. Without a usable `SETTINGS_SECRET_ENCRYPTION_KEY` the subscriber is still deleted,
  nothing is kept, and the audit entry says how many consents were not kept and why. The delete dialog
  says beforehand, for the subscriber, whether anything is kept and whether the address gets the e-mail
  (`GET /api/v1/admin/newsletter/subscribers/:id/deletion-proof`). A notice goes out at most once: it is
  claimed before it is handed to the mail server, and one whose attempt stopped after that is not sent
  again. The daily erasure pass goes on past an account it cannot erase, and tries it again the next day.
  The audit
  entries `newsletter_subscriber.delete` and `newsletter_subscriber.erase_for_account` gain `archived`,
  `alreadyArchived`, `notArchived`, `reason` and `notices`. The manifest declares a `refuses-without` edge
  on `customer_accounts`' `consentProofArchivePort`, and `@endora-commerce/mod-customer-accounts` is a new peer
  dependency, for the port's type.

  **Upgrading:** subscribers deleted before this version have no proof; their consent records were
  deleted with them.

  Polish: Usunięty subskrybent zostawia dowód swoich zgód w archiwum zgód e-mailowych, a jego adres dostaje
  jedną wiadomość o usunięciu z listy i o tym, do kiedy zapis zgody jest przechowywany. **Aktualizacja:**
  subskrybenci usunięci przed tą wersją nie mają dowodu; ich rekordy zgód zostały usunięte razem z nimi.

### Patch Changes

- eb0726c: Daily newsletter maintenance clears proposals only after their recorded confirmation-link expiry, keeps pending signups and their IDs, and leaves proposals without a stored expiry untouched. It removes confirmation-send timestamps aged 24 hours or more.
- 52fc862: The unsubscribe link of a newsletter e-mail ends the subscription also when it is opened in the browser of a customer who is signed in with an account that does not own the subscriber. Until now the shop confirmed the unsubscribe and the subscription went on. The confirmation link answered in the same case that it is no longer valid, and opens and clicks were not counted; both are put right too. An unsubscribe link of a subscriber that was deleted answers `ok: false` instead of a success, and the storefront's page says that it is no longer valid and points to the link in the latest e-mail.
- 1daf041: The unsubscribe link in newsletter e-mails, and the one-click unsubscribe of mail programs that uses it, no longer expires after a year. This holds for e-mails sent before the upgrade too.
- aff9a62: The account menu of the storefront leads to the customer's newsletter page while the module is on, and a customer who signs in from that page comes back to it.
- cc92d64: The campaign and automation editors name a variable written without `var`, such as `{{subscriber.email}}`, which the e-mail would show as it stands (#3179).
- f29b724: _Activate_ on a newsletter automation answers at once while Redis is away. It does not wait for the queue any more (#3185).
- 37555fc: A customer's page in the panel, and the question before the customer is deleted, show the newsletter
  subscription of an address the customer has verified at once, also while the subscription still names
  the account that had the address before.
- acf4486: A newsletter subscriber follows its address (#3413). When another customer account has verified the address of a subscriber, the subscriber goes to that account, with its status, tags and consent records unchanged and an audit entry that says `fromAnotherAccount`. The account that had the address before can no longer end the subscription, and deleting or anonymising it leaves the subscriber alone.
- cf6e4e5: One worker at a time sends a campaign's e-mail to a recipient, only that worker writes the result, and a finished send record is neither sent nor written again. A recipient whose worker stopped gets the e-mail from a later job, once 15 minutes have passed. A campaign whose planning was interrupted queues the recipients it had already claimed when the plan runs again, so it no longer stays in _Sending_. An e-mail that could not be prepared in any attempt is marked failed with the reason, so its campaign ends. The migration adds two empty columns, `claim_token` and `claimed_until`, to `newsletter_send_records`.
- 1e2f3f6: An automation no longer skips an e-mail when an error comes before it is sent (#3501). The step is tried again, by one worker at a time, and the subscriber moves on when the e-mail was sent or has failed for the last time. An e-mail given up is marked failed with the reason, and the log names it.
- 4196b7b: A cancelled newsletter campaign is no longer sent at its scheduled time, and one that is scheduled again goes out once, at the new time. Campaigns scheduled before the upgrade are sent as planned.

  `POST /api/v1/admin/newsletter/campaigns/:id/send` refuses a campaign that is neither a draft nor scheduled with `422 NEWSLETTER_CAMPAIGN_NOT_SENDABLE`. A campaign whose job was lost is queued again within ten minutes; one that is more than 24 hours late by then ends as `failed`.

- e266b6b: A newsletter campaign no longer stays `sending` for good when its plan failed for the last time after it had reserved recipients, or when the queue lost the jobs of the recipients who still wait: it is planned again within ten minutes, and nobody gets the e-mail twice. If that does not succeed within 24 hours, the recipients still waiting are marked failed and the campaign ends.
- 474bb84: Shorter admin field hints: every English `…Hint` text is now at most 80 characters, and its Polish counterpart is shortened to match. The keys and their interpolation placeholders are unchanged; the longer explanations remain on the modules' documentation pages (#3583).
- f430163: _Preview email_ of a campaign, an automation step and an e-mail block shows the footer as the sent e-mail has it (#3736).
- fd55519: A stored campaign in English (United States) opens with its content (#3829). It opened on an empty canvas, and a block added there and saved replaced the content. Nothing of a campaign can be edited, saved or sent before it has been read, and a failed read offers **Retry**.
- 6a1e40f: The module declares that it keeps customers' personal data while it is switched off, so the switch-off confirmation on **Platform → Modules** says that the data of customers who delete their account stays until the module is switched on again. Its guide now points to the one statement of that rule, _Personal data in a switched-off module_ in the _Module lifecycle_ guide.
- 4986978: Links and tokens are not kept in the delivery log: the invitation e-mail no longer passes its link as metadata, and the password-reset and newsletter confirmation e-mails are named by a digest.
- 0c1d607: The Settings and newsletter screens no longer offer a read-only admin role controls the server
  refuses (issue #3238).

  - Settings: without `settings:write` the Settings tab says once that the settings can be viewed and
    not changed, and every row is locked, even where the role holds the owning module's write code.
    Nothing is staged, so no save bar appears and leaving asks nothing. A locked text field is
    read-only rather than disabled, so it stays focusable and readable. A locked image or asset
    setting offers no upload, picker or remove, and a file dropped on it is not uploaded. The Groups
    tab offers no New group, rename or delete.
  - Newsletter: without `newsletter:write` a campaign and an automation open with a read-only notice
    and a read-only e-mail canvas, so the editor is never counted as changed and leaving asks
    nothing. A saved campaign links to its statistics on `newsletter:read`. The e-mail blocks list
    offers View, which opens a block read-only, in place of Edit and Delete.

- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [611d440]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [5beb1b7]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
- Updated dependencies [1a235b2]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [33cb9fd]
- Updated dependencies [acce14b]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [d6d518d]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [d8eb5d2]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [d8e42da]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [185593d]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [88c9803]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [cc92d64]
- Updated dependencies [cc92d64]
- Updated dependencies [cc92d64]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [36b6296]
- Updated dependencies [36b6296]
- Updated dependencies [36b6296]
- Updated dependencies [36b6296]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [68482aa]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies
- Updated dependencies [93983c2]
- Updated dependencies [93983c2]
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
- Updated dependencies [2515c60]
- Updated dependencies [485b5cb]
- Updated dependencies [3fbd7d0]
- Updated dependencies [5dc86af]
- Updated dependencies [3bd8666]
- Updated dependencies [57bfb3d]
- Updated dependencies [a4b5bfe]
- Updated dependencies [cbf8f61]
- Updated dependencies [b804746]
- Updated dependencies [02ea9ae]
- Updated dependencies [65a48a9]
- Updated dependencies [179b5a8]
- Updated dependencies [dff033e]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [20afdcc]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [4c01712]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [0f01448]
- Updated dependencies [a3e3b4d]
- Updated dependencies [442f3fd]
- Updated dependencies [ae21e58]
- Updated dependencies [da2268d]
- Updated dependencies [9af5841]
- Updated dependencies [1db1070]
- Updated dependencies [4196b7b]
- Updated dependencies [00f2d65]
- Updated dependencies [c3f2714]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [711c615]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [1db4c9b]
- Updated dependencies [1db4c9b]
- Updated dependencies [32ea4ec]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [88e2273]
- Updated dependencies [d9337f5]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [b756dc9]
- Updated dependencies [fa139d3]
- Updated dependencies [da84fb8]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f430163]
- Updated dependencies [f430163]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [25bd7b2]
- Updated dependencies [ef69b26]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [7a8df9d]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
- Updated dependencies [fd55519]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [26f2f4d]
- Updated dependencies [b8adcac]
- Updated dependencies [3e7d693]
- Updated dependencies [fc43ef6]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [dd161dd]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
- Updated dependencies [7069578]
- Updated dependencies [7069578]
- Updated dependencies [7069578]
- Updated dependencies [e72f6ed]
- Updated dependencies [f4d4643]
- Updated dependencies [59253be]
- Updated dependencies [ef8991f]
- Updated dependencies [6052e83]
- Updated dependencies [dd308c9]
- Updated dependencies [705d295]
- Updated dependencies [8f93222]
- Updated dependencies [850941a]
- Updated dependencies [974f6fd]
- Updated dependencies [2e3eea7]
- Updated dependencies [850941a]
- Updated dependencies [39685e7]
- Updated dependencies [ef03383]
- Updated dependencies [1ec84f0]
- Updated dependencies [53de46f]
- Updated dependencies [180a4cd]
- Updated dependencies [c237dff]
- Updated dependencies [d95825c]
- Updated dependencies [e4a91f0]
- Updated dependencies [3728817]
- Updated dependencies [0612654]
- Updated dependencies [563a5a6]
- Updated dependencies [5575762]
- Updated dependencies [5a41cdd]
- Updated dependencies [bfbcb1f]
- Updated dependencies [94684fb]
- Updated dependencies [6356ab7]
- Updated dependencies [760094a]
- Updated dependencies [343da23]
- Updated dependencies [fe32fc9]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [c99c368]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [5dcdbf8]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [a948973]
- Updated dependencies [b617ea2]
- Updated dependencies [b29438e]
- Updated dependencies [38a4e8b]
- Updated dependencies [71d789a]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/admin-kit@0.118.0
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0
  - @endora-commerce/mod-customer-accounts@0.118.0
  - @endora-commerce/cms-components@0.118.0
  - @endora-commerce/page-builder-admin@0.118.0
  - @endora-commerce/page-builder-core@0.118.0
  - @endora-commerce/email-components@0.118.0

## 0.117.0

### Minor Changes

- 1e0ebbf: The dialog that deletes a customer asks whether the newsletter should stop too. The question appears when the Newsletter module is on, the account owns an active or pending subscription, and the operator holds `newsletter:read` and `newsletter:write`; it is preselected. The unsubscribe is the ordinary one: audited, the consent records are kept, and no e-mail is sent. If the account is deleted and the unsubscribe fails, the dialog says so and offers to try again. Restoring the account does not subscribe the customer again.

  - A new admin zone, `customer.delete.choices`, lets any module ask such a question. It hands a contribution `{ customerId, saveSession }`, the dialog's own save session: a staged choice is written after the deletion, and not at all when the deletion is refused.
  - `AdminZone` takes an optional `onSettled`, called once every visible contribution has rendered or failed, with the modules that failed. The dialog waits for it, so confirming early never skips a question.
  - `GET /api/v1/admin/newsletter/subscribers` and its export take `customerAccountId`, the subscriptions that account owns.
  - `DELETE /api/v1/admin/customers/:id` is unchanged: a call to it changes no subscription.

- eb1d53d: Newsletter e-mails carry the shop's e-mail logo and accent colour on every installation. An instance made with `endora new instance` sent them without the logo and in the default colour, because only this repository's own composition handed the module the branding. A composition that contributes `newsletterEmailBranding` keeps its own branding (#3112).
- ccd56b9: A paused automation holds the subscribers already in it. No step is sent while it is paused; after _Activate_ each goes on from the step they waited for, at once when it fell due during the pause, else at its original time. The wait after a late e-mail counts from the moment it was sent, and no step is sent twice.

  Every automation step has an `id`, and an edit of a paused automation keeps the waiting subscribers at their step: a step added before it is not sent to them, a removed one is replaced by the step that took its place. A migration gives the steps of the stored automations their ids and records on `newsletter_send_records` which step was sent (`step_id`). The builder and the list of automations say what a pause does.

  The automation step worker follows `newsletter.rate_limit_per_second`, as the campaign send worker does.

- 64c25f8: A campaign and an automation step hold the reusable e-mail blocks embedded in them with _Insert block_, in the preview and in what is sent; until now an embedded block was left out. An e-mail whose content holds no unsubscribe link gets a line with one at its end, in Polish for a Polish campaign or automation and in English otherwise. `RenderInput` gains the optional `language`.
- 9e4b05e: Under double opt-in, the public newsletter sign-up answers `pending`: a confirmation was sent. An address that unsubscribed is asked to confirm and becomes active with the link. An address that is subscribed keeps its status, tags and consents until the link is followed, which adds the tags of the sign-up, records each consent whose text has changed and emits `newsletter.subscribed.v1`.

  One address is sent at most five confirmation e-mails in 24 hours, not counting those of an operator's entries. An address that bounced or complained is sent none and keeps its status. A confirmation link belongs to one sign-up, so a link sent before an unsubscribe answers that it is no longer valid. The `newsletter_subscriber.confirm` action also runs for an active subscriber, with `previousStatus` equal to `status`.

- f5f0cf3: The e-mail that asks to confirm a newsletter sign-up goes out in the language of the page the visitor signed up on, otherwise in the default language of the sales channel; before, it was always in English. It is a transactional e-mail now (_Newsletter sign-up confirmation_), with the shop's layout, and can be reworded per sales channel and language. The page its link opens is in the same language.

### Patch Changes

- a0e2094: On a sales channel closed to anonymous visitors, a signed-in customer now sees the consents in every sign-up form of the reference storefront and can sign up (issue #3178): the Page Builder block, the footer and the newsletter page of the account.
- 836f7f8: Opening an e-mail template, an e-mail block, a newsletter campaign or automation, or a document template and changing nothing no longer shows unsaved changes. The canvas fills in some blocks while it loads, such as the logo's address, a table's rows or an image's library address, and that is no longer taken for an edit. An edited field and a removed block are still noticed. `EmailEditorPane` from `@endora-commerce/page-builder-admin/email` takes an optional `onLoadNormalized`, which receives the document the canvas completes while it loads; without it that document reaches `onChange` as before. `useLoadCompletionFilter` and `ignoreLoadCompletion` from `@endora-commerce/page-builder-admin` do the same for a screen that mounts the canvas itself: it hands Puck the config through the filter's `wrapConfig`, which tells a block completed on load from one changed by an edit.
- 9c8620b: Newsletter default footers use subscription wording in the message language in preview, campaign sends, and automation sends.
- 451f7a1: - While the platform's own consent is _Not yet reviewed_, its privacy policy link leads to the address set for the channel (`customer_accounts.consent_privacy_policy_url`); a channel without one gets the words without a link. A consent is recorded as it was shown.
  - The page an unsubscribe link opens is in the language of the e-mail, when the subscriber's channel has it.
  - The test of the sending provider answers `{ ok: false, reason: 'not_configured' }` when no usable e-mail credential is chosen, and the screen says so.
  - The variable picker no longer offers _Web view URL_, which was never set.
- 3de5d4e: A campaign's open rate shows real opens. Until now every recipient counted as having opened the e-mail, also where sending had failed, so the rate was 100 % or more without a single open. An e-mail counts as opened when it was sent and then opened or clicked, also in campaigns sent before this release. The open rate and the click rate can no longer be above 100 %, and the time of the first open is stored.
- c68c24c: Documentation: look the address up in the newsletter before a customer is anonymised, and when to delete the subscriber found there.
- 3e0f25c: _Export CSV_ on the newsletter's subscriber list downloads the file also when the admin and the API have different addresses.
- Updated dependencies [52ff837]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [334a426]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [f4367cd]
- Updated dependencies [a0e2094]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [836f7f8]
- Updated dependencies [3ec0362]
- Updated dependencies [54e30a6]
- Updated dependencies [54e30a6]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [789e861]
- Updated dependencies [bd1a4d3]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [6916ca9]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [3aa2bd8]
- Updated dependencies [8221ec4]
- Updated dependencies [32a4c01]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/cms-components@0.117.0
  - @endora-commerce/page-builder-admin@0.117.0
  - @endora-commerce/page-builder-core@0.117.0
  - @endora-commerce/email-components@0.117.0

## 0.116.0

### Minor Changes

- 214aff8: The automation builder's **Trigger** card ends with a **Re-entry** choice (_Ponowne uruchomienie_ in Polish): _Once per subscriber_, the default, or _Every time the trigger matches_, each with a one-line description of what it does. It sets the automation's `reentryPolicy` (`once` or `every_trigger`) through the existing create and update Commands. Before, the builder had no control for it, created every automation with `once` and kept the stored value on save, so `every_trigger` could be set only through the API. The choice counts as an unsaved change, Discard puts it back, and it is read-only without `newsletter:write`. The API, the stored data and enrolment are unchanged.

### Patch Changes

- 37645e9: Permissions that open a screen with a shared customer, organization, product, category,
  administrator or asset picker name, in their manifest `requires`, the read permission the picker
  lists through, so the role editor on `/admin-roles` lists it as missing with a one-click add.
  `rfqs:handle` adds `customers:read` and `catalog:read`; `orders:read` and `invoices:read`,
  `integrations:manage` (in `api_keys` and `webhooks`) and `credit_limits:manage` add
  `customers:read`; `orders:write` and `price_lists:read` add `customers:read` and `catalog:read`;
  `audit_log:read` adds `admin_users:read` and `customers:read`; `catalog:write` adds `assets.read`
  and `customers:read`; `megamenu.write` adds `catalog:read` and `assets.read`; `blog.write`,
  `cms.write`, `cms.brand`, `settings:write`, `transactional_emails:write`, `newsletter:write` and
  `document_templates:write` add `assets.read`. `orders`, `audit_logs`, `credit_limits` and `blog`
  now re-declare their core catalogue codes to carry them, which adds no owner and no label. The
  requirements are advisory: no route, guard or role save reads them.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [e5dcb66]
- Updated dependencies [e5dcb66]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [eba135e]
- Updated dependencies [eba135e]
- Updated dependencies [0e63690]
- Updated dependencies [eba135e]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [a202da3]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [a202da3]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/cms-components@0.116.0
  - @endora-commerce/page-builder-admin@0.116.0
  - @endora-commerce/page-builder-core@0.116.0
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

- e8de3cb: A newsletter campaign now ends in a status that says what happened to its e-mails (issue #1394). `campaignStatusSchema` (`CampaignStatus`) gains `partially_failed` and `failed`: once no send record is left queued, a dispatched campaign ends `sent` when no send failed, `partially_failed` when some did, and `failed` when every one did. A consumer that switches over `CampaignStatus` needs a branch for the two new values. Before this change a campaign sent through the queue stayed `sending`, and one dispatched inline ended `sent` even when every send failed.

  `providerConfigSchema` (`ProviderConfig`, the reply of `GET` and `PUT /api/v1/admin/newsletter/provider`) gains `configured: boolean`: whether a campaign can be sent now, the same answer the send is refused on with `NEWSLETTER_PROVIDER_NOT_CONFIGURED`. The campaign editor reads it to warn before **Send**.

- 427d4e2: **The Node.js floor is 22.22.2** (issue #2326): every package's `engines.node` moves from
  `>=22.18.0` to `>=22.22.2`, so a deployment on Node.js 22.18 to 22.22.1 has to move to 22.22.2 or
  later before it takes this release. The admin and storefront
  test environment moved to jsdom 31, which supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`,
  and CI now runs on 22.22.2; the floor states the oldest release that is tested. No exported API
  changes with it.

  `@endora-commerce/cli` and `create-endora-commerce`: the installer refuses to start on a Node.js
  older than 22.22.2, and the root `package.json` that the installer and `endora new` write declares
  `engines.node` `>=22.22.2`. An existing instance raises its own root `engines.node` by hand;
  `endora upgrade` does not rewrite it. The upgrade notes for 0.115.0 list the steps.

### Patch Changes

- 31f5f2d: Every operator change to a newsletter tag, custom field, e-mail block, campaign or automation now runs as one Command on the Command Bus, so the change and its one audit entry commit together and the bus resolves the operator. The action names are unchanged (`newsletter_tag.*`, `newsletter_custom_field.*`, `newsletter_email_block.*`, `newsletter_campaign.*`, `newsletter_automation.*`). The entries hold names only: ids, codes, statuses, versions, counts and the names of the changed fields, never a name, label, description, subject or content. Deleting a tag, custom field or block records the deleted code or key.

  `NewsletterTagService`, `NewsletterCustomFieldService`, `NewsletterEmailBlockService`, `NewsletterCampaignService` and `NewsletterAutomationService` take a `commandBus` in place of the optional audit port.

- 0a6152d: Newsletter e-mail blocks and automation steps now save and apply canvas templates in the language selected in their editors. Automations also keep that language when saved, so a Polish template is no longer filed under English.
- aa8fd0b: A newsletter automation whose `reentryPolicy` is `every_trigger` now starts a new run when a subscriber matches its trigger again after the previous run ended; it used to behave like `once` (issue #1897). A new migration, `Migration20261211T090810NewsletterAutomationRunOpenUnique`, replaces the unique index `nar_once_unique` with `nar_open_unique`, which covers only a running run, so under either policy two concurrent triggers still start one run. `NewsletterAutomationService.enrol()` keeps `once` to one time: a running or completed run refuses a new one, a cancelled run does not.
- 87fe1f4: Counted sentences in these modules' admin screens select their plural form through the admin kit's
  `tPlural` (`specs/206-module-translation-overrides/`, WP-5): an admin language without the group
  reads the whole English group, with English rules, instead of an English form picked by its own
  rules. `quote_requests`' internal `translatePlural` helper and its `shareConfirmMessage(t, input)`
  signature change: `shareConfirmMessage(t, plural, input)` takes the kit's `tPlural` bound to
  `quote_requests`. Neither is exported from the package.

  `@endora-commerce/mod-admin-search`, `@endora-commerce/mod-admin-users` and
  `@endora-commerce/mod-settings` take any admin language: `admin_search`'s screens ask its endpoints
  in the admin language, and the permission and setting label
  resolvers accept a `TranslationLanguage`.

- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- 19d9ab3: Stored rich-text html and footer text are cleaned on save. The new `cleanEmailBuilderContent` export (`@endora-commerce/email-components/tree/clean-stored-html`) returns e-mail builder content with every `EmailRichText` `html` and `EmailFooterLegal` `text` passed through `sanitizeEmailHtml`, keeping the footer's line breaks as typed. `mod-transactional-emails` applies it when an e-mail body, a template or a block is saved, and `mod-newsletter` when a campaign, an automation's steps or a block is created or updated, so the builder canvas and the sent e-mail read the same stored markup.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
- ecb5878: The newsletter's SMTP transport resolves the credential's host before each connection, refuses it unless every address is public or listed in `OUTBOUND_ALLOWED_CIDRS`, and connects to the checked address, keeping the name for TLS. Verifying a refused host answers _destination not allowed_.
- 8a57286: These modules' settings manifests declare `readPermission` / `writePermission` on the settings their own screens guard, with the codes those screens already ask for, so the generic Settings screen asks for the same codes on top of `settings:read` / `settings:write`. A role that holds only `settings:read` or `settings:write` no longer sees, or no longer edits, them there; grant the module's permission:

  - `crm.board_card_fields`: see `crm:read`, change `crm:configure`.
  - `tasks.board_card_fields`, `tasks.time_zone`: see `tasks:read`, change `tasks:configure`.
  - `search.llm.enabled`, `search.llm.embedder_credentials`: change `search:write` (seeing stays on `settings:read`).
  - `invoice_ledger.numbering.mode`, `invoice_ledger.ksef.routing`: see `invoice_ledger:read`, change `invoice_ledger:write`.
  - The four `transactional_emails` branding settings (`logo_asset_id`, `accent_color`, `header_block_code`, `footer_block_code`): see `transactional_emails:read`, change `transactional_emails:write`.
  - `cms.page_builder.color_palette`, `cms.page_builder.translation.llm_credentials`: see `cms.read`, change `cms.write`.
  - `pricing.show_list_price`: see `price_lists:read`, change `price_lists:write`.
  - `assets.s3.bucket`, `assets.s3.access_key_id`, `assets.s3.secret_access_key`, `assets.s3.endpoint`, `assets.gcs.bucket`, `assets.gcs.service_account_json`: see `assets.read`, change `assets.write`.
  - `forms.captcha_secret_key`: see `forms:read`, change `forms:write`.
  - `google_analytics.server_side_api_secret`: see `google_analytics:read`, change `google_analytics:write`.
  - `linkedin_ads.access_token`: see `linkedin_ads:read`, change `linkedin_ads:write`.
  - `newsletter.email_credentials`: see `newsletter:read`, change `newsletter:write`.

  `LINKEDIN_ADS_READ_PERMISSION` and `LINKEDIN_ADS_WRITE_PERMISSION` are unchanged; they are now declared before the settings manifest that names them.

- c68fde0: Every CSV writer writes its cells through one shared `csvCell(value, { separator?, numeric? })`, new in `@endora-commerce/contracts`: a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with an apostrophe so a spreadsheet does not read it as a formula, then quoted per RFC 4180. A column the writer marks `numeric` keeps a plain number such as `-12.50` or `-3,00` as it is. `readCsvCell(value)` is the inverse an import applies: it drops that apostrophe. `neutraliseSpreadsheetCell` moves to the same file and is still exported from `forms-logic`. The writers: the order and return exports, the newsletter subscriber export, the import and export centre (whose products file keeps its own guard, `ImportExportAdapter.guardsOwnCells`), a product feed's run issues, a coupon batch export, the forms entry export, the price-book export and refused rows, and the dictionary orphan list. The categories, stock and price-book imports read the prefix back off.
- Updated dependencies [e8de3cb]
- Updated dependencies [b752e4d]
- Updated dependencies [4115dc6]
- Updated dependencies [c1d7c84]
- Updated dependencies [18d8d1f]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [ab3b096]
- Updated dependencies [9aa4a71]
- Updated dependencies [c2fd547]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [6aae166]
- Updated dependencies [227b229]
- Updated dependencies [8e24692]
- Updated dependencies [b259bef]
- Updated dependencies [898c25b]
- Updated dependencies [633dad8]
- Updated dependencies [8fba6df]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [87fe1f4]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [23af52e]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [b921632]
- Updated dependencies [8099ebb]
- Updated dependencies [46c651a]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [aeb4dac]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [e8e4564]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [28d99dc]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [b3b1136]
- Updated dependencies [19d9ab3]
- Updated dependencies [19d9ab3]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [19d9ab3]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/admin-kit@0.115.0
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/page-builder-admin@0.115.0
  - @endora-commerce/cms-components@0.115.0
  - @endora-commerce/email-components@0.115.0
  - @endora-commerce/page-builder-core@0.115.0

## 0.114.0

### Minor Changes

- df70557: **Newsletter consents** (`specs/196-newsletter-consents/`). A new **Consents** screen (_Newsletter → Consents_, in the command palette as _Newsletter consents_) lets an operator define what newsletter signup forms ask people to agree to: a code, a type (marketing, privacy, terms), a rich one-paragraph text per storefront language with the default language required, required or optional, active or not, and optional sales channels (none means every channel). Consents are reordered in the list; a consent somebody has given cannot be deleted and is deactivated instead. Every change is one audit entry naming codes, flags, channels and changed fields, never the text.

  The storefront reads the consents for its channel and page language from the new public `GET /api/v1/newsletter/consents` (a text with no version in the page language or the platform default language is shown in `en-US` when it has one); a change drops the storefront's cached copy (`STOREFRONT_BASE_URL` / `REVALIDATE_SECRET`), best effort. Every first-party signup — the `newsletter.Signup` block, registration, the account's Newsletter page, the reusable signup form and the contact form's newsletter opt-in — shows those consents and sends the ticked codes with the page language.

  **The server checks and records consents.** `POST /api/v1/newsletter/subscribe` and `POST /api/v1/me/newsletter/subscribe` read the ticked codes from `consents` and the page language from `language`, resolve the consents that apply to the request's resolved sales channel — the one `GET /api/v1/newsletter/consents` answers for (the request's channel, else the system default); the public subscribe's `channelCode` only attributes the subscriber — and refuse a signup that leaves out a required one with `422 NEWSLETTER_CONSENT_REQUIRED`, `details.missingConsentCodes` naming every missing code in definition order — before anything is written. Unknown, inactive and other-channel codes and any client-sent consent text are ignored. An accepted signup records one consent record per given applicable code, in the same Command and audit entry as the subscriber: the definition's text as shown (snapshot), the language it was shown in, the signup time and the source (`cms-block`, `storefront`, `registration`, `account`, `admin`, `api`; a public signup with `source: 'cms-contact-form'`, the contact form's, is recorded as `cms-block`); the definition's first grant is stamped, after which it cannot be deleted. `POST /api/v1/admin/newsletter/subscribers` records the codes it is sent (source `admin` or `api`, platform default language) and is never held to the required set. Making a consent required applies to new signups only.

  `consentAt` is now the time of the latest signup that recorded at least one consent: a signup recording none leaves it unchanged, and confirming a double opt-in no longer sets it.

  **Evidence, withdrawal and erasure.** The admin subscriber detail (`/newsletter/subscribers/:id`, opened from the list) shows every consent record newest first with its text, language, time, source and withdrawal, and says when a subscriber's consent predates itemised records (`consentWithoutRecords`). The subscriber list and the CSV export take `missingConsent=<code>`; the export appends a `consents` column (JSON, no text) after its eight existing columns. Every unsubscribe withdraws the subscriber's open records (kept as history); deleting a subscriber deletes its records. When a customer account is anonymised (`customer_account.anonymized.v1`) its subscribers and their records are deleted and the addresses stay suppressed, in the new `newsletter_subscriber.erase_for_account` Command; a daily `newsletter.maintenance` job reconciles accounts anonymised while the newsletter was off, or that no longer resolve. Audit states gain `consentSource` / `consentCodes` (subscribe), `withdrawnConsentCount` (unsubscribe) and `consentRecordCount` (delete) — codes and counts, never text, language or address. Hook and outbox data are unchanged.

  `newsletter.Signup`'s translatable paths: `footnote` (TipTap) and `messages.consentReload` are added; `consentLabel` is removed — the block no longer displays it (a stored value and its translations are kept).

  **`cms` is no longer a dependency.** The registration consent is no longer the `newsletter_consent` CMS block, which is no longer seeded at boot (a block seeded earlier stays in the CMS, unused); with the CMS switched off the newsletter stays on. The module no longer resolves `cmsBlockSeedPort`.

  The admin layer now reaches the `@endora-commerce/cms-components` rich-text editor, so that package is a new optional peer dependency.

  **Upgrade notes**

  - A migration creates `newsletter_consent_definitions`, `sales_channel_newsletter_consent_definitions` and `newsletter_subscriber_consents`, and adds one required, all-channel marketing consent, `newsletter_marketing`, with the platform's wording in English and Polish.
  - **Third-party callers of `POST /api/v1/newsletter/subscribe`** (and of `POST /api/v1/me/newsletter/subscribe`) now get `422 NEWSLETTER_CONSENT_REQUIRED` unless they send the codes of every required consent in `consents` — at least `newsletter_marketing` after the upgrade. Read the applicable consents from `GET /api/v1/newsletter/consents`, show their text, and send the ticked codes and the page `language`.
  - **Existing signup forms show the seeded `newsletter_marketing` wording**, marked _not yet reviewed_ on the Consents screen until an operator saves it — review it. A `newsletter.Signup` block's own former `consentLabel` is no longer shown; its settings show it read-only with _Create a consent from this text_, which turns it into a definition.
  - **The first daily `newsletter.maintenance` run erases the newsletter subscribers of customer accounts anonymised before this release**, with their consent records (the addresses stay suppressed). This is irreversible and is the GDPR-correct outcome; export what you must keep before upgrading.
  - `consentAt` stays `null` for a subscriber whose signup recorded no consent (before, it was the signup time). Values stored before the upgrade are kept, and no consent record is back-filled for them.

### Patch Changes

- fe0c8a0: `newsletter.Signup` adds `buttonLook` — `style`, `fill` and `size`, the same three controls as
  `forms.Form` — in both button placements and with or without the button icon. Unset, the button renders
  exactly as before. Set, it also carries `cmsc-btn cmsc-btn--<style>-<fill> cmsc-btn--<size>` and
  `cmsc-pb-signup__button--look`, so its colours, hover (the brand's hover style included) and disabled
  state are the button system's. `ButtonView` exports `buttonLookClasses(look)`, the class list for a
  block that draws its own `<button>`.
- e7df7d8: The page builder's action bar gains a tab switcher (`TabsActionBarExtras`) on a `cms.Tabs` block and on any block inside one of its panels. **Previous tab** and **Next tab**, with the tab's number and name translated in the cms bundle (`pageBuilder.tabs.*`), change only the editor's preview, and a switch made from a block inside a panel selects the tabs block. `PuckDispatchBridgeSlot` mounts `EditorTabsPreviewSync`, so selecting a block in a hidden panel opens its tab. The carousels' new **Scroll by** and `newsletter.Signup`'s new label, topic, consent and footnote text options and its **Email field style** are translated in English and Polish. All of this is documented in the CMS and newsletter module guides, with their Polish pages.
- bd5bfb3: The CMS module guide describes the Carousel's **Bleed past the content edge**: the first slide starts at the page container on both sides. The newsletter guide notes the asterisk on a required topics heading. Both have their Polish pages.
- 8b82f19: `newsletter_subscriber.erase_for_account` is a declared erasure (manifest `erasureActions`, issue
  #2189) and carries the module's erasure grant, so deleting an anonymised account's subscribers —
  from the event and from the daily reconciliation — passes a deployment's catch-all or prefix
  `admit`. Only an `admit` that names the action exactly can hold it.
  `makeEraseSubscribersForAccountCommand` takes a required `erasure`, and
  `NewsletterErasureService` a required `erasure` grant.
- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [1283e79]
- Updated dependencies [7f311d8]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [b616b85]
- Updated dependencies [67944e2]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [438e82a]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ea46501]
- Updated dependencies [ad40d0c]
- Updated dependencies [ea46501]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [e6df63b]
- Updated dependencies [df70557]
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [72fae14]
- Updated dependencies [9c0e686]
- Updated dependencies [5b23acb]
- Updated dependencies [b8c7ee2]
- Updated dependencies [7c8fec3]
- Updated dependencies [c6b2b9c]
- Updated dependencies [0e3f0cd]
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [d12ef9a]
- Updated dependencies [f2715a9]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [06fe853]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [18549a1]
- Updated dependencies [08c7034]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [38c65c7]
- Updated dependencies [abbb71e]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [5e2bc7a]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [ffb5695]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [8dbb5ac]
- Updated dependencies [be2d2b9]
- Updated dependencies [588027d]
- Updated dependencies [e7df7d8]
- Updated dependencies [e7df7d8]
- Updated dependencies [bd5bfb3]
- Updated dependencies [202a350]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/admin-kit@0.114.0
  - @endora-commerce/page-builder-core@0.114.0
  - @endora-commerce/cms-components@0.114.0
  - @endora-commerce/page-builder-admin@0.114.0
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

- dae6119: **Breaking: MikroORM 7.** The platform and every module package now run on MikroORM 7.2.11
  (issue #1866). Their `@mikro-orm/core`, `@mikro-orm/postgresql` and `@mikro-orm/migrations` peers
  move from `^6` to `^7.2.11`, and every package that declares an entity gains a
  `@mikro-orm/decorators` `^7.2.11` peer: MikroORM 7 moved the entity decorators out of
  `@mikro-orm/core`, and the packages now import them from `@mikro-orm/decorators/legacy`. An instance
  raises its own `@mikro-orm/*` ranges to `^7.2.11` and adds `@mikro-orm/decorators` before upgrading;
  `docs/docs/upgrading-an-instance.md#mikro-orm-7` lists the API changes for an instance's own code.

  No migration comes with the switch, the migration history is read as before, and the platform's ORM
  configuration keeps MikroORM 6's `joined` loading, `forceUtcTimezone: false` and late `onCreate`
  hooks, so queries send the statements they sent on 6.

- 6cc31b6: In an Organization merge (issue #1907, `specs/192-organization-merge/`) the newsletter subscribers attributed to the loser move to the survivor, in batches of the new audited, irreversible Command `newsletter_subscriber.merge_reassign`. Subscription status and consent are unchanged.
- 3b6b9cc: `newsletter` declares three hookable actions on the subscriber, both phases each (issue #1843):
  `newsletter_subscriber.subscribe`, `newsletter_subscriber.resubscribe` and
  `newsletter_subscriber.confirm`. A module that lists `newsletter` in its `dependencies` can veto or
  enrich a subscription inside its transaction, or react after it commits through the outbox. Hook
  only `subscribe` to act on a first-time sign-up; `resubscribe` is a known address signing up again.

  **Breaking change: every newsletter subscriber and suppression audit action is renamed.** The hook
  mechanism only accepts dotted action names, so all eight now follow the module's
  `<objectType>.<verb>` shape (as `newsletter_campaign.create` already does). This supersedes the
  0.112.0 entry for issue #1381 that said "the audit action names are unchanged".

  | Before                   | After                               |
  | ------------------------ | ----------------------------------- |
  | `newsletter_subscribe`   | `newsletter_subscriber.subscribe`   |
  | `newsletter_resubscribe` | `newsletter_subscriber.resubscribe` |
  | `newsletter_confirm`     | `newsletter_subscriber.confirm`     |
  | `newsletter_unsubscribe` | `newsletter_subscriber.unsubscribe` |
  | `newsletter_deactivate`  | `newsletter_subscriber.deactivate`  |
  | `newsletter_delete`      | `newsletter_subscriber.delete`      |
  | `newsletter_bounce`      | `newsletter_suppression.bounce`     |
  | `newsletter_complaint`   | `newsletter_suppression.complaint`  |

  Entries recorded before the upgrade keep the old names: the audit log is not rewritten and there is
  no alias. A report, an export, a saved filter or an integration that selects audit entries by these
  action names must ask for both the old and the new name. A bounce or complaint is recorded as
  `newsletter_suppression.*` whether the entry names the subscriber or the suppression row.

  `NewsletterSubscriberService.confirm` now answers an unknown, malformed or already confirmed link
  before it runs the Command, with the same results as before (`{ ok: false }`, `{ ok: true }`).

### Patch Changes

- 79ca3c8: Newsletter automations now enrol subscribers (issue #1833). Before this, an active automation never
  started: `NewsletterAutomationService.enrol()` had no production caller.

  A committed subscribe or double opt-in confirmation now enrols the subscriber into every active
  automation it newly matches, through the new `NewsletterAutomationService.enrolMatching()`:
  trigger `all` when the subscriber becomes `active`, trigger `tag` / `tag_list` when an active
  subscriber carries one of the trigger's tags on becoming active, or is given one by a later
  subscribe. A `pending` subscriber, a suppressed address and a paused automation enrol nobody, and
  a rolled-back write enrols nobody because enrolment runs after the commit.

  Activating an automation does not back-fill the subscribers that already match it. An operator who
  expected the existing list to receive a sequence that was activated before this release should
  send it as a campaign; those subscribers are not enrolled retroactively.

  `NewsletterSubscriberService` takes an optional `enrolAutomations` dependency, which the module's
  own composition wires to the automation service. A composition that builds the service by hand and
  leaves it out enrols nobody, as before.

- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [8f34079]
- Updated dependencies [4ec838b]
- Updated dependencies [223cec6]
- Updated dependencies [9ba6c77]
- Updated dependencies [0de7d8b]
- Updated dependencies [9f8567e]
- Updated dependencies [dae6119]
- Updated dependencies [dae6119]
- Updated dependencies [8c4cf3b]
- Updated dependencies [abf09ea]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [bc3c341]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [7150080]
- Updated dependencies [18c3122]
- Updated dependencies [a610930]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [8b80bd6]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [ee5c111]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [c197958]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/platform@0.113.0
  - @endora-commerce/admin-kit@0.113.0
  - @endora-commerce/page-builder-admin@0.113.0
  - @endora-commerce/page-builder-core@0.113.0
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 34ae1a4: On a production instance (`NODE_ENV=production`), sending a newsletter campaign now needs a usable e-mail credential (issue #1334). A usable credential is the `newsletter.email_credentials` setting naming an `email_adapter` credential of the SMTP kind that resolves. Before, a campaign sent with no such credential went to the console sink: the messages were written to the server log, reached no mailbox, and the campaign still read as sent. An Amazon SES credential took the same path without saying so.

  Now, when no usable credential is chosen:

  - Sending a campaign is refused with `422 NEWSLETTER_PROVIDER_NOT_CONFIGURED`. The campaign keeps its status, and the reason is shown in the operator's language (English or Polish).
  - The connection test on the Sending provider screen fails with the reason.
  - A campaign or automation step dispatched after its credential was removed marks each recipient failed with the reason, instead of sent.

  Development and test instances keep the console sink.

  **What to do:** before upgrading a production instance that sends newsletters, choose an SMTP e-mail credential in the _Email credentials_ setting.

- f64646d: The newsletter campaign editor asks for its settings before its content (issue #1533). Name, language, subject and audience share one _Settings_ card above the e-mail canvas, which now has a card to itself. A single-tag audience is a group of radio buttons instead of checkboxes that behaved like one, and narrowing a tag list to a single tag keeps the first tag chosen. The manual group is a searchable picker (the admin kit's `MultiCombobox`) that shows the subscribers already in the group, including members who have since unsubscribed. Saving no longer rewrites a group nobody changed, and if the group cannot be read the picker is locked, so a save cannot empty it. The page-header _Preview_ button and the preview card under the editor are gone: the builder's own _Preview email_ dialog is the one preview, rendered in the campaign's language. "Saved" and the send results show beside the actions as a polite status instead of a banner. The automation builder uses the same radio group for a single-tag trigger, and shows its steps as one ordered list instead of a bordered box per step.

  New in `@endora-commerce/contracts`: `campaignGroupMemberSchema` / `CampaignGroupMember` (`{ id, email }`) and `campaignGroupResponseSchema` / `CampaignGroupResponse` (`{ items }`), the response of the new `GET /api/v1/admin/newsletter/campaigns/:id/group` (permission `newsletter:read`). It returns the manual group's members ordered by e-mail and answers 404 for an unknown campaign.

### Patch Changes

- d3f2d3e: Issue #1381: every newsletter subscriber write now runs as a Command on the Command Bus, so each write and its audit entry commit together. Before, the entry was written by hand after the change was saved (and, for a delete, before it), so a failure in between left a change with no entry, or an entry with no change.

  - This covers subscribing and re-subscribing (storefront, account and admin), confirming, unsubscribing (link, account and admin), a bounce or complaint suppression, and deactivating and deleting a subscriber in the admin.
  - The audit action names are unchanged: `newsletter_subscribe`, `newsletter_resubscribe`, `newsletter_confirm`, `newsletter_unsubscribe`, `newsletter_bounce`, `newsletter_complaint`, `newsletter_deactivate` and `newsletter_delete`. So is what an entry holds: the subscriber by id, the status, the source, a suppression's reason code and whether an unsubscribe gave a reason, never the e-mail address or the reason's text.
  - An entry for a write made in the admin now names the operator who made it. A write made by a signed-in customer names that customer's account.
  - HTTP responses and status codes are unchanged. One rare case is new: a write that races another request creating or deleting the same subscriber is refused with `409 VERSION_CONFLICT`, so its entry never names the wrong row.

- e78d27d: Adds source comments only. Each comment marks a place where the new raw-enum lint rule is waived on purpose. Nothing these packages emit changes.
- d4bda8d: In-editor "Add" buttons are outline, not filled, so they no longer compete with the screen's one primary action (issue #1441): the transition graph's "Add transition" (`StatusTransitionGraph`), the channel membership panel's "Add" and the CMS hook panel's "Add". The order status configuration no longer draws its new-status form open under the table: "Add status" in the Statuses card header opens a dialog (issue #1439). The newsletter tags and fields screen does the same for "Add tag" and "Add field", and an empty tag or field list shows an empty state with an icon and a line of explanation instead of a grey sentence (issue #1448).
- d7de1ac: More admin lists tell "nothing here yet" apart from "your filters match nothing" (issue #1448). They used one grey sentence for both, so an operator who had never filtered read "No entries match the current filter.", and an operator whose filters hid every row had no way back but to undo each filter by hand. They now show the kit `EmptyState`: the `no-data` variant, with an icon, a title and one line, when there is nothing to list, and the `no-results` variant, whose _Clear filters_ button resets the filters and returns focus to the first filter field, when the filters hide everything.

  - **Audit log**: "Nothing recorded yet" on an unfiltered empty log. _Clear filters_ also clears the filters held in the URL.
  - **Invoices**: "No invoices yet" until an order is invoiced.
  - **Languages, Countries and Currencies** (dictionaries): Countries and Currencies used to draw an empty table when the search matched nothing, and Languages printed its "no match" sentence even when nothing was filtered. _Clear filters_ on Languages also resets the status filter.
  - **Transactional e-mails**: "No transactional e-mails" when no module declares one, and a no-match state for the search. The list no longer shows an empty state before it has loaded. The `transactional_emails` key `list.empty` is replaced by `list.emptyFiltered`.
  - **Newsletter subscribers**: "No subscribers yet", and a no-match state for the search and tag filters. A server scope notice still takes precedence. The list no longer shows an empty state before it has loaded. `subscribers.empty` now reads "No subscriber matches these filters."
  - **Comparisons**: "No comparisons yet", and a no-match state with the list's first _Clear filters_. A server scope notice still takes precedence.
  - **Product-feed template builder**: a field search that matches nothing shows the `no-results` state rather than a bare sentence. The search box gains an accessible name.

  New keys, in English and Polish: `core` `auditLog.emptyState.*` and `invoices.emptyState.*`; `dictionaries` `languages.emptyState.*`, `countries.empty`, `countries.emptyState.*`, `currencies.empty` and `currencies.emptyState.*`; `transactional_emails` `list.emptyFiltered` and `list.emptyState.*`; `newsletter` `subscribers.emptyState.*`; `comparisons` `list.emptyState.*`.

- b27a76c: Every content editor now warns before unsaved changes are lost (issue #1461, UX audit CONTENT-02). The CMS page, block and template editors, the blog post and category editors, the transactional e-mail and e-mail block/template editors, the document-template editor, the megamenu editor and the newsletter campaign and automation editors compare their draft with the last saved version, show "Unsaved changes" beside Save, and ask Save / Discard / Stay before Back, the sidebar or a closed tab throws the work away. The e-mail and document-template editors also ask before a channel or language switch reloads the canvas, and saving a megamenu binding no longer reloads the stored item tree over an unsaved one.
- 7fee85f: Sending a newsletter campaign or a PWA push notification now asks for confirmation first (issue #1462). The campaign editor saves, then opens the admin's `ConfirmDialog` naming the subject and the number of subscribers the send reaches ("Send to 1,240 subscribers"); the request runs inside the dialog, which keeps a failure's error and blocks a second click. An audience that reaches nobody is refused before anything is asked, and a failed save no longer falls through to sending the last saved version. The Audience card now sits above the content. The PWA screen's send asks the same way, with the subscribed-device count for a broadcast.

  `CampaignDetail.audienceEstimate`, always `null` until now, is the number of active, non-suppressed subscribers the campaign's target resolves to while it is a draft or scheduled, and `null` once it has left those states. It is counted with the same eligibility rule the dispatch uses, so the figure in the dialog is the audience the send reaches.

- 2614e4f: Deletes that fired on one click now ask first (issue #1464).

  `useConfirmDialog().confirm` accepts an `action` and a `describeError` beside the usual options. With them, the dialog runs `action` itself on confirm: busy while it is pending (both buttons and Escape inert, so it cannot be submitted twice), resolving `true` once it succeeds, and on a throw staying open with `describeError(err)` as its announced error, so the operator can retry or cancel where they are looking. A call without `action` behaves as before.

  The newsletter's e-mail block, subscriber, tag and custom-field deletes, the Google Analytics custom-event delete and the megamenu tree's item delete now confirm, naming the object and what deleting it does; focus opens on Cancel. The Google Analytics Delete moves out of the row beside Save into its own section below the form. The megamenu confirmation says how many nested items go with the item, and that nothing changes on the storefront until the tree is saved.

- 36344ed: Content screens no longer nest a button inside a link, and their labels now name their fields (issue #1465).

  - **Newsletter**: _Export CSV_, _New campaign_, _New automation_ and the campaign's _Stats_ are each one link styled as a button (`<Button asChild>`), not a button inside a link. Before, each took two tab stops.
  - **CMS page, block and template editors** and the **megamenu editor**: Name, Slug, Code, Status and Description are wired through `FormField`. The page's public address describes its slug field.
  - **Megamenu item editor**: the URL, link target, variant, asset type, embed side and root category fields are tied to their labels. The per-language labels form a group, and each input is named by the group and its language.
  - **PWA**: the colour captions no longer appear as labels for nothing, and the push audience choice is a radio group named "Audience".
  - **Search boxes** on the CMS pages list, the blog post and tag lists and the transactional e-mails list are search fields with a translated name (EN + PL). Before, only a placeholder named them. The e-mails list placeholder now comes from the bundle.
  - **Prompt actions panel**: the instruction input has a name ("Instruction" / "Polecenie"). The busy line now sits in a status region that is mounted before it has text, so screen readers announce it.

  A structural admin test now rejects a button nested in a link, or a link nested in a button, anywhere in the admin sources.

- 87fb9c3: On the Settings screen a boolean setting is a switch instead of a `true` / `false` list, and an enum setting's options read as labels in English and Polish instead of machine codes (issue #1479). The switch changes the draft like every other field; the page's one Save still writes it. The default and global values under a field read as "On" / "Off" and as option labels too.

  A module labels its enum setting's options in its own bundle, under `settingLabels.<setting code>.options.<option value>`; an option without a label is shown as its value. Every enum setting shipped in the platform now has those labels, except `seo.default_robots`, whose directive pairs are the vocabulary.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- 2f0b69f: Categories are named in every language the active sales channels offer, instead of a fixed English and Polish pair (issue #1507). The category content and product content screens offer the same languages. A stored name or document in a language no channel offers stays visible, read-only and flagged, and a save keeps it unchanged. The kit publishes `useChannelLanguages`, `loadChannelLanguages`, `offerContentLanguages` and `contentLanguageName`; the hook moved from the newsletter module's admin.
- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 3821b39: Fifteen work and content list screens now use the kit `ListPage` (issue #1749). They are the Opportunities list and the CRM tags; Projects, Project templates, Project roles and loss reasons; Tasks, My tasks, Task priorities and Task tags; the newsletter's campaigns, automations, subscribers and e-mail blocks; and the transactional e-mail templates and blocks. Each one now has the kit loading skeleton, a load error with **Retry**, the result count at the end of the toolbar row, and its filters in a toolbar row instead of a card. A reload keeps the rows on screen. When the server refuses a custom-field filter, the list says so and offers **Remove filter**.

  - **Tasks, My tasks, Projects, Opportunities:** the pager is the kit list footer, with the same _Previous_ / _Next_ and rows per page as before.
  - **Newsletter subscribers:** the list is paged. It used to show the first 50 and stop. The search and the tag filter run as you type.
  - **Newsletter e-mail blocks:** the block editor is no longer open above the list. **New block** opens it in place of the list, as _Edit_ does.
  - **Transactional e-mail templates and blocks:** the create form that stood above the list is a dialog behind **Create template** / **Create block**. A row's _Delete_ is in its menu, and the delete runs inside the confirmation.
  - New `en` / `pl` keys: `crm` `tags.count`; `projects` `templates.list.toolbar`, `templates.list.count`, `dictionary.toolbar`, `dictionary.count`, `list.count`; `tasks` `tags.count`, `priorities.count`, `mine.count`; `newsletter` `campaigns.count`, `automations.count`, `subscribers.toolbar`, `emailBlocks.count`; `transactional_emails` `templates.count`, `templates.empty`, `templates.rowActions`, `blocks.count`, `blocks.empty`, `blocks.rowActions`.

- 2d0537e: The admin subscribers list (`GET /api/v1/admin/newsletter/subscribers`) now orders by `id` after the creation time, so subscribers created in the same instant no longer repeat or go missing across pages (#1760).
- 5fb3cd3: Six small Admin defects from the demo click-through are fixed (issue #1808).

  - The Inventory stock overview shows each product's name in the Product column, not its SKU.
  - Custom-field labels are shown in the admin's language. A host that does not set the language (order, customer and organization detail, among others) used to show a Polish operator the field's default label, which may be its code.
  - The "New channel" button no longer reads "+ + New channel". The blog category tree's "Add subcategory" button and the quote's "Add line" button show a plus icon instead of a typed "+".
  - On the opportunities list the two filters say what they filter: "Open and closed" (the outcome) and "All workflow statuses" (the stage in the workflow). The Number and Organization columns stay on one line; a long organization name is cut with an ellipsis.
  - The product editor's low-stock threshold placeholder reads "Inherited" and fits its input. The help text under it still explains the inheritance.
  - The newsletter subscriber search shows "Search by e-mail" in the box.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- 3d723ff: The newsletter screens, the PWA screen with its push audience builder, the transactional e-mail, e-mail block and e-mail template lists, and the e-mail builder's preview are now shown in the operator's language, English or Polish. They used to be in English whatever language was chosen.

  Statuses, audiences, trigger types, field types, display modes and scopes are shown by name rather than by code (`draft`, `tag_list`, `minimal-ui`, `channel`). Every input has a label tied to it instead of a placeholder that disappears on typing. A campaign's language is chosen from the languages the active sales channels offer instead of typed as a code.

  The page descriptions of these screens were removed, and the PWA push hint was shortened. Keys that nothing read were deleted: `newsletter.nav.*` and `newsletter.editor.*` from `newsletter`, `page.description`, `list.title`, `editor.preview`, `editor.viewport.*`, `editor.variables.*` and `editor.livePreview` from `transactional_emails`, and `settings.description` from `pwa`.

- Updated dependencies [c878440]
- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [1042e2a]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [932821f]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [cec9beb]
- Updated dependencies [d4bda8d]
- Updated dependencies [8e7684c]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [d0a6c2c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [61bdc2a]
- Updated dependencies [649d662]
- Updated dependencies [38adf84]
- Updated dependencies [7329865]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [d2d9d79]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [7be07f6]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [a6d6f08]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [17ac8f1]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [3f7b5ae]
- Updated dependencies [b98739c]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [7b8006e]
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
- Updated dependencies [ed3feda]
- Updated dependencies [99042ee]
- Updated dependencies [52d0617]
- Updated dependencies [f915a24]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [31c0430]
- Updated dependencies [0686447]
- Updated dependencies [691414b]
- Updated dependencies [8a06dc5]
- Updated dependencies [e118ee4]
- Updated dependencies [5fb3cd3]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [bd47236]
- Updated dependencies [79d15cf]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [0e81803]
- Updated dependencies [2e287a5]
- Updated dependencies [fbc6c7c]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [f74fe34]
- Updated dependencies [19eb7c0]
- Updated dependencies [0fbf186]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
- Updated dependencies [8a0ec92]
- Updated dependencies [81fcc3f]
- Updated dependencies [12c63fa]
- Updated dependencies [2d6d031]
- Updated dependencies [3d723ff]
- Updated dependencies [72637e0]
  - @endora-commerce/page-builder-core@0.112.0
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/page-builder-admin@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- be58eed: Issue #470 (D-288) — subscriber audit entries hold no e-mail address and no free-text reason. A subscriber is `@CustomerScoped`, and the platform audit log is read under `audit_log:read` without that reach.

  - `newsletter_subscribe` / `newsletter_resubscribe` no longer record `email`. They keep `status` and `source`.
  - `newsletter_unsubscribe` records `hasReason` instead of `reason`. The reason stays on the subscriber (`unsubscribeReason`) and its suppression.
  - A bounce or complaint suppression records only the reason code.
  - `newsletter_delete` records the subscriber's `status` instead of its `email`.
  - Entries name the subscriber by `objectId`. A suppression of an address with no subscriber still uses the address as `objectId`, unchanged.
  - Audit entries written before the upgrade are not rewritten (owner ruling O-4).

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new newsletter entries show no addresses or reasons. See _Subscriber addresses leave the platform audit log_ in the upgrade guide.

- ea965bb: The newsletter admin refusals have error codes of their own instead of `VALIDATION_FAILED`, and a
  sentence in English and Polish (issue #626, part of #86). **A caller that matches on
  `VALIDATION_FAILED` for these refusals now sees the specific code.** The HTTP status is unchanged.
  Until now each was answered with an English sentence in every language, because the error
  envelope never replaces the message of `VALIDATION_FAILED`.

  | Route                                                                         | Was                                                                                                     | Is                                        | `details`                |
  | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------ |
  | `PUT /api/v1/admin/newsletter/automations/:id` (automation active)            | `422 VALIDATION_FAILED`, _"Pause the automation before editing."_                                       | `422 NEWSLETTER_AUTOMATION_ACTIVE`        | `automationId`, `status` |
  | `PUT /api/v1/admin/newsletter/campaigns/:id` (not draft or scheduled)         | `422 VALIDATION_FAILED`, _"Only draft/scheduled campaigns can be edited."_                              | `422 NEWSLETTER_CAMPAIGN_NOT_EDITABLE`    | `campaignId`, `status`   |
  | `POST /api/v1/admin/newsletter/campaigns/:id/send` (no sending provider)      | `422 VALIDATION_FAILED`, _"No sending provider configured."_, `details.code: "provider_not_configured"` | `422 NEWSLETTER_PROVIDER_NOT_CONFIGURED`  | none                     |
  | `POST /api/v1/admin/newsletter/campaigns/:id/cancel` (not draft or scheduled) | `422 VALIDATION_FAILED`, _"Only draft/scheduled campaigns can be cancelled."_                           | `422 NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE` | `campaignId`, `status`   |
  | `POST /api/v1/admin/newsletter/custom-fields` (key exists)                    | `409 VALIDATION_FAILED`, _"Field key already exists."_                                                  | `409 NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN`   | `key`                    |
  | `POST /api/v1/admin/newsletter/blocks` (code exists)                          | `409 VALIDATION_FAILED`, _"Block code already exists."_                                                 | `409 NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN`   | `blockCode`              |
  | `DELETE /api/v1/admin/newsletter/blocks/:id` (system block)                   | `422 VALIDATION_FAILED`, _"System blocks cannot be deleted."_                                           | `422 NEWSLETTER_EMAIL_BLOCK_SYSTEM`       | `blockId`, `blockCode`   |
  | `POST /api/v1/admin/newsletter/tags` (code exists)                            | `409 VALIDATION_FAILED`, _"Tag code already exists."_                                                   | `409 NEWSLETTER_TAG_CODE_TAKEN`           | `tagCode`                |
  | `DELETE /api/v1/admin/newsletter/tags/:id` (used by a campaign or automation) | `409 VALIDATION_FAILED`, _"Tag is used by a campaign or automation."_, `details.code: "tag_in_use"`     | `409 NEWSLETTER_TAG_IN_USE`               | `tagId`, `tagCode`       |

  The `provider_not_configured` and `tag_in_use` tokens are gone: each was the only reason under its
  code. A block's or a tag's own code travels as `blockCode` or `tagCode`, because the envelope reads
  `details.code` as a refusal token. The nine codes are members of `ERROR_CODES` in
  `@endora-commerce/contracts`, declared by the `newsletter` manifest, and the module's documentation
  page lists them. An automation with invalid steps (`automation_invalid`) and a sign-up naming an
  unknown sales channel stay `VALIDATION_FAILED`. No setting, permission or migration changes.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- 4933779: The module's documentation page describes the sending provider as it works: the SMTP connection is an Email adapter credential chosen in `newsletter.email_credentials`, the provider screen holds the sender and send rate, and without a credential campaign e-mail goes to the console sink rather than being refused with `NEWSLETTER_PROVIDER_NOT_CONFIGURED`. Deactivating a subscriber is listed among the audited actions. English and Polish.
- Updated dependencies [baa0dae]
- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [644739b]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [52831b7]
- Updated dependencies [a2d306f]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [20cda0c]
- Updated dependencies [48b2505]
- Updated dependencies [c24bd3c]
- Updated dependencies [6b664cd]
- Updated dependencies [cd05402]
- Updated dependencies [91272e6]
- Updated dependencies [eb4dbc6]
- Updated dependencies [e2669cd]
- Updated dependencies [aec841a]
- Updated dependencies [da2b459]
- Updated dependencies [77904b3]
- Updated dependencies [4ab926c]
- Updated dependencies [a3b1da5]
- Updated dependencies [28fc1c7]
- Updated dependencies [2b12d58]
- Updated dependencies [9110863]
- Updated dependencies [2905024]
- Updated dependencies [ae1cedf]
- Updated dependencies [6f0debc]
- Updated dependencies [d6e7a55]
- Updated dependencies [62d3e2d]
- Updated dependencies [0b2f558]
- Updated dependencies [dc9bbea]
- Updated dependencies [1acf873]
- Updated dependencies [edf46c9]
- Updated dependencies [ef656f9]
- Updated dependencies [71ec1f8]
- Updated dependencies [7a3673f]
- Updated dependencies [1c3366d]
- Updated dependencies [ea965bb]
- Updated dependencies [fc08f90]
- Updated dependencies [d34fe02]
- Updated dependencies [59b5246]
- Updated dependencies [c55dcf5]
- Updated dependencies [3e7b0b6]
- Updated dependencies [d68aa70]
- Updated dependencies [0b991d6]
- Updated dependencies [9af7a64]
- Updated dependencies [ecbebe2]
- Updated dependencies [e61a12b]
- Updated dependencies [d362c3c]
- Updated dependencies [ef9630f]
- Updated dependencies [b7a9c8e]
- Updated dependencies [75f89d2]
- Updated dependencies [ca66684]
- Updated dependencies [b6fd6df]
- Updated dependencies [6658f0f]
- Updated dependencies [877477b]
- Updated dependencies [767d5de]
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/email-components@0.111.0
  - @endora-commerce/page-builder-admin@0.111.0
  - @endora-commerce/page-builder-core@0.111.0

## 0.110.0

### Patch Changes

- b2db8c3: English module names and admin sidebar labels are now sentence case, like the rest of the UI. The manifest `name` changes for 22 modules and for the platform's `_lifecycle` module ("Quote Requests" becomes "Quote requests", "API Keys" becomes "API keys", "Module Lifecycle" becomes "Module lifecycle"). The English `module.name` for Quick order, Quote requests and Shopping lists changes the same way. That string heads their permission groups on the organization role form and appears on the modules screen. The admin sidebar labels in blog ("Blog posts", "Blog categories", "Blog tags"), cms ("CMS pages", "CMS blocks", "CMS templates", "CMS hooks"), custom_fields ("Custom fields"), import_export ("Import / export"), newsletter ("Tags & fields") and transactional_emails ("Transactional emails", "Email blocks", "Email templates") change the same way. Product names (Google Analytics, Google Tag Manager, LinkedIn Ads, Meta Ads) keep their capitals. Polish strings do not change. If your code compares a manifest `name` against the old title-case string, update the comparison. Better, compare the module `id`.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- ca120cc: Every settings group a module declares now has a translated heading on the Settings screen (#884). Each module's bundle gains `settingGroups.<group code>.name` in English and Polish, so a Polish operator no longer reads group headings such as _Orders_, _Carts_ or _Security / MFA_ in English. `@endora-commerce/mod-admin-notifications` and `@endora-commerce/mod-shipments` ship translation bundles for the first time: their manifests declare `i18n: { bundlesDir: 'i18n' }` and their tarballs carry `i18n/`.
- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [ff60e93]
- Updated dependencies [6f19230]
- Updated dependencies [06cf85b]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [cea1470]
- Updated dependencies [d46d414]
- Updated dependencies [73e2eec]
- Updated dependencies [29d7e90]
- Updated dependencies [7f2fa6e]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [e46d233]
- Updated dependencies [58a1632]
- Updated dependencies [b476f44]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [5cbffb9]
- Updated dependencies [c01aaa3]
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [fc7db4c]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [6d1d284]
- Updated dependencies [974be57]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/page-builder-admin@0.110.0
  - @endora-commerce/admin-kit@0.110.0
  - @endora-commerce/email-components@0.110.0
  - @endora-commerce/page-builder-core@0.110.0

## 0.109.0

### Minor Changes

- 0e33ca9: A newsletter signup block that subscribes through the platform's own newsletter module.

  - `newsletter.Signup` is declared by `@endora-commerce/mod-newsletter` (category _Forms_, English and Polish labels, 14 translatable texts) and rendered by `@endora-commerce/cms-components` (exported as `Signup`, with `NEWSLETTER_SUBSCRIBE_PATH` and `NEWSLETTER_SIGNUP_MAX_TOPICS`). It has a heading, text, e-mail label and placeholder, button label, up to 12 topics mapped to newsletter tag codes (optionally required), a consent text, a layout and translatable outcome messages. The form posts to the storefront path `/newsletter/subscribe`, works without JavaScript (the outcome is read back from the page URL, and the visitor lands back on the anchor of the `cms.Section` the block stands in) and, with JavaScript, submits in place and keeps the typed address. Subscriptions are recorded with `source: 'cms-block'`, the consent time and the chosen tags. The block disappears from the editor and the storefront when the newsletter module is off.
  - **A storefront must provide the `/newsletter/subscribe` route handler** for the block to work; the reference storefront ships one. To show the outcome without JavaScript, pass `location` (`{ path, query }`) to `CmsRenderProvider`; blocks read it with the new `useCmsRenderLocation()`.
  - `cms.NewsletterSignup` is kept unchanged for forms that post to an external newsletter service, and is relabelled **"External newsletter form"** in the block list. It adds an optional consent checkbox (`showConsent`, off by default, with an inline rich-text `consentLabel`); stored forms render as before.

- 61fc321: The storefront language is part of the URL path (`/pl/p/wiertarka`, `/en/p/drill`, issue #396).

  **Upgrade note for operators: existing sales channels keep their addresses.** The migration
  `Migration20261029T152922CoreSalesChannelsPrefixDefaultLanguage` adds the per-channel setting
  _Prefix the default language in URLs_ and switches it **off** on every channel that exists when it
  runs, so default-language URLs stay unprefixed; channels created later start **on**. To adopt
  prefixes for the default language too, switch _Prefix the default language in URLs_ on in
  _Sales channels_ → the channel. Other languages are prefixed either way: a former
  `/p/<key>?lang=<L>` link answers a permanent redirect to `/<prefix>/p/<key>`. A CMS page whose slug
  starts with a channel language prefix can no longer be saved.

  `@endora-commerce/contracts`:

  - New: `channelUrlLanguages`, `channelUrlLanguageAliases`, `storefrontPagePath`,
    `storefrontPagePathFor`, `storefrontDefaultPath`, `channelUrlLanguageSchema`,
    `channelUrlLanguageAliasSchema`, `URL_LANGUAGE_PREFIX_PATTERN`, types `ChannelUrlFacts`,
    `ChannelUrlLanguage`, `ChannelUrlLanguageAlias`; `productDefaultPath(key)`.
  - **`productPath` takes the channel's URL facts and never appends `?lang=`:**
    `productPath({ key, languageCode, channelDefaultLanguage })` (`/p/drill?lang=en-US`) becomes
    `productPath({ key, languageCode, channel })` (`/en/p/drill`), where `channel` is any
    `{ languages, defaultLanguage, prefixDefaultLanguage }` — the cached channel satisfies it.
  - `productKeyResolutionSchema`'s `redirect` requires `permanent` (`false` for a key of another
    channel language, answered 307); `productPagePathsSchema` requires `xDefault`.
  - Sales channel shapes carry `prefixDefaultLanguage` (create defaults to `true`); the public
    channel read answers `prefixDefaultLanguage`, `urlLanguages` and `urlLanguageAliases`.
  - `cmsPageUrl` (163 R24) takes the channel's URL facts and composes the prefixed path:
    `cmsPageUrl({ path, languageCode, channelDefaultLanguage })` (`/about-us?lang=en-US`) becomes
    `cmsPageUrl({ path, languageCode, channel })` (`/en/about-us`). The resolved CMS page's `url` and
    `alternates`, and the storefront page index, therefore carry each language's own slug under its
    prefix.
  - `CmsPageRecord` gains optional `languages` and `translations` (the `seo` sitemap lists each
    language at its own slug); `cmsPageSummarySchema` gains an optional
    `shadowedByLanguagePrefix` (any of the page's slugs, per-language ones included).

  Emitters (catalog, seo sitemap, product feeds, organizations, customers, newsletter, comparisons,
  mfa, invoices) compose prefixed storefront URLs; the product feed `link` uses the product's key in
  the feed language; the invoice e-mail links the storefront order page; the admin password reset
  links `/password-reset/confirm`. `cms-components` localizes block links through the render
  context's `localizePath`.

- ecdd2f7: `newsletter.Signup` picks its topics from the newsletter's tags and can collect subscriber attributes.

  - **Topics:** in the admin, a topic's tag is chosen by name from the newsletter's tags (`GET /api/v1/admin/newsletter/tags`); the block still stores the tag code. A stored code the list does not hold stays selected, and without the list (no `newsletter:read`, the module off) the code is typed as before.
  - **Subscriber attributes (new, optional `attributes`):** up to 10 of the newsletter's custom fields, rendered after the e-mail field and before the topics — a yes/no field as a checkbox, a text, number or date field as the matching input (text at most 500 characters). Each item stores `key`, `type` and `fieldLabel` (picked together in the admin from `GET /api/v1/admin/newsletter/custom-fields`; typed as a key and a type select elsewhere), plus an optional `label`, `placeholder` (not for a yes/no field) and `required`. The form posts `attr.<key>` and one hidden `attrSpec` per attribute; a required attribute left empty is refused in the browser and by the storefront handler with the new `fields` reason, whose message is the block's `messages.fields`, else the page language's text (`CmsRenderProvider`'s new optional `newsletterSignupText`), else English. With no attributes the block's markup is unchanged.
  - `@endora-commerce/page-builder-admin` exports `createNewsletterTagCodeField`, `createNewsletterCustomFieldField`, their controls and `withNewsletterAttributePick`; `mod-cms` swaps them into the block in its editor.
  - `mod-newsletter` declares `attributes[].label`, `attributes[].placeholder` and `messages.fields` as translatable, and ships the new field labels in English and Polish.

### Patch Changes

- 0e33ca9: The dark scheme's decorative backdrop can be given as a URL, `cms.Tabs` can keep its tab bar in one scrolling line, and a `cms.Column` can distribute its blocks vertically and reorder them per breakpoint.

  Nothing changes for a page that does not use them: the default markup and look are the ones the blocks had.

  - **Backdrop by URL.** The brand tokens' schemes gain an optional `decorativeUrl`, validated by the new `brandMediaUrlSchema` and `BRAND_MEDIA_URL_RE` in `@endora-commerce/contracts`. It accepts an `https:` URL, or a path starting with `/`, of up to 2048 characters, with no quotes, parentheses, backslashes, angle brackets or whitespace. The library asset (`decorativeAssetId`) wins when both are set. `brandTokensToCss` takes a new `mediaUrl` option, which rebases a `/path` (the storefront and the admin pass their API origin). It checks the stored value again and writes it as an escaped CSS string. The brand screen has a **Decorative backdrop URL** field under the dark scheme's asset picker. `@endora-commerce/page-builder-core/brand-tokens` re-exports `BRAND_MEDIA_URL_RE`.
  - **Scrolling tab bar.** `cms.Tabs` gains `barOverflow: 'wrap' | 'scroll'`. Unset, it wraps as before. `scroll` adds `cmsc-pb-tabs--scroll` and keeps the bar in one line that scrolls sideways inside the block, with scroll snapping and no page overflow. The roles and the keyboard model are unchanged. A tab chosen with the pointer is scrolled into the bar's view. The tab focus ring (`.cmsc-pb-tabs__tab:focus-visible`), lost in an earlier stylesheet edit, is restored.
  - **Column distribution.** `cms.Column` gains `distribute`: `'start'` (the default), `'center'`, `'end'`, `'space-between'` or `'last-to-bottom'`. It is written as `data-pb-distribute`. The column's published block slot now carries the class `cmsc-pb-column-stack`.
  - **Block order per breakpoint.** `withHideOn` offers `stackOrder`: `'auto'`, `'first'`, `'1'`–`'6'` or `'last'`, one value per breakpoint, on the Responsive tab. The field appears only when the block's parent is in the new `BLOCK_ORDER_PARENTS` export (`['cms.Column']`), through a `resolveFields` it now adds to every wrapped block, so no block's static fields change. The value is written on the wrapper as `data-pb-order` and `--pb-order(-md|-lg)`, and the stylesheet reads it as the CSS `order`. Only the visual order changes: the DOM and focus order stay the stored order. `STACK_ORDER_VALUES` and the `StackOrder` type are exported.

  The `cms`, `catalog`, `blog` and `newsletter` bundles carry the English and Polish labels.

- 0e33ca9: The page builder's settings panel speaks one language: one switch for every on/off setting, and every label translated — the settings every block shares translated once.

  Nothing stored changes: a switch stores the same `true` / `false` the Yes/No choices stored.

  - `@endora-commerce/page-builder-core` exports `createToggleField({ label, defaultValue?, metadata? })` — a `role="switch"` button inside its label, operable by pointer and keyboard, showing the block's default while the prop is unset; with the responsive metadata it edits the breakpoint the Responsive tab selects — and `ToggleSwitch` for a custom control's own on/off setting. Every Yes/No radio of the bundled blocks, the row's "Clip content", a video's autoplay, muted, loop and controls, a carousel's loop, autoplay and equal heights, its arrows and dots (now **Show arrows** / **Show dots**), the border's **Show border**, the section reveal's desktop-only, a media-and-text video's autoplay and a link's **Open in new tab** are switches.
  - Shared fields carry their key: `withSharedFieldLabel(key, field)`, `sharedFieldLabel(field)` and `PAGE_BUILDER_SHARED_FIELD_KEYS` (editor name, Hide on, order in the column, box spacing, border, background, rounded corners, shadow, colour, typography, minimum height). The admin translates such a field from the `core` bundle's `pageBuilder.sharedFields.<key>` after the block's own key and before the English; a block that relabels a shared field keeps its own key. `applyPageBuilderTranslations` takes the shared resolver as a fifth argument, and translates the options a custom field carries.
  - The words inside the page builder's controls — spacing, border (a border side now labels its **Width (px)**, **Style** and **Color**), the per-breakpoint hints, the editor's name, the background control and the asset picker — come from the `core` bundle in English and Polish.
  - `withHideOn` puts **Hide on** back when a block's own `resolveFields` returns a field set without it (the heading, row, table and map had lost it).
  - Every bundled block's field and option labels resolve in Polish; the block keys are in the declaring module's bundle (`cms`, `catalog`, `blog`, `newsletter`), the shared ones in `core`. Labels use US spelling (**Color scheme**, **Center**), one wording (**Email**, **Alt text**, **Minimum height**, "Custom … (px)", **Rounded corners**), and side choices read **Left / Right**.

- 3ccf23b: The newsletter sign-up block gains layout options: the button inside the field, topic columns and a visually hidden e-mail label.

  Unset, the form looks as before; the posted fields never change.

  - `buttonPlacement: 'inside'` puts the submit button inside the e-mail field's box, with `fieldShape` rounded (default) or `pill`.
  - `topicsColumns` (1–4) lays the topic checkboxes out as a grid of columns.
  - `hideEmailLabel` hides the e-mail label visually; it stays the field's label for screen readers.

- 3ccf23b: The product listings' header lead look.

  Nothing changes for content that does not use them: every new option is optional, and a block saved before renders the same markup.

  - **Product grid and product slider.** `leadSize` / `leadSizePx` (per breakpoint), `leadWeight` and `leadColor` for the header's lead, as the latest posts block's lead.
  - The editor fields carry English and Polish labels.

- 3ccf23b: Icon choices and a per-breakpoint feature layout: the feature list's icon position and item widths, a newsletter sign-up button icon, and the download tile's icon button glyph.

  Nothing changes for content that does not use them: every new option is optional, and a block saved before renders the same markup.

  - **Feature list.** `iconPosition` takes a value per breakpoint, so the icon can sit beside the title on one breakpoint and above it on another; one stored position keeps its meaning. An item's `span` (1–12) sets its width in columns of 12 on desktops. The other items keep their share of the columns.
  - **Newsletter sign-up.** `buttonIcon`, an icon from the catalog, shows after the button's label.
  - **Download tile.** `iconButtonIcon`, an icon from the catalog, replaces the round icon button's glyph. Left empty, the tile shows the download arrow, or the onward arrow for a link.
  - **Icon catalog.** Adds `cloudDownload`.
  - The editor fields carry English and Polish labels.

- ecdd2f7: A subscriber's custom-field value is stored only when it matches the field's type.

  - **Behaviour change:** the merge shared by the public `POST /api/v1/newsletter/subscribe`, the admin's subscriber create and the signed-in self subscribe used to keep any value whose key is a defined custom field, so a text could land in a number field. It now also checks the type — yes/no → a boolean, number → a finite number, date → an existing `YYYY-MM-DD` date, text → a string of at most 500 characters; `null` still clears a value — and drops a value that does not match. Nothing is refused: the request succeeds and the valid values are stored, as an unknown key was already dropped before.

- bd7968e: Every sidebar screen of these eight modules can now be found from the command palette (⌘K / CTRL+K), with English and Polish labels and search keywords. Each action carries the permission code of the screen it opens, so the palette never offers a screen the operator is refused.

  - `@endora-commerce/mod-catalog` declares `open-attribute-sets`, `open-attachment-types` and `open-bulk-operations` (`catalog:read`).
  - `@endora-commerce/mod-crm` declares `open-crm-tags` and `open-crm-workflow` (`crm:configure`).
  - `@endora-commerce/mod-inventory` declares `open-warehouses`, `open-low-stock` and `open-stock-notifications` (`inventory:read`), and `import-stock` (`inventory:write`).
  - `@endora-commerce/mod-newsletter` declares `open-newsletter-tags` and `open-newsletter-blocks` (`newsletter:read`), and `open-newsletter-provider` (`newsletter:write`).
  - `@endora-commerce/mod-orders` declares `new-order` for the order-entry form (`orders:write`).
  - `@endora-commerce/mod-projects` declares `open-project-roles` and `open-project-loss-reasons` (`projects:configure`).
  - `@endora-commerce/mod-promotions` declares `open-promotion-rules` (`promotions:read`).
  - `@endora-commerce/mod-settings` declares `open-setting-groups` (`settings:read`) and `clear-cache` (`settings:write`).

- d86466f: The command-palette actions of the content and marketing modules (`analytics`, `assets_library`, `blog`, `cms`, `google_analytics`, `google_tag_manager`, `linkedin_ads`, `megamenu`, `meta_ads`, `newsletter`, `pwa`, `seo`, `transactional_emails`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- Updated dependencies [42b1038]
- Updated dependencies [5d192d3]
- Updated dependencies [9b45768]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [c3165da]
- Updated dependencies [0e33ca9]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
- Updated dependencies [50338a6]
- Updated dependencies [0e33ca9]
- Updated dependencies [22604fa]
- Updated dependencies [0e33ca9]
- Updated dependencies [9ff8307]
- Updated dependencies [0e33ca9]
- Updated dependencies [07f3764]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [ea892d5]
- Updated dependencies [678fed1]
- Updated dependencies [dcbd154]
- Updated dependencies [a76d6ee]
- Updated dependencies [22604fa]
- Updated dependencies [9a38360]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [bdef54c]
- Updated dependencies [1b4f2b7]
- Updated dependencies [d560d58]
- Updated dependencies [dd6deb2]
- Updated dependencies [3f697a3]
- Updated dependencies [df0a90e]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [3ea1249]
- Updated dependencies [476c5aa]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [1b1c43e]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [a166cfd]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [eeed924]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [42189ce]
- Updated dependencies [d9053a7]
- Updated dependencies [23489bf]
- Updated dependencies [f40ce92]
- Updated dependencies [55864a1]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
- Updated dependencies [1846755]
  - @endora-commerce/admin-kit@0.109.0
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/page-builder-admin@0.109.0
  - @endora-commerce/page-builder-core@0.109.0
  - @endora-commerce/email-components@0.109.0

## 0.108.0

### Patch Changes

- 3a9dc6e: Raise `nodemailer` to `^10.1.4` (the lockfile resolves 10.2.1). This version tightens address parsing, strips credentials from a cross-origin redirect and caps the work one message can cause the mailer to do. The pool and content-stream behaviour changes in 10.1.0 do not apply here, because both modules build a plain, unpooled transport and send string bodies.
- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
- Updated dependencies [9434cbc]
- Updated dependencies [87ac085]
- Updated dependencies [87f673d]
- Updated dependencies [ad341ed]
- Updated dependencies [e1b173f]
- Updated dependencies [ef1318e]
- Updated dependencies [f42bbaf]
- Updated dependencies [c781cd6]
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [172597c]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
- Updated dependencies [53e88c7]
- Updated dependencies [8e10ba1]
- Updated dependencies [eda7da8]
- Updated dependencies [359ee2b]
- Updated dependencies [8f0fd0e]
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [6177c81]
- Updated dependencies [2effab9]
- Updated dependencies [c8b20f6]
- Updated dependencies [29180cd]
- Updated dependencies [0f09369]
- Updated dependencies [52884d6]
- Updated dependencies [0071cd7]
- Updated dependencies [3e949eb]
- Updated dependencies [403ccc1]
- Updated dependencies [2b8bd26]
- Updated dependencies [8a2fc1b]
- Updated dependencies [ec14b96]
- Updated dependencies [a4cd906]
- Updated dependencies [3a9dc6e]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [4a05f32]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0
  - @endora-commerce/admin-kit@0.108.0
  - @endora-commerce/page-builder-admin@0.108.0
  - @endora-commerce/page-builder-core@0.108.0
  - @endora-commerce/email-components@0.108.0

## 0.107.0

### Minor Changes

- dd9ab59: Campaign e-mails can carry open and click tracking, switched on by an operator. When it is on
  and a campaign is sent, each recipient's message gets an invisible 1×1 image and its absolute
  `http(s)` links are routed through the click redirect, each with a signed token bound to the recipient's send record, a link id
  (`link-1`, `link-2`, … in document order) and the link's destination. `mailto:`, `tel:`, in-page
  anchors, relative links and the module's own unsubscribe and confirmation links are left as they
  are; the plain-text part is sent unchanged. The per-campaign opened and clicked counts and the
  per-link clicks reflect what recipients do while tracking is on.

  The two public trackers take their token in the query string, because a signed token is longer
  than the router's 100-character path-parameter limit and the path form was answered `414`
  before reaching the handler:

  - `GET /api/v1/newsletter/o/:token.gif` is now `GET /api/v1/newsletter/open.gif?token=<token>`
  - `GET /api/v1/newsletter/c/:token?u=<url>` is now `GET /api/v1/newsletter/click?token=<token>&u=<url>`

  The click redirect still leads only to the destination its token binds, sends a mismatching
  destination to the storefront home page and answers an invalid or missing token `410`.

  Two new settings in the Newsletter group, `newsletter.tracking.opens_enabled` and
  `newsletter.tracking.clicks_enabled`, switch the two kinds of tracking independently. Both
  default to off, so an instance sends campaigns untracked until an operator switches them on; they
  can be set per sales channel, and are labelled in English and Polish on the
  Settings screen. A campaign with `trackingEnabled: false` is sent without either. Automation
  e-mails are not tracked. `NEWSLETTER_SETTING_CODES` in `@endora-commerce/contracts` gains
  `TRACKING_OPENS_ENABLED` and `TRACKING_CLICKS_ENABLED`.

### Patch Changes

- 248a9df: Routes a visitor reaches before signing in, or that arrive with no storefront channel, declare
  `salesChannelAccess: 'open'` and stay reachable when an operator closes a sales channel to
  anonymous visitors: administrator sign-in and sign-out, second-factor verification and set-up
  tickets and federated sign-in (both surfaces), `GET /api/v1/i18n/config`, the dictionary reads the
  registration form uses, the crawler policy, product-feed downloads by token, and the newsletter
  confirmation, unsubscribe and tracking links.
- ad55813: E-mail HTML previews are drawn in sandboxed frames that do not run scripts: the e-mail editor's full preview and the newsletter campaign preview carry `sandbox=""`, and the e-mail editor's inline preview of an embedded block or template is drawn in a script-less frame sized to its content instead of being injected into the editor's document. The inline frame's title is the new `core` key `pageBuilder.emailPreview.embedTitle` (English and Polish).
- 4f9daef: The newsletter click tracker (`GET /api/v1/newsletter/c/:token?u=<url>`) redirects only when its
  token verifies, and only to the `u` destination the token was minted for: a click token now binds
  its destination through a `urlHash` claim signed into it at send time. A token that does not
  verify answers `410`; a valid token that binds no destination, or whose binding does not match
  `u`, records the click and lands on the storefront home page.
- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [248a9df]
- Updated dependencies [b8adc7f]
- Updated dependencies [86a88fd]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [2933bf0]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [a57515b]
- Updated dependencies [4f9daef]
- Updated dependencies [5865c59]
- Updated dependencies [7d2d00f]
- Updated dependencies [e9a92b9]
- Updated dependencies [d76291d]
- Updated dependencies [1525d86]
- Updated dependencies [ad55813]
- Updated dependencies [ad55813]
- Updated dependencies [4e82450]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/admin-kit@0.107.0
  - @endora-commerce/contracts@0.107.0
  - @endora-commerce/platform@0.107.0
  - @endora-commerce/page-builder-admin@0.107.0
  - @endora-commerce/page-builder-core@0.107.0
  - @endora-commerce/email-components@0.107.0

## 0.106.0

### Patch Changes

- da5d205: Fix NewsletterAutomationService detail responses to include salesChannelId as null when no sales channel is assigned, including after a database reload.
- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/admin-kit@0.106.0
  - @endora-commerce/page-builder-admin@0.106.0
  - @endora-commerce/page-builder-core@0.106.0
  - @endora-commerce/email-components@0.106.0

## 0.105.0

### Patch Changes

- 0184be5: An e-mail that was only written to the server log is no longer reported as sent. On an instance
  with no `SMTP_URL` the console mailer logs the message and used to answer `{ status: 'sent' }`,
  and the transactional e-mail service answered a constant `sent` of its own, so every module that
  records or reports a delivery recorded one that did not happen.

  **Breaking for a consumer of the two port types — three unions gain a member:**

  - `EmailMailerSendOutcome` gains `{ status: 'logged' }`. The console mailer answers it instead of
    `sent`; the SMTP mailer and `InMemoryMailer` still answer `sent`.
  - `TransactionalSendOutcome` gains `{ status: 'logged' }`, and `TransactionalEmailSender.send`
    passes the transport's `logged` on. A transport's `suppressed` (an already accepted message id)
    is still answered as `sent`, as before.
  - `emailDeliveryStatusSchema` / `EmailDeliveryStatus` gain `'logged'`, and
    `invoiceEmailNotSentReasonSchema` / `InvoiceEmailNotSentReason` gain `'logged'`.

  What to do: code with an exhaustive `switch` over one of these unions, or that passes
  `outcome.status` into a closed union of its own, stops compiling until it handles `logged`; code
  that reads `outcome.reason` after `outcome.status !== 'sent'` must narrow to
  `outcome.status === 'suppressed'` first, because `logged` carries no reason. Code that compares
  with `=== 'sent'` keeps compiling and now treats a logged message as not sent. `logged` is not a
  failure and there is nothing to retry: the same call would log the message again. An own
  implementation of `EmailMailerPort` or `TransactionalEmailSender` needs no change.

  What changes on an instance without a mail server:

  - `email_deliveries` rows are written with `status = 'logged'` instead of `'sent'`. The column is
    a plain `varchar(16)`, so there is no migration; rows written earlier keep `sent`.
  - The order, return, payment-status, shipment and invoice e-mail results answer
    `{ sent: false, reason: 'logged' }`, each with its usual "was not sent" log line. Issuing an
    invoice or re-sending its e-mail from the Admin UI says the e-mail was not sent because no mail
    server is configured, in English and Polish (`invoices.emailNotSent.logged`).
  - A CRM Event reminder is recorded as delivered to the bell alone — or as undeliverable when the
    bell is unavailable too — instead of "bell and e-mail".
  - `POST /api/v1/organizations/register` answers `emailVerificationSent: false` when the
    verification e-mail went through the in-code builder and was only logged.

  No setting, permission or migration changes.

- de4b41d: Previewing or sending a newsletter campaign that has no sales channel no longer fails. The channel
  of such a campaign is read back from the database as `undefined` rather than `null`, and that value
  was handed unchanged to the branding source, whose settings read refuses anything that is neither a
  channel id nor `null` — so the preview answered `500`, and the send of the same campaign, and every
  send step of an automation with no sales channel, failed the same way. It showed only in a
  deployment that contributes e-mail branding, which the default one does.

  A campaign or automation with no sales channel is now previewed and sent with the **default** sales
  channel's logo and accent colour. One that has a sales channel is unaffected.

  No API, setting or permission changes.

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [202f0d9]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [79bd849]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [bdb823b]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0
  - @endora-commerce/admin-kit@0.105.0
  - @endora-commerce/page-builder-admin@0.105.0
  - @endora-commerce/page-builder-core@0.105.0
  - @endora-commerce/email-components@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies [32775d5]
- Updated dependencies [2f95785]
- Updated dependencies [32775d5]
- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
- Updated dependencies [9d6dfbc]
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/page-builder-admin@0.104.0
  - @endora-commerce/page-builder-core@0.104.0
  - @endora-commerce/platform@0.104.0
  - @endora-commerce/email-components@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/email-components@0.103.1
  - @endora-commerce/page-builder-admin@0.103.1
  - @endora-commerce/page-builder-core@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Minor Changes

- d0e76fd: Newsletter campaigns and automations render the e-mail blocks other modules contribute through `emailBlockRendererRegistry`, under the same rules as transactional e-mail: a switched-off module's block contributes nothing, and a renderer that throws is logged and does not stop the message. Adds the `pageBuilder.blockPreview.unavailable` string (English and Polish).

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/email-components@0.103.0
  - @endora-commerce/page-builder-admin@0.103.0
  - @endora-commerce/page-builder-core@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Minor Changes

- 255b60b: The page builder's editor peer moves from `@measured/puck` to `@puckeditor/core`. Puck renamed
  its package at 0.21 (`npm install @measured/puck` now prints _"Puck has moved"_), and these
  packages now import `@puckeditor/core` 0.23 — the code, the types and the stylesheet
  (`@puckeditor/core/puck.css`).

  **What a consumer changes.** If your project declares the editor itself — an admin application
  that bundles `@endora-commerce/page-builder-admin`, `@endora-commerce/mod-cms` or any of the
  modules above, or a storefront rendering pages through `@endora-commerce/cms-components`:

  ```bash
  pnpm remove @measured/puck
  pnpm add @puckeditor/core@^0.23.0
  ```

  and rename the specifier in any import of your own (`'@measured/puck'` → `'@puckeditor/core'`,
  `'@measured/puck/puck.css'` → `'@puckeditor/core/puck.css'`). A project scaffolded with
  `create-endora-commerce` / `endora new instance` gets the new name at its root from this release
  on; an existing instance renames the one line in its root `package.json`. Leaving
  `@measured/puck` installed does not satisfy the peer — the two names are different packages —
  so a bundler resolves `@puckeditor/core` to nothing and the editor fails to build.

  **Stored content is unchanged.** Puck 0.21–0.23 changed no part of the page data shape: CMS
  pages, blocks, templates, blog bodies, e-mail templates, newsletter blocks and invoice templates
  persisted under 0.20 render and edit as they did, with no migration and no read-time adapter.

  **The editor looks and behaves as it did.** Three 0.21–0.23 defaults that reshape the editor are
  pinned back for every builder host through new exports of `@endora-commerce/page-builder-core/editor`:
  `withPuckLegacySideBar(plugins)` keeps the stacked Components + Outline side bar instead of the
  0.21 Plugin Rail, `PUCK_LEGACY_VIEWPORTS` keeps the 0.20 Small / Medium / Large viewports without
  the 0.21 full-width one (the CMS host keeps passing its own breakpoints), and `PUCK_LEGACY_DND`
  keeps the 0.20 fluid drag-and-drop instead of the 0.23 insertion line. A host of your own built on
  these packages can pass the same three to its `<Puck>`.

  `@puckeditor/core` 0.23 requires Node 20 or later, below this platform's own floor (22.17).

### Patch Changes

- 489a0b6: Documentation: migrations are now named by the file that actually ships. The pages cited
  migrations by a retired numbering (`024_settings_init.ts`, "migration 102", `080_returns_init.ts`
  and others), which matches no file in any package. Each reference now gives the real
  timestamped filename, such as `20260611T140346_catalog_product_value_overrides_init.ts`, and
  says which module owns it where that is a different module. The organizations page also no
  longer claims that the `suspended` → `blocked` migration writes an audit-log entry: it writes
  an explanatory `blocked_reason` on each remapped row.
- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [255b60b]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/page-builder-core@0.102.0
  - @endora-commerce/page-builder-admin@0.102.0
  - @endora-commerce/email-components@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/admin-kit@0.101.1
  - @endora-commerce/contracts@0.101.1
  - @endora-commerce/email-components@0.101.1
  - @endora-commerce/page-builder-admin@0.101.1
  - @endora-commerce/page-builder-core@0.101.1

## 0.101.0

### Patch Changes

- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0
  - @endora-commerce/email-components@0.101.0
  - @endora-commerce/page-builder-admin@0.101.0
  - @endora-commerce/page-builder-core@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2
  - @endora-commerce/email-components@0.100.2
  - @endora-commerce/page-builder-admin@0.100.2
  - @endora-commerce/page-builder-core@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1
  - @endora-commerce/email-components@0.100.1
  - @endora-commerce/page-builder-admin@0.100.1
  - @endora-commerce/page-builder-core@0.100.1

## 0.10.8

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.10.7

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/admin-kit@0.9.7
  - @endora-commerce/page-builder-admin@0.9.7
  - @endora-commerce/page-builder-core@0.9.7
  - @endora-commerce/platform@0.13.3

## 0.10.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/page-builder-admin@0.9.6
  - @endora-commerce/page-builder-core@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.10.5

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [67dfca3]
- Updated dependencies [f89d305]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/admin-kit@0.9.5
  - @endora-commerce/email-components@0.9.5
  - @endora-commerce/page-builder-admin@0.9.5
  - @endora-commerce/page-builder-core@0.9.5
  - @endora-commerce/platform@0.13.1

## 0.10.4

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [e67a074]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/platform@0.13.0
  - @endora-commerce/admin-kit@0.9.4
  - @endora-commerce/page-builder-admin@0.9.4
  - @endora-commerce/page-builder-core@0.9.4

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3
  - @endora-commerce/page-builder-admin@0.9.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2
  - @endora-commerce/page-builder-admin@0.9.2
  - @endora-commerce/page-builder-core@0.9.2

## 0.10.1

### Patch Changes

- 8f61a6b: Every published package now ships its own `LICENSE` and `README.md`.

  npm force-includes a file named `LICENSE` into the tarball exactly as it does `README.md`,
  whatever `files` says, so the text has to be in the package directory and not only at the
  repository root — `LICENSE-COMMERCIAL.md` states that rule and, until this release, no package
  obeyed it. Measured on `master`: **0** of the 82 publishable packages carried a `LICENSE` and
  **14** carried a `README.md`, so every tarball shipped without licence text and 68 registry
  pages would have rendered empty.

  Both files are **generated**, by `pnpm --filter backend run manifests:generate`, and refused
  when stale by `manifests:check` in the `quality` job:
  - the `LICENSE` is the repository's root `LICENSE`, copied verbatim — the same single source
    the `license: MIT` field is already rendered from. A package that declares a licence of its
    own in the `SEE LICENSE IN <file>` form is skipped and keeps the file it names.
  - the `README.md` is rendered from what the package's own manifest declares: its description,
    its module id where it has one, every published subpath with what that layer holds, its peer
    dependencies with the optional ones marked, the locales its `i18n/` carries and what the
    tarball ships. A `README.md` **without** the generated marker on its first line is a human's
    and is never rewritten — the fourteen that existed are untouched.

  Five module packages also get their npm description back. `@endora-commerce/mod-blog`,
  `mod-credit-limits`, `mod-dhl-parcel`, `mod-google-analytics` and `mod-quote-requests` carried
  the note written when they were moved out of `backend/src/modules` — _"the first module to
  leave backend/src/modules … the manifest id stays identity of record"_ — as the sentence a
  registry shows under the package name. Each now carries the sentence its own module manifest
  declares, which is where `descriptionFor` seeds one from in the first place.

  No API changes, no new dependency, no behaviour change: what moves is what the tarball carries
  and what a package page says.

- Updated dependencies [4915024]
- Updated dependencies [8f61a6b]
- Updated dependencies [6b2ed26]
- Updated dependencies [55fc950]
  - @endora-commerce/contracts@0.12.0
  - @endora-commerce/admin-kit@0.9.1
  - @endora-commerce/email-components@0.9.1
  - @endora-commerce/page-builder-admin@0.9.1
  - @endora-commerce/page-builder-core@0.9.1
  - @endora-commerce/platform@0.11.1

## 0.10.0

### Minor Changes

- 0eeb9b5: Require Node >= 22.18.0.

  The previous floor was 22.17.0, which MikroORM 7 sets. 22.18.0 is the first release that
  strips TypeScript types without a flag, and that is what loads a deployment's overlay module:
  in a scaffolded instance `apps/` is outside every compiled member, so the unit the platform
  `import()`s is the client's own `.ts`. On 22.17.x that import throws
  `ERR_UNKNOWN_FILE_EXTENSION` and the process dies before it listens. Emitting a `.js` beside
  the client's source was measured and refused — the overlay loader resolves `.js` before `.ts`
  while the divergence derivation admits both, so the sibling doubles every seam site in the
  report.

  Derived by probing 22.17.0, 22.17.1, 22.18.0 and 22.19.0 against a `.ts` module imported with
  no flag; 22.18.0 is the lowest that loads it.

  If you run 22.17.x, upgrade to 22.18 or later. Nothing else in these packages changed.

### Patch Changes

- Updated dependencies [c7b3512]
- Updated dependencies [c9a64de]
- Updated dependencies [0eeb9b5]
  - @endora-commerce/platform@0.11.0
  - @endora-commerce/admin-kit@0.9.0
  - @endora-commerce/contracts@0.11.0
  - @endora-commerce/email-components@0.9.0
  - @endora-commerce/page-builder-admin@0.9.0
  - @endora-commerce/page-builder-core@0.9.0

## 0.9.1

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2
  - @endora-commerce/page-builder-admin@0.8.2
  - @endora-commerce/page-builder-core@0.8.2

## 0.9.0

### Minor Changes

- 6c8d958: Eight migration statements move to the module whose dependency closure guarantees the table they
  name (D-226, `specs/120-migration-closure-bridge-ownership/` Phase 3).

  A migration may name a table only if its own module creates it, a module in its transitive manifest
  `dependencies` closure creates it, or the platform creates it. Where that did not hold, an instance
  that omitted the creating module could not migrate a fresh database at all — the failure this rule
  was ruled from was `relation "cms_pages" does not exist`.

  **No class is renamed and no stamp moves.** `mikro_orm_migrations` persists the migration class name
  and holds no checksum (measured on `@mikro-orm/migrations@6.6.13`), so a database that has applied
  one of the reduced bodies is offered nothing from it. What an upgrading consumer receives is the
  five new migrations below, each written idempotently, each a no-op against a database that already
  has the object and the real change against a fresh one. Measured on a database migrated at the
  previous revision: exactly five pending, every table's `pg_class` OID unchanged after applying
  them, and the resulting schema byte-identical to the previous revision's fresh schema.

  **`@endora-commerce/platform`** — two frozen bodies lose statements they could never have been
  ordered for, the platform declaring no dependencies and so never being orderable after a module's
  table. `Migration20260430T170044CoreSalesChannelsPromote` no longer adds `quote_requests.sales_channel_id`,
  its foreign key or its index. `Migration20260717T134752CoreTenantScopeIndexes` is now **empty** —
  all three of its indexes were on module-owned tables — and the class stays, because its name is on
  `BASELINE_MIGRATIONS` and removing it would move seventy frozen positions.

  **`@endora-commerce/mod-quote-requests`** — new `Migration20260912T125614QuoteRequestsQuoteRequestChannelAttribution`:
  the `sales_channel_id` column, its `ON DELETE RESTRICT` foreign key and its index, `add column if not exists`
  with the constraint add guarded by a `pg_constraint` probe. The column is still NULLABLE.

  **`@endora-commerce/mod-analytics`** — new `Migration20260912T125655AnalyticsEventsTenantScopeIndexes`:
  the two tenant-key indexes on `analytics_events`, verbatim and `if not exists`.

  **`@endora-commerce/mod-newsletter`** — new `Migration20260912T125702NewsletterSubscriberTenantScopeIndex`:
  the tenant-key index on `newsletter_subscribers.customer_account_id`, verbatim and `if not exists`.

  **`@endora-commerce/mod-cms`** — new `Migration20260912T125709CmsPageBodyAssetRefIndex`: the GIN
  index on `cms_pages.body`. It exists for `assets_library`' reference-protection scan and now lives
  with the table it is on; `cms` declares `assets_library` and not the other way round, so this is the
  only direction in which the closure holds.

  **`@endora-commerce/mod-assets-library`** — `Migration20260505T102206AssetsLibraryInit` no longer
  creates that index. An instance installing this package without `cms` no longer carries a migration
  that indexes a table nothing builds.

  **`@endora-commerce/mod-inventory`** — new `Migration20260912T125716InventoryOrganizationWarehouses`:
  the `organization_warehouses` bridge, `create table if not exists`, verbatim columns, primary key and
  both foreign keys. This is D-226's bridge rule one namespace over — an always-present near side
  (`organizations`) and a switchable far side — and it has a visible consequence:
  `module:uninstall --hard inventory` now reverts this table, a hard uninstall reverting by registry
  module id.

  **`@endora-commerce/mod-organizations`** — `Migration20260611T140349OrganizationsConsolidation` no
  longer creates `organization_warehouses`. Its `warehouses` foreign key named a table this module
  neither owns nor declares, and could not declare: `inventory` already declares `organizations`.

- 8e86e55: Eleven container names a module read and nothing defaulted are now defaulted by
  the module that reads them, so a composition that contributes nothing can
  resolve every one of them.

  `@endora-commerce/platform` — `composeApp` registers two more names:
  `customerOrganizationIdResolver`, the tenth actor-shaped name, whose value
  expression reads `request.actor` and nothing else; and `newsletterTokenSecret`,
  the resolved `NEWSLETTER_TOKEN_SECRET`.

  `@endora-commerce/mod-newsletter` — `newsletterModule`'s `defaultChannelId`
  option becomes `resolveDefaultChannelId: () => Promise<string | null>`. A
  consumer composing the module through `registerModule` is unaffected; a consumer
  calling `newsletterModule` directly passes `async () => null` where it passed
  `null`. The `NewsletterBridge` interface is removed — the module reads its nine
  members itself.

  `mod-catalog`, `mod-customers`, `mod-ksef`, `mod-orders`, `mod-quote-requests` —
  each registers the names it reads. No published shape changes; a composition
  that contributes one of them still overrides the default, which is what the
  contribution window is for.

  `mod-catalog`, `mod-customers` and `mod-orders` declare new manifest edges for
  ports they now resolve themselves: `catalog` -> `search:searchReindexPort`,
  `customers` -> `admin_roles`, `orders` -> `admin_users` and `admin_roles`. Every
  one of those owners declares `activation.nonDeactivatable`, so no operator loses
  an activation control.

### Patch Changes

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [e6f053a]
- Updated dependencies [6c8d958]
- Updated dependencies [30430d1]
- Updated dependencies [6bd9ae9]
- Updated dependencies [c1d281f]
- Updated dependencies [bd596a9]
- Updated dependencies [def780b]
- Updated dependencies [97f9233]
- Updated dependencies [8e86e55]
- Updated dependencies [2fe0b8d]
- Updated dependencies [ee80d6b]
- Updated dependencies [52c2bfd]
  - @endora-commerce/platform@0.9.0
  - @endora-commerce/contracts@0.9.0
  - @endora-commerce/admin-kit@0.8.1
  - @endora-commerce/page-builder-admin@0.8.1
  - @endora-commerce/page-builder-core@0.8.1

## 0.8.0

### Minor Changes

- e27bf6c: Every package that ships scannable UI now publishes its own Tailwind `@source`
  declarations at a new `./tailwind.css` subpath.

  A host compiling this package's utility classes no longer has to know where the
  package's sources are. Import the subpath from the stylesheet that builds your
  admin, and the package names its own layers:

  ```css
  @import 'tailwindcss';
  @import '@endora-commerce/mod-blog/tailwind.css';
  ```

  `@source` resolves relative to the stylesheet that declares it, so the paths hold
  wherever the package is installed. The file is generated from the package's layer
  inventory, ships in the tarball beside `package.json`, and its `dist` line is the one
  that matters to you — the `src` line beside it is inert in a published package and
  exists so that a checkout of this repository keeps scanning source in `dev`.

  **Nothing is removed or renamed**: every existing subpath resolves exactly as before.
  What is new is the obligation on the _host_ side, and it is a build error rather than a
  silent one. Before this, a host reached these packages with a glob over the monorepo
  (`@source "../../packages/**"`), which named a directory no installed tree has —
  and Tailwind reports nothing at all about a source that matches nothing, so such a host
  built green and rendered every screen unstyled. A host that now names a package that is
  not installed gets `Can't resolve`, and one whose tarball omits the file gets
  `ERR_PACKAGE_PATH_NOT_EXPORTED`.

  `@endora-commerce/cms-components` deliberately does **not** publish this subpath. It
  ships a finished, prefixed stylesheet at `./styles.css` and must not also be scanned by
  its host.

### Patch Changes

- Updated dependencies [16a9a6d]
- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [eb01958]
- Updated dependencies [4eeb5cd]
- Updated dependencies [a6a9d30]
- Updated dependencies [016524f]
- Updated dependencies [fb2659a]
- Updated dependencies [9eb0cb6]
- Updated dependencies [7e80824]
- Updated dependencies [e1748da]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [6521134]
- Updated dependencies [089d2d4]
- Updated dependencies [e83be80]
- Updated dependencies [74a4797]
- Updated dependencies [9a5d4d2]
- Updated dependencies [a655909]
- Updated dependencies [1beac89]
- Updated dependencies [7fb0567]
- Updated dependencies [304f6d8]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [e27bf6c]
- Updated dependencies [ec09593]
- Updated dependencies [dcface9]
- Updated dependencies [40e6e96]
- Updated dependencies [d321c67]
- Updated dependencies [03dec57]
- Updated dependencies [8249bb7]
- Updated dependencies [5ba2e97]
- Updated dependencies [0222f04]
- Updated dependencies [0ab2044]
  - @endora-commerce/admin-kit@0.8.0
  - @endora-commerce/contracts@0.8.0
  - @endora-commerce/platform@0.8.0
  - @endora-commerce/email-components@0.8.0
  - @endora-commerce/page-builder-admin@0.8.0
  - @endora-commerce/page-builder-core@0.8.0

## 0.7.0

### Minor Changes

- 3eef7a2: `newsletter` and `transactional_emails` ship their admin surfaces.

  **New `./admin` subpath on two packages.** `@endora-commerce/mod-newsletter` and
  `@endora-commerce/mod-transactional-emails` each export `contributions` — an
  `AdminContributions` object — from `@endora-commerce/mod-<id>/admin`, and nothing else.
  Seventeen routes and nine sidebar entries between them, all at the paths and codes the
  hand-written host registrations carried:
  - `mod-newsletter` — `/newsletter/subscribers` (the landing route), `/newsletter/campaigns`,
    `/newsletter/campaigns/:id`, `/newsletter/campaigns/:id/stats`, `/newsletter/automations`,
    `/newsletter/automations/:id`, `/newsletter/tags` and `/newsletter/blocks` on
    `newsletter:read`; `/newsletter/campaigns/new`, `/newsletter/automations/new` and
    `/newsletter/provider` on `newsletter:write`, which is the code the API enforces on the
    `POST`s those three screens exist to make and the code the provider row already carried.
    Six sidebar rows, in the `newsletter` section at weights 100 through 600.
  - `mod-transactional-emails` — `/transactional-emails` (the landing route),
    `/transactional-emails/blocks`, `/transactional-emails/blocks/:id`,
    `/transactional-emails/templates`, `/transactional-emails/templates/:id` and
    `/transactional-emails/:code`, all on `transactional_emails:read`. Three sidebar rows, in
    the `messaging` section at weights 100, 200 and 300.

  Route components are dynamic-import factories, so a consumer's bundler emits one chunk per
  screen, and every screen resolves its design system through `@endora-commerce/admin-kit`.

  **Both packages declare `@endora-commerce/page-builder-admin` as a peer dependency**, and
  that is what makes the two a batch rather than two rows. Their whole recorded admin debt was
  six reaches into `admin/src/modules/_shared/email-builder/`; P5b published that directory as
  `@endora-commerce/page-builder-admin/email`, so the six became bare specifiers into an
  `exports` map and there was nothing left to repair. Three `newsletter` screens (the campaign
  editor, the automation builder and the block editor) and three `transactional_emails` ones
  (both fragment editors and the e-mail editor, through this module's own `EmailEditorPane`
  adapter) mount `EmailEditorPane` and `EmailVariablesProvider` from it. `manifests:generate`
  derives the peer from those specifiers; a consumer installing either package from a registry
  must be able to resolve it.

  **Two new components on `mod-transactional-emails`, both internal to its `./admin` layer.**
  `EmailBlockEditorPage` and `EmailTemplateEditorPage` each render `EmailFragmentEditor` with
  one `kind`. The admin host used to pass that as a prop from its route table
  (`element={<EmailFragmentEditor kind="block" />}`), and an `AdminRouteDeclaration.component`
  is a factory returning a module whose `default` is read — there is nowhere in a declaration
  to put an argument.

  **Three new palette actions**, replacing hand-written rows in the admin shell, with the same
  destinations, codes and keywords:
  - `mod-newsletter` — `open-newsletter-campaigns` → `/newsletter/campaigns` and
    `open-newsletter-automations` → `/newsletter/automations`, both `newsletter:read`.
  - `mod-transactional-emails` — `open-email-blocks` → `/transactional-emails/blocks`,
    `transactional_emails:read`.

  Both packages' `i18n/{en,pl}.json` gain the nav labels (`nav.subscribers.label` and its five
  siblings; `nav.transactionalEmails.label`, `nav.emailBlocks.label`,
  `nav.emailTemplates.label`) and the new actions' label and description keys, module-relative
  and in both shipped languages.

  **`@endora-commerce/mod-i18n` loses fifteen keys**: `appShell.nav.newsletter*` (six),
  `appShell.nav.transactionalEmails`, `appShell.nav.emailBlocks`, `appShell.nav.emailTemplates`
  and the six `appShell.palette.sub.*` keys the deleted palette rows named. Nothing renders
  them after this change — the labels are the two modules' own now. `appShell.section.messaging`
  and `appShell.section.newsletter` stay: the shell still owns the section taxonomy.

- f66359f: The stored Page Builder block names are namespaced, once, by five migrations.

  Each of the five table-owning modules rewrites **its own** columns — `cms` three, `blog`
  two, `transactional_emails` three, `newsletter` two, `invoices` one — with a recursive
  `pg_temp` function generated from `FROZEN_BLOCK_RENAMES`. A migration belongs to the module
  that owns the **table**, never to the module that owns the new name, so no new manifest
  `dependencies` edge arises: a block name is a string value inside a JSONB document, not a
  foreign key.

  The rewrite is **structural**: it replaces the value of a `type` property in a node position
  and nothing else. Twelve of the 74 names are ordinary English words (`Row`, `Text`, `Image`,
  `Map`, `Button`, …) that occur throughout shop content, so a textual substitution would
  corrupt a `RawHtml` block's markup and every `alt` attribute in the shop.

  It is **idempotent by construction** — every key of the map is bare and every value is
  dotted, so a second run finds nothing — and it **cannot fail on its input**: a name the map
  does not hold is left byte-identical and reported, never quarantined. `down()` applies the
  inverse over the identical walk.

  `cms` gains an operator command for the pre-flight:

  ```
  pnpm --filter backend run cli -- cms block-names
  ```

  Read-only, across all eleven columns, classifying every stored name as _will be renamed →
  new name_, _already namespaced_ or _unrecognised_. Run it before upgrading, resolve or accept
  the unrecognised set, take a backup, upgrade, and run it again: every _will be renamed_
  becomes _already namespaced_ and the unrecognised set is unchanged.

  `catalog`, `orders` and `ksef` are patch-bumped because their block declarations are now what
  the registry serves — the eight `catalog` blocks, the eight `orders` ones and
  `ksef.InvoiceSection` were previously registered as `cms`' and `invoices`'.

- 661e80d: Fourteen new packages: the **second** batch of modules to leave `backend/src/modules/`
  (feature 080, T040b). Five moved one at a time, then ten together; these fourteen are the
  same shape as the ten, and the properties below hold fourteen times over.

  **One changeset, not fourteen**, for the reason batch one gives: a changeset is written for
  the consumer of a package, and a package that did not exist a moment ago has no upgrader to
  instruct. What genuinely differs per package is its layer inventory, and that is the table.

  Every subpath is compiled output (D-164); none has a root wildcard; each package's `.` is
  its `manifest.ts`, where the generated manifest index reads the module's identity, its
  `dependencies`, its permission codes, its command-palette actions, its settings and its
  activation control.

  | Package                                     | Subpaths                         | Entities                                                                                                                                                                                                                                                                                                                                       | Migrations | Ships          |
  | ------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------- |
  | `@endora-commerce/mod-admin-notifications`  | `.`, `./backend`, `./migrations` | `AdminNotificationRead`, `AdminNotification`                                                                                                                                                                                                                                                                                                   | 1          | `dist`         |
  | `@endora-commerce/mod-api-keys`             | `.`, `./backend`, `./migrations` | `ApiKey`                                                                                                                                                                                                                                                                                                                                       | 1          | `dist`         |
  | `@endora-commerce/mod-linkedin-ads`         | `.`, `./backend`, `./migrations` | `LinkedInConversionMapping`                                                                                                                                                                                                                                                                                                                    | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-sales-channels`       | `.`, `./backend`                 | —                                                                                                                                                                                                                                                                                                                                              | —          | `dist`, `i18n` |
  | `@endora-commerce/mod-shopping-lists`       | `.`, `./backend`, `./migrations` | `ShoppingListItem`, `ShoppingList`                                                                                                                                                                                                                                                                                                             | 2          | `dist`         |
  | `@endora-commerce/mod-delivery-methods`     | `.`, `./backend`, `./migrations` | `DeliveryMethod`                                                                                                                                                                                                                                                                                                                               | 2          | `dist`         |
  | `@endora-commerce/mod-prompt-actions`       | `.`, `./backend`, `./migrations` | `PromptActionRequest`                                                                                                                                                                                                                                                                                                                          | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-mfa`                  | `.`, `./backend`, `./migrations` | `MfaEnrolment`, `MfaOrganizationPolicy`, `MfaRecoveryCode`, `MfaSocialIdentity`                                                                                                                                                                                                                                                                | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-webhooks`             | `.`, `./backend`, `./migrations` | `WebhookDelivery`, `Webhook`                                                                                                                                                                                                                                                                                                                   | 3          | `dist`         |
  | `@endora-commerce/mod-transactional-emails` | `.`, `./backend`, `./migrations` | `EmailBlockSalesChannel`, `EmailBlock`, `EmailTemplateSalesChannel`, `EmailTemplate`, `TransactionalEmailContent`, `TransactionalEmail`                                                                                                                                                                                                        | 2          | `dist`, `i18n` |
  | `@endora-commerce/mod-cms`                  | `.`, `./backend`, `./migrations` | `CmsBlock`, `CmsHookBlockAttachment`, `CmsHook`, `CmsPage`, `CmsTemplate`                                                                                                                                                                                                                                                                      | 2          | `dist`, `i18n` |
  | `@endora-commerce/mod-pwa`                  | `.`, `./backend`, `./migrations` | `PushMessageDelivery`, `PushMessage`, `PushSubscription`, `PwaIconRendition`                                                                                                                                                                                                                                                                   | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-newsletter`           | `.`, `./backend`, `./migrations` | `NewsletterAutomationRun`, `NewsletterAutomation`, `NewsletterCampaignSubscriber`, `NewsletterCampaign`, `NewsletterCustomField`, `NewsletterEmailBlockSalesChannel`, `NewsletterEmailBlock`, `NewsletterEngagementEvent`, `NewsletterSendRecord`, `NewsletterSubscriberTag`, `NewsletterSubscriber`, `NewsletterSuppression`, `NewsletterTag` | 1          | `dist`, `i18n` |
  | `@endora-commerce/mod-returns`              | `.`, `./backend`, `./migrations` | `Refund`, `ReturnCaseAttachment`, `ReturnCaseComment`, `ReturnCaseItem`, `ReturnCase`, `ReturnDeliveryMethod`, `ReturnListSavedView`, `ReturnReason`, `ReturnShipment`, `ReturnStatusTransition`, `ReturnStatus`                                                                                                                               | 2          | `dist`, `i18n` |

  **`./backend` publishes `registerModule(ctx)` and an `entities` array, and no entity class by
  name** (D-168) — type-only exports included, which this batch measured rather than assumed:
  two packages published their entities' row types so the dev seed could name them, and
  `module-package-entity-surface.test.ts` refused both, in as many words — _"that is the one
  thing that makes a foreign module's `import type { … }` compile"_. The exports are gone and
  the seed takes each class off the published array by name.

  **One of the fourteen owns no table and says so with an empty array rather than by
  omission.** `@endora-commerce/mod-sales-channels` exports `entities: readonly never[] = []`.
  The distinction is not cosmetic: the platform's package loader answers a _missing_ export
  with `[]`, so "this module has no table" and "somebody forgot the array" would otherwise
  arrive as one silence, whose only symptom is a query against a table nobody created.

  **One package publishes a type on `./backend` that is not an entity**, and it is there
  because a composition root has to name a contribution it supplies:
  `@endora-commerce/mod-shopping-lists` re-exports `ShoppingListService`. A root cannot reach
  a package's internal file — `rootDir` makes a relative specifier into `packages/` TS6059
  even for an `import type` — so a contribution shape has to be on a published subpath or it
  is unnameable.

  **Two packages declare a `@fastify/*` dependency nothing imports.**
  `@endora-commerce/mod-mfa` peers on `@fastify/cookie` and `@endora-commerce/mod-pwa` on
  `@fastify/multipart`, because `reply.setCookie`, `request.isMultipart()` and
  `request.file()` are declaration-merging augmentations rather than imports. Inside the
  application those arrived ambiently through the host's own dependency; a package compiles
  against its own manifest, where an unnamed dependency does not exist. Both write
  `import type {} from '@fastify/…'`, which is type-only: the plugin is still the host's to
  register.

  **`@endora-commerce/mod-newsletter` and `@endora-commerce/mod-pwa` also carry a companion
  `@types/*` in `devDependencies`** — `@types/nodemailer` and `@types/web-push` — which the
  manifest generator now derives. Nothing imports a `@types` package; the compiler finds it
  through `node_modules/@types`, which inside a package is the package's own declaration, so
  a module importing a JS-only library did not build until this landed.

- 5ec39db: `newsletter` gains `organization_id` on `newsletter_subscribers`, stamps it on
  both writes that own a row, and refuses a row that names a customer account
  without one.

  `NewsletterSubscriber` gains an `organizationId` property and the
  `newsletter_subscribers` table gains a nullable `organization_id` column, an
  index (`newsletter_subscribers_organization_idx`, following this table's own
  `newsletter_subscribers_channel_idx` spelling) and
  `check ("customer_account_id" is null or "organization_id" is not null)`. The
  migration first derives the missing organisation from the account that owns each
  subscriber, then refuses — with the count and up to twenty ids, deleting nothing
  — anything it could not derive. Like `push_subscriptions` and
  `availability_notifications`, and unlike `comparisons`, this table carries **no
  foreign key** on `customer_account_id`, so that refusal is a branch a real
  database can reach.

  **The e-mail address is not a derivation, and that is a decision rather than an
  omission.** `newsletter_subscribers.email` is globally unique and
  `customer_accounts` has an `email` too, so the backfill could have matched them
  and attributed far more rows. Matching would claim rows the schema does not
  link, silently and irreversibly, for whoever signed up with the address their
  employer later registered. The only derivation is `customer_account_id`.

  **What changes for a reader.** `NewsletterSubscriber` is `@CustomerScoped`, and
  the tenant filter's `allowed-set` arm consults the ORM's metadata for this
  property per query. Before this release the arm found none and refused the whole
  table, so an administrator whose authority is a set of organisations — a sales
  representative — was shown no subscribers at all and told so, through the
  `ORGANIZATION_ATTRIBUTION_PENDING` notice on the response envelope. It now grants
  on the column, so that administrator sees the subscribers of the organisations
  they are assigned to, and the notice stops being emitted for this table.

  **And that reaches the CSV export, which is the surface with no envelope.**
  `GET /api/v1/admin/newsletter/subscribers/export` answers with a `text/csv`
  body, so the notice could never be attached to it: a scoped administrator's
  download was a header row and nothing else, with nothing anywhere saying why. It
  now carries their organisations' owned subscribers. It carries **no ownerless
  subscriber** — every storefront sign-up, which on this table is the ordinary row
  rather than the edge — because such a row has no organisation and the constraint
  is an implication rather than an equivalence. Who an ownerless subscriber belongs
  to is an open product question this release does not answer; it lands the column
  that makes any answer expressible.

  **What changes for a caller.** `SubscriberServiceDeps` gains a **required**
  `customerAccounts: CustomerAccountReadPort`, and `NewsletterModuleOptions` gains
  the same field, threaded from the container's `customerAccountReadPort`. A
  composition that cannot answer "which organisation owns this account" can no
  longer construct `NewsletterSubscriberService` — that is the point, since the
  constraint refuses the row it would write. Both write sites take the two columns
  from one resolved-owner value, so the customer branch has no shape in which the
  organisation could be omitted and the anonymous branch has none to carry.

### Patch Changes

- 6f5687c: These four packages now declare a `test` script and ship a `vitest.config.ts`, so the unit
  tests they already carried beside their sources are collected and run.

  They were not. `specs/deferred-defects.md`'s _"Co-located tests inside a module package run
  nowhere"_ is the entry this closes: no vitest configuration included `packages/**` and no
  module package declared a test command, so fifteen files across these four packages were
  collected by no run, reported by no job and counted in no total. They were not failing —
  as far as the pipeline was concerned they did not exist, which in review reads as coverage.
  All fifteen pass on first collection: 103 tests, and the CI job that will now run them,
  `test:frontend`, goes from 229 files / 1240 tests to 244 / 1343.

  **If you consume one of these packages**, nothing you import changes: `files` still ships
  `dist` and `i18n`, `tsconfig.build.json` still roots the emit at `src/`, and the test files
  and the configuration are in neither. The only difference is that `pnpm test` inside the
  package now does something.

  **If you write a module package**, two rules now hold and are enforced rather than
  documented:
  - The generated `test` script is a bare `vitest run` — never `--passWithNoTests`. Measured
    on vitest 2.1.9 over a package with no test file, bare `run` exits 1 with _"No test files
    found"_ and the flag turns that into 0. A package that declares a runner and collects
    nothing must fail, or the repair reproduces the defect it fixes.
  - `manifests:generate` and `manifests:check` **refuse** a package that holds a test file and
    declares no `vitest.config.ts`, naming the file. That is what stops the gap reopening
    silently for the next package.

  A package's `vitest.config.ts` must `mergeConfig` the repository root's
  `vitest.config.base.ts`: that is where issue #255's foreign-workspace-link refusal lives,
  and a configuration that skips it can execute another checkout's sources while reporting on
  this branch.

- 5d9bb88: Error-code ownership: Tier B's six already-bundled modules declare the codes they own, and eight
  placeholder sentences leave the platform bundle.

  `manifest.errorCodes` gains seven codes on `@endora-commerce/mod-customer-accounts`
  (`ACCOUNT_BLOCKED`, `CANNOT_DEMOTE_LAST_ADMIN`, `CANNOT_REMOVE_LAST_ADMIN` and the four
  `CUSTOMER_*` record codes), six on `@endora-commerce/mod-catalog` (`BULK_TOO_LARGE`, the three
  `PACKAGING_UNIT_*` codes, `SELECTION_TOO_LARGE`, `SYSTEM_ATTRIBUTE_SET_IMMUTABLE`), three on
  `@endora-commerce/mod-orders` (`CURRENCY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED`,
  `IDEMPOTENCY_KEY_REUSED`), two on `@endora-commerce/mod-mfa` (`TWO_FACTOR_REQUIRED`,
  `TWO_FACTOR_REQUIRED_BY_ROLE`), one on `@endora-commerce/mod-newsletter`
  (`ALREADY_SUBSCRIBED`) and one on `@endora-commerce/mod-promotions` (`PROMOTION_INVALID`);
  `@endora-commerce/mod-i18n` drops the same twenty from its own declaration, which is what
  decides where the error envelope looks for a sentence (D-129's remaining sweep, MR 4 of eight;
  D-121 tiers T1 and T2; D-186 §1 and §2 in `specs/080-f4-real-scope/rulings.md`;
  `specs/090-module-owned-error-codes/d129-sweep.md`).

  `@endora-commerce/mod-customer-accounts`, `@endora-commerce/mod-newsletter` and
  `@endora-commerce/mod-promotions` declare an error code for the first time. No wire shape moves:
  `error.code` is unchanged for all twenty.

  **Eight sentences are deleted from `@endora-commerce/mod-i18n`'s bundle, and this is
  operator-visible.** Each was the error code rewritten twice — `"Currency Mismatch."` in `en` and
  `"Błąd: currency mismatch."` in `pl` — which D-186 §2 refuses to carry into a module's own
  bundle, where it would read as that module's answer rather than as an unwritten sentence. Four
  of the eight are replaced by real prose in both languages in the receiving module's own bundle:
  - `errors.SYSTEM_ATTRIBUTE_SET_IMMUTABLE` in `@endora-commerce/mod-catalog`
  - `errors.CANNOT_DEMOTE_LAST_ADMIN` and `errors.CANNOT_REMOVE_LAST_ADMIN` in
    `@endora-commerce/mod-customer-accounts`
  - `errors.CURRENCY_MISMATCH` in `@endora-commerce/mod-orders`

  The other four — `TWO_FACTOR_REQUIRED`, `TWO_FACTOR_REQUIRED_BY_ROLE`, `ALREADY_SUBSCRIBED` and
  `PROMOTION_INVALID` — are codes nothing in the platform raises, so there was no refusal to
  describe and the placeholder is deleted without a replacement. A consumer that reads those keys
  out of `@endora-commerce/mod-i18n`'s bundle directly will no longer find them; nothing in the
  platform produced the codes they belonged to.

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [68044b1]
- Updated dependencies [a85b425]
- Updated dependencies [4c9892c]
- Updated dependencies [972e7ed]
- Updated dependencies [b1589fd]
- Updated dependencies [316f44b]
- Updated dependencies [45e77bb]
- Updated dependencies [ebc08af]
- Updated dependencies [47c958f]
- Updated dependencies [b2552d5]
- Updated dependencies [7140eed]
- Updated dependencies [cebad9c]
- Updated dependencies [1d84094]
- Updated dependencies [196fbfa]
- Updated dependencies [543151a]
- Updated dependencies [e5ae42c]
- Updated dependencies [f11ccdb]
- Updated dependencies [21dac4f]
- Updated dependencies [43e1968]
- Updated dependencies [a28c796]
- Updated dependencies [727cbf5]
- Updated dependencies [5fc0550]
- Updated dependencies [727cbf5]
- Updated dependencies [f66359f]
- Updated dependencies [81726cf]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [4db867c]
- Updated dependencies [b9d15af]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [cc9c2f4]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [214cbdb]
- Updated dependencies [3c8102e]
- Updated dependencies [4e964e0]
- Updated dependencies [dc5c19d]
- Updated dependencies [c53fef3]
- Updated dependencies [c94c52d]
- Updated dependencies [4013a8b]
- Updated dependencies [fc34995]
- Updated dependencies [1050b9a]
- Updated dependencies [32cc6e4]
- Updated dependencies [63be98c]
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
- Updated dependencies [9b2a43e]
- Updated dependencies [c4703f9]
- Updated dependencies [49164fb]
- Updated dependencies [1f07b01]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [284276b]
- Updated dependencies [d59f846]
- Updated dependencies [566f233]
- Updated dependencies [0ec3f95]
- Updated dependencies [13e12bd]
- Updated dependencies [f2fa9ea]
- Updated dependencies [28c7f22]
- Updated dependencies [30a5475]
- Updated dependencies [1f4475e]
- Updated dependencies [ce1d197]
- Updated dependencies [028d8b4]
- Updated dependencies [81f4b08]
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [a92d972]
- Updated dependencies [e7bbadc]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [7f02d62]
- Updated dependencies [2cd9c14]
- Updated dependencies [aab1f32]
- Updated dependencies [764b379]
- Updated dependencies [bbf9258]
- Updated dependencies [0a2bbd4]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0
  - @endora-commerce/admin-kit@0.7.0
  - @endora-commerce/page-builder-core@0.7.0
  - @endora-commerce/email-components@0.7.0
  - @endora-commerce/platform@0.7.0
  - @endora-commerce/page-builder-admin@0.7.0

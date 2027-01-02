# @endora-commerce/mod-customer-accounts

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/mod-organizations@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- c7fbaf3: **Breaking.** Subscribers of `customer_account.created.v1` now also hear about private customers: a customer's own registration, a first federated sign-in, and an account that another module creates through the published ports. A subscriber meant for companies reads the organization, `organizationDetailsPort.findById(organizationId)`, and stops when `isPersonal` is `true`. The Command `customer_account.create` announces the event, once for every account after its commit.
- d9ae791: **Breaking.** `CommunicationConsentPort` gains the required method `history(customerAccountId, language)`. A deployment that replaces the port adds it: it returns every consent the account has given, withdrawn ones included, newest first, as `CommunicationConsentRecord[]`, and an empty list for an account the caller may not see. A decorator of the port forwards it. Without it the deployment no longer compiles, and the customer's record cannot load the consents. Code that only calls the port changes nothing.

  The customer's record in the admin lists the customer's consents to e-mails, withdrawn ones included, on the _Activity_ tab: when and where each was given, for which shop and in which language, the exact text, and when and how it was withdrawn. The list is read only and needs `customers:read`. It is served by `GET /api/v1/admin/customers/:id/communication-consents`.

- b506a8e: When an account is anonymised, its consents to e-mails are kept as proof for six years after the end of the year, with the customer's address encrypted, instead of being deleted. An administrator with the new permission `communication_consent_proofs:read` finds a proof by the address or the order number, and every search is recorded. No role is given the permission on installation. `bullmq` and `ioredis` are new peer dependencies (#3020).
- 31be10b: Verifying a customer's e-mail address announces `customer_account.email_verified.v1`. `customerAccountReadPort.findVerifiedByEmails(emails)` answers the live accounts that have verified the given addresses.
- ca6dc79: `markEmailVerifiedCommand` takes an optional `expectedEmail`, compared under the lock on the account; an account with another address by then is refused with `400 TOKEN_INVALID_OR_EXPIRED`.
- 9559883: A password-reset link sets a password once, and works only while the account has the address it was sent to. Its token is bound to that address (new column `password_reset_tokens.recipient_proof`, a digest), a change of the address ends the open reset links of the account, and the new `passwordResetService.redeemReset` answers the address the link proved.
- 1db4c9b: A customer account records which version of the audit redaction rules last erased its history (#3585). A new migration adds `customer_accounts.history_redaction_version` (`smallint`, nullable, no backfill); `null` means never, or before versioning. `CustomerAccountReadService` implements `listDueForHistoryRedaction(version, limit)` and `hasDueForHistoryRedaction(version)`: the anonymized accounts below `version`, in id order, and the one-bit question over the same rows. `CustomerAccountCommandService.recordHistoryRedaction(id, version)` runs the new Command `customer_account.history_redaction_recorded`. It only raises the version, records `{ historyRedactionVersion }` before and after, and records nothing when the account is already at that version or above. The action is declared in the manifest's `erasureActions` and carries its own erasure grant, so a catch-all `admit` that lets `customer_account.anonymized` through lets it through too.
- f9916d1: The first name, the last name and the custom fields a change replaced are kept in the new table `customer_account_value_changes`, written in the transaction of the change, and served by the new `customerAccountValueChangeReadPort` (#3627). The platform audit log goes on holding no values; its entry gains `valueChangeId`. The e-mail address is not kept. The rows are deleted when the account is anonymised. A migration creates the table, empty.

  Two edits of one account's custom fields at the same time now wait for each other; before, the later one could undo the earlier. A profile or custom-field save that changes no value no longer records an audit entry, and no `afterCommit` handler is told of it, unless a hook wrote something of its own in that save.

- 901a4bf: An account holder is told, before anything happens, that a record of their e-mail consents is kept after
  the account is deleted (#3755). `GET /api/v1/me/communication-consents` answers `proofKeeping`: the years
  the proof archive keeps a proof, from the same source its deletion dates are counted with, and whether the
  proof keeps the address, which it does only under a usable `SETTINGS_SECRET_ENCRYPTION_KEY`. The storefront
  page **E-mail consents** shows one paragraph under its introduction while the customer has a consent: what is
  kept, for how many years counted from the end of the year, who sees it, and that no e-mail is sent from it.
  Without a usable key it does not mention the address. `communicationConsentPort` answers the same through
  `proofKeeping()`.

  **Upgrade note — your storefront.** The storefront is yours, so copy the change into it: in
  `app/(account)/account/communication-consents/page.tsx`, the paragraph after
  `communicationConsents.list.intro` and the function `proofKeepingNotice`; in
  `lib/i18n/messages/communication-consents.ts`, the keys `communicationConsents.list.proofKept.address`,
  `.noAddress`, `.access` and the plural group `communicationConsents.list.proofKept.period` (`.one`, `.few`,
  `.many`, `.other`), in English and Polish. A storefront without them shows no paragraph; one that has them
  and talks to an older backend shows none either.

  Polish: Klient dowiaduje się na stronie **Zgody na e-maile**, że po usunięciu konta sklep zachowa zapis jego
  zgód, przez ile lat i czy z zaszyfrowanym adresem. **Aktualizacja:** sklep ma własną kopię storefrontu, więc
  skopiuj akapit z `app/(account)/account/communication-consents/page.tsx` (z funkcją `proofKeepingNotice`) i
  nowe klucze `communicationConsents.list.proofKept.*` z `lib/i18n/messages/communication-consents.ts`, po
  angielsku i po polsku.

- c0e7d38: The proof archive of e-mail consents can hold the consents of newsletter subscribers (#3755). The new port `consentProofArchivePort`, declared in the new `./ports` subpath, keeps another module's consents on that module's own transaction: once per consent however often it is called, with the address encrypted and kept for the same six years as an account's proof. Without a usable encryption key it keeps no newsletter consent and says how many it did not keep and why, and never refuses. A migration adds `kind`, `consent_type`, `text_rich` and `confirmed_at` to `customer_communication_consent_proofs` and lets a newsletter proof go without a sales channel, sender, notice or policy link; every existing proof is an account's. The search by address finds both kinds and the search by order finds an account's only; each proof says its kind, and what a proof did not record shows as _not recorded_. The audit entry of a search counts the proofs of each kind. An account's proof is kept as before.

  **Upgrade note — newsletter proofs.** The `newsletter` module hands its subscribers' consents to this archive when it deletes a subscriber, also with an anonymised account, and the search screen shows them beside the proofs of accounts. This needs a usable `SETTINGS_SECRET_ENCRYPTION_KEY`: without it no proof of a newsletter consent is kept. Subscribers deleted before this release have no proof. The guide of this module describes the archive in English and Polish.

- b65617f: **Breaking.** Two published ports gain a required member (#3914). A replacement of `customerAccountReadPort` must add `listFullyAnonymizedOrganizations(organizationIds)`: of the given organizations, the ones that have an account and whose accounts are all anonymised, each with its oldest account. A replacement of `adminNotificationRecordPort` must add `rewordBySubjectWithin(em, input)`: it puts another sentence in place of what the entries of one kind say about a subject. Callers need no change. `UpdateOpportunityEventRequestSchema` gains the optional `expectedUpdatedAt`.

### Patch Changes

- d8e42da: `POST /api/v1/communication-consents/withdraw` has a limit of its own, 6,000 requests a minute per address, the newsletter unsubscribe's figure: a mail program's one-click unsubscribe (RFC 8058) is sent from its provider's servers, so many recipients arrive from one address. `POST …/withdraw/check` keeps 60 per 10 minutes, now counted on its own (#3029).
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- 26f2f4d: Every admin screen has a breadcrumb in the panel's language (#3882). The trail of the shell's own screens now comes from their menu entries, as a module's does, and the screens without a menu entry set their own title. A screen that has neither still shows the words of its address: name it with `useBreadcrumbTrail`.
- aaabbde: Organization ids in requests are compared in one spelling.
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [611d440]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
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
- Updated dependencies [c2dba55]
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
- Updated dependencies [e30029c]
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
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [b2e0ea8]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [262ffe8]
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
- Updated dependencies [8de0da1]
- Updated dependencies [d1d97bb]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [20afdcc]
- Updated dependencies [20afdcc]
- Updated dependencies [69ae9c6]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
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
- Updated dependencies [32ea4ec]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [b8d8df5]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [dee4662]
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
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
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
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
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
- Updated dependencies [9031b0e]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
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
- Updated dependencies [4986978]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [1ac6ec7]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [7b2cbb3]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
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
- Updated dependencies [850f583]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [577a43f]
- Updated dependencies [04c3b75]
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
  - @endora-commerce/mod-organizations@0.118.0
  - @endora-commerce/platform@0.118.0

## 0.117.0

### Minor Changes

- d992447: New register of a customer's consents to e-mails that need one, `customer_communication_consents`. Of this version's modules only `product_reviews` asks for such a consent, for its review requests, so customers see nothing new until you switch those on.

  - A consent holds on one sales channel and names the company that sends. Two new settings per channel state it, in the group _E-mail consents_: _Legal name of the sender_ (`customer_accounts.consent_sender_name`) and _Privacy policy address_ (`customer_accounts.consent_privacy_policy_url`). Both are empty; while either is, the channel asks for no consent and nothing is sent under one. A changed legal name stops the consents given to the former one until it is put back. Customers see that name as the sender and as the controller of their personal data.
  - A module declares its purpose on `communicationConsentPurposeRegistry` and uses `communicationConsentPort`: `offeredOn`, `state` (the texts to show and their hash), `grant`, `activeAmong` (ask it right before sending), `withdrawalToken` (for the link in the e-mail), `emailSent` (notes when an e-mail was sent under a consent) and `canBeAgreedTo` (whether there is a text to agree to: one a deployment reworded without the sender's name is not offered). Both are typed in `@endora-commerce/contracts`. What is stored is what the customer was shown: the text, the notice under it, the sender's name and the address of the privacy policy; a grant with the hash of another text is refused with `409 COMMUNICATION_CONSENT_TEXT_CHANGED`, and one from a session an administrator opened on the customer's behalf with `403 COMMUNICATION_CONSENT_ON_BEHALF_REFUSED`.
  - A signed-in customer reads and withdraws at `GET /api/v1/me/communication-consents` and `DELETE /api/v1/me/communication-consents/:consentId`. The link in an e-mail withdraws without a sign-in at `POST /api/v1/communication-consents/withdraw`, with `/withdraw/check` to tell whether the link works; both are limited to 60 requests in ten minutes per visitor.
  - A consent can be withdrawn while the module that asked for it is off. The anonymisation of an account deletes its consents, and with them the proof that they were given, and records their number as `communicationConsentCount`.
  - Grants and withdrawals are the audited Commands `communication_consent.grant` and `communication_consent.withdraw`; their entries never hold the text.

  **Upgrade note.** The migrations create one empty table. Changing `SESSION_COOKIE_SECRET` voids the withdrawal links already sent; the account page still withdraws. The limit per visitor needs the backend to trust the storefront as a proxy (`TRUSTED_PROXY_HOPS` or `TRUSTED_PROXY_ADDRESSES`), as other public routes do. The storefront serves the withdrawal pages under `/consent`; only the addresses under `/consent/withdraw` are taken, so a CMS page at `/consent` keeps working. You may add `consent` to the setting _Reserved page-slug segments_ (`cms.reserved_slug_segments`) to keep editors off it.

- e2c26f5: **Breaking.** `CustomerPasswordResetPort.requestReset` (`passwordResetService`), deprecated since 0.116.0, is removed (ruling D-307). A request by e-mail address calls `countResetRequest(email, context?)` and then `issueResetToken(email)`; an operator's request for one account calls `issueResetTokenForAccount(customerAccountId)`. `issueResetToken` alone is not counted in the limit of reset requests per address, so call `countResetRequest` first and issue nothing when it rejects with 429 `CUSTOMER_AUTHENTICATION_THROTTLED`.

### Patch Changes

- ff50402: Texts of the consents to e-mails: the name of a consent on the customer's list is in the language of the page (it was always in English), and the sentence that names the controller no longer ends with two full stops when the sender's legal name ends with one.
- 94784cb: `customerSocialLoginPort` is typed by `@endora-commerce/contracts`; its behaviour does not change (#3110).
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
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [9af5fc7]
- Updated dependencies [2602687]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [f86a738]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [a1f84dc]
- Updated dependencies [1b2239d]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [6c40cb0]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
- Updated dependencies [99fc3b1]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/mod-organizations@0.117.0

## 0.116.0

### Minor Changes

- bd05b02: Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

  - `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
  - `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
  - `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
  - `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
  - `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
  - `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.

### Patch Changes

- e511c7a: Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
- d641f32: A storefront registration (`customer_account.register_standalone`) and a first federated sign-in (`customer_account.register_social`) now write the account through a child `customer_account.create`, run in the registration's transaction after the personal organisation is created, as a business registration (`organization.register`) already did. For a module or overlay that hooks `customer_account.create`:

  - a `beforeCommit` hook now runs on both registrations, and one that refuses refuses the registration: neither the account nor its personal organisation is written, and no audit-log entry is recorded;
  - an `afterCommit` handler now gets an outbox row for each of them, whose `organizationId` is the new personal organisation. These runs carry no `extensions`, and `createStandalone` still refuses every `extensions` key;
  - an integrator reading the audit log finds a `customer_account.create` entry for the new account beside the registration's own entry, with the same request id; only the registration's entry carries `buyerSelfServiceCaller`.

  A deployment's field rules on the account's e-mail and names hold exactly the callers they held before. The two registrations are no longer listed as rule-check-only actions: their child `customer_account.create` is the writer the rules are checked on. The comment in `@endora-commerce/contracts`' `customer-account-hooks.ts` now names all three buyer registrations that run `customer_account.create` as a child.

- 89d44e7: A customer's own password change (`customerAuthPort.changePassword`, behind `POST /api/v1/me/password` and `POST /api/v1/me/customer/change-password`) runs as the `customer_account.change_password` Command, and the deprecated `customerAccountMemberWritePort.attachToOrganization` as the `customer_account.attach_organization` Command. Each write and its one audit-log entry commit together, and the services no longer write the entry by hand. The action names, the object, the actor and the recorded state are unchanged. An administrator changing the password in a session opened on a customer's behalf now has the request's IP address and user agent on the entry, as other administrator entries do; a customer's own change still records neither. The new password is hashed and the current one checked before the Command's transaction opens, and the other sessions and pending logins still end after it commits. `attachToOrganization` now needs an ambient tenant context, a request's or a worker's `withSystemScope`, like every Command Bus write. `CustomerAuthService` takes the Command Bus as its fourth constructor argument, where it took the audit port, and `CustomerAccountMemberWriteService` takes `(commandBus, twoFactorEnrolments, personalMembership)`.
- fb935bf: `passwordResetService` implements `issueResetTokenForAccount(customerAccountId)` as the new `customer_account.password_reset_requested` Command: the reset token and its audit-log entry commit together, and the entry's actor and request details come from the request. The request is counted in the account's password-reset throttle as a request by e-mail address is, so it shares that budget with the account holder's own requests. `PasswordResetService` takes the Command Bus as an optional sixth constructor argument.
- 198c3a0: Redeeming a password-reset token (`customerPasswordResetPort.confirmReset`, behind `POST /api/v1/auth/password-reset/confirm`) runs as the `customer_account.password_reset` Command. The new password hash, the consumed token, the retired outstanding tokens and the one audit-log entry commit together, and the service no longer writes the entry by hand. The action name, the object, the empty actor, the recorded state (`{ via: 'reset_token' }`) and the request id are unchanged, and the entry still has no IP address or user agent. The token is checked and the new password hashed before the Command's transaction opens, so an unknown, consumed or expired token is still refused with 400 `TOKEN_INVALID_OR_EXPIRED` and records nothing; a token another redemption consumed after that check is refused with the same 400 on the Command's transaction. The account's sessions and pending logins still end after the commit. `confirmReset` now needs the Command Bus, the sixth `PasswordResetService` constructor argument, which the module's composition already passes.
- 3a61e36: An audit-log entry caused by a customer no longer records the IP address or the user agent; every entry written in a request records its `requestId`.

  - `CommandBus.run` leaves `ipAddress` and `userAgent` null when the resolved actor is a customer acting for themselves, and when the actor is the system — a Command run under `withSystemScope` or `withOrgScope` — inside a request made in a customer's session. An admin user, also while impersonating a customer, and an API key keep both, and so does a system actor inside their requests or outside any request. `requestId` is recorded as before.
  - `recordAuditFromContext` follows the same rule, a write with no ambient context counting as the system: for a customer-caused entry it drops an `ipAddress` the caller passes. `AuditFromContextInput` gains an optional `requestId`, which defaults to the id of the request in flight.
  - `AuditPort.record` and `recordWithin` (`AuditLogService`) fill `requestId` from the request in flight when the call names none, and keep a value the call passes, `null` included. They never fill `ipAddress` or `userAgent`.
  - `AttemptThrottleProfile` gains an optional `auditAddress`. The throttle's `…authentication_throttled` entry records the address the attempt came from only when it is `true`; the default is `false`. The log line keeps the address either way. The administrator profile in `@endora-commerce/mod-admin-users` sets it to `true`; the customer profile in `@endora-commerce/mod-customer-accounts` sets it to `false`, so `customer_account.authentication_throttled` records no address.
  - The `@endora-commerce/mod-audit-logs` module page describes which columns an entry records.

  To find the network details of a customer-caused entry, join its `requestId` to the request log. Entries recorded before the upgrade are unchanged; no migration, no setting.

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
- Updated dependencies [70dd83d]
- Updated dependencies [2c3993f]
- Updated dependencies [6c659b1]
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
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [89fe864]
- Updated dependencies [c17c7fb]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [21ff18d]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [b9484a2]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/mod-organizations@0.116.0

## 0.115.0

### Minor Changes

- 1c7c958: `CustomerAccountRoleCommandPort.holdersOfWithin(em, organizationId, roleId)` (issue #2241): lists every account holding an Organization role, blocked and deleted ones included, on the caller's `EntityManager` and transaction. It takes no lock, writes nothing and loads nothing into the caller's unit of work. `customer_accounts` implements it on `customerAccountRoleCommandPort`.

  `CustomerAccountRoleCommandPort` is now generic over the caller's `EntityManager` type, `CustomerAccountRoleCommandPort<EM = unknown>`, because `@endora-commerce/contracts` holds no MikroORM import (`AdminNotificationRecordPort` is the precedent). Resolve it as `CustomerAccountRoleCommandPort<EntityManager>`; the bare name still compiles, with `em` typed `unknown`.

  **Deprecated since 0.115.0: `CustomerAccountRoleCommandPort.holdersOf`**, the same read on a database connection of its own. It may be removed from 0.116.0. Pass the `EntityManager` your Command runs on:

  - old: `customerAccountRoleCommandPort.holdersOf(organizationId, roleId)`
  - new: `customerAccountRoleCommandPort.holdersOfWithin(ctx.em, organizationId, roleId)`

  A class that implements `CustomerAccountRoleCommandPort` must now implement `holdersOfWithin`. `customer_accounts` is the only implementer.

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

- 36d5e8b: Issue #2470: three organization writes now record one audit entry each, the Command's, written in the write's transaction.

  - Adding a member (`POST /api/v1/admin/organizations/:id/members`) records `customer_account.create` from `customer_accounts` only. The hand-written `customer_account.admin_create` entry is no longer recorded.
  - `customer_account.create` names the keys of the custom fields an account was created with as `changedCustomFields`: never their values, and only when there are any. This holds for every caller: the admin member add, a business registration's first user and a join request. The outbox data of the hookable action is unchanged.
  - Accepting an invitation runs the `organization.invite_accept` Command, which marks the invitation accepted and records the entry with it. The entry's state is unchanged: the new account and the role by id.
  - A VAT validation runs the `organization.tax_id_validation` Command, which stores the validation row, the Organization's validation summary and an auto-filled legal name, and records the entry with them. The state is the provider and outcome codes and `appliedAutoFill`, which is now always a boolean.

  `InvitationService` no longer takes an `auditLog` dependency, and `OrganizationTaxIdValidationService` takes a `commandBus` in place of its `auditLog`. The responses, status codes and permissions are unchanged. If you filter the audit log on `customer_account.admin_create`, filter on `customer_account.create` instead. Older entries keep their action.

- 50b79e4: A customer account's withdrawal is announced once its write has committed: a block that blocked the account announces `customer_account.blocked.v1`, after the account's sessions have ended, and a soft delete or a member's removal from its organization announces `customer_account.deleted.v1`. A block that changes nothing, an unblock, a restore and a write that does not commit announce nothing.
- b375985: `passwordResetService` implements `countResetRequest`, `issueResetToken` and `recordResetRequestThrottled`. A self-service reset request is counted against the address without an account lookup, so the throttle's log line for a delay on reset requests reads `accountKnown: false` for every address: for an address an account has, it no longer carries `accountKnown: true` or the account id. The `customer_account.authentication_throttled` audit log entry for reset requests is still written, now asynchronously: the queue consumer calls `recordResetRequestThrottled`, which writes it (`stateAfter: { factor: 'password_reset', retryAfterSeconds }`) only when an account has the address. The limit itself (five requests per address per hour) is unchanged.
- 9b4c362: `customerAuthPort.logoutByCookie(sessionCookieValue)` is implemented: it resolves the cookie through `authSessionPort.loadSession` and ends that session only. `logout(sessionId)` still answers as before, and is deprecated.

### Patch Changes

- 36f5e83: Issue #1382: two member writes on the organization screen now record one audit entry each, the Command's, written in the write's transaction. Before, the route also wrote a second entry by hand after the write had committed.

  - Editing a member's profile (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.update_profile` from `customer_accounts`: the names of the fields that changed and the operator. The hand-written `customer_account.admin_profile_update` entry is no longer recorded.
  - Removing a member (`DELETE /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.remove_member` against the Organization: the member by id and its role by id and kind. The hand-written `customer_account.admin_remove` entry, recorded against the member, is no longer recorded.

  The responses, status codes and permissions are unchanged. If you filter the audit log on `customer_account.admin_profile_update` or `customer_account.admin_remove`, filter on `customer_account.update_profile` or `customer_account.remove_member` instead; for a removal, look it up on the Organization rather than on the member. Older entries keep their action.

  `customer_accounts`' documentation no longer says that the member panel's profile edit and removal record a `customer_account.admin_*` entry of their own; only adding a member still does (`customer_account.admin_create`).

- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- b49f22b: The current password a signed-in customer types on the account screens is now checked against the sign-in attempt limit, under the account's e-mail address: changing the password (`POST /api/v1/me/password`) and switching two-step verification off with the password (`customerPasswordVerificationPort`). Wrong passwords there and at sign-in share one budget, and while its wait runs every check answers `429 CUSTOMER_AUTHENTICATION_THROTTLED` with `Retry-After`, as the sign-in form does. A device the account has signed in on keeps its own budget. `CustomerPasswordVerificationPort.verifyPassword` and `CustomerChangePasswordContext` gain an optional known-device origin; `CustomerPasswordVerificationService` now takes the throttle as a required second constructor argument.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
- 908ecfc: A Google or Microsoft sign-in on the storefront now signs into the account the provider account is linked to, and into no other, whatever e-mail address the provider reports and whether or not it marks it verified. An unlinked provider account whose e-mail address belongs to an existing account is refused with the new `account_link_required` sign-in error, and nothing is written; an address nobody holds still creates a new account, only when the provider has verified it. A signed-in customer links a provider from account settings: `POST /api/v1/account/mfa/social-links/:provider/link` checks the current password or a second-factor code and answers a single-use ticket for the customer OAuth `start` (`?linkTicket=`), and the exchange writes the link, with an `mfa.social_link` history entry, only for a request carrying that customer's own session (`{ status: 'linked' }`). A provider account linked to another account is refused, a second account of an already linked provider answers `409 MFA_SOCIAL_PROVIDER_ALREADY_LINKED`, and a session opened on the customer's behalf answers `403 IMPERSONATION_NOT_PERMITTED`. `customerSocialLoginPort` gains `resolveById`, and the contracts gain `federatedLinkErrorCodeSchema`, the link ticket schemas and the `linked` exchange answer.
- Updated dependencies [36f5e83]
- Updated dependencies [e8de3cb]
- Updated dependencies [b752e4d]
- Updated dependencies [4115dc6]
- Updated dependencies [c1d7c84]
- Updated dependencies [bd6b5ee]
- Updated dependencies [18d8d1f]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [ab3b096]
- Updated dependencies [9aa4a71]
- Updated dependencies [c2fd547]
- Updated dependencies [3df2817]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [658df71]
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
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [b921632]
- Updated dependencies [8099ebb]
- Updated dependencies [1ba5c50]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [edfc1fc]
- Updated dependencies [36d5e8b]
- Updated dependencies [3519a41]
- Updated dependencies [e8e4564]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [48b4f15]
- Updated dependencies [28d99dc]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
- Updated dependencies [744dcbd]
  - @endora-commerce/mod-organizations@0.115.0
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/admin-kit@0.115.0
  - @endora-commerce/platform@0.115.0

## 0.114.0

### Minor Changes

- b01d481: A customer can no longer be moved into another customer's personal organization (issue #1407). A personal
  organization is permanently tied to the customer it was created for; any other customer is refused, even
  after that customer is deleted or anonymized. The owner may always be moved back into their own. **Breaking
  change: a request that used to succeed is now refused.** The status and code are new for these requests:

  | Route or call                                                                                                                                 | Was                                      | Is                                                                                              | `details`                            |
  | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------ |
  | `POST /api/v1/admin/customers/:id/organization` with another customer's personal organization                                                 | `200`, the customer moved                | `422 ORGANIZATION_PERSONAL`, token `assign_member`, nothing written                             | `organizationId`, `organizationName` |
  | `MembershipPort.changeOrganization` in the mode `move` (`customer_account.organization.change`) into another customer's personal organization | the account moved, audited and announced | `422 ORGANIZATION_PERSONAL`, token `assign_member`, refused inside the Command before any write | `organizationId`, `organizationName` |

  The rule is `organizations`', published as `PersonalOrganizationPort.assertMembershipAllowed`. Its unused
  in-module form refused a personal organization with any active member as `409 VERSION_CONFLICT`; nothing
  called it. `ORGANIZATION_PERSONAL` gains the token `assign_member` in the `organizations` manifest, with
  its sentence in English and Polish. The admin customer picker already hid personal organizations, so an
  operator using the screen sees no change. The mode `merge` already refused a personal organization and is
  unchanged. No setting, permission or migration changes.

- 3efb1be: **The owner modules stop registering the narrow write ports deprecated in 0.113.0** (`specs/186-aggregate-ports/` US12), together with the implementations that delegated to the aggregate ports.

  **Breaking change.** Resolving one of these container names now fails, as for any name nobody registers; resolve the replacement and rename the manifest dependency edge that named the old port:

  - `organizations`: `organizationWritePort` → `organizationCommandPort` (`create`, `update`) and `organizationDetailsPort` (`findByTaxId`); `organizationCustomFieldWritePort` → `organizationCommandPort.setCustomFieldValues`.
  - `customer_accounts`: `customerAccountLifecycleWritePort` keeps only `setOrganization` and `detachToPersonalOrganization`, and `customerAccountMemberWritePort` only `attachToOrganization`; every other method is `customerAccountCommandPort`'s, and `listDueForAnonymization` / `hasDueForAnonymization` are `customerAccountReadPort`'s.
  - `orders`: `orderTransitionPort` → `orderCommandPort.applyStatus` and `orderReadPort.isTerminal`; `orderExternalReferencePort.set` → `orderCommandPort.setExternalReference` (the port keeps its reads).
  - `catalog`: `catalogProductWritePort` → `catalogProductCommandPort`, `catalogAttributeCommandPort` and `catalogAttributeReadPort`; `catalogProductScopeWritePort.applyScopes` → `catalogProductCommandPort.applyScopedValues`; `catalogCategoryWritePort` → `catalogCategoryCommandPort` and `catalogCategoryReadPort.listAll({ liveOnly: true })`.
  - `crm`: `opportunityTransitionPort` → `opportunityCommandPort.transition`.
  - `tasks`: `taskWritePort` → `taskCommandPort.createMany` / `.deleteInContext`.

  `organizations` itself now creates the account of an accepted invitation with `customerAccountCommandPort.create` and stamps a verified e-mail with `customerAccountCommandPort.markEmailVerified`, the Commands the removed methods delegated to; the entries are unchanged.

- e78df9b: **Membership moves are one audited Command on every path** (`specs/191-membership-join-requests/`, WP-1, issue #1831).

  `@endora-commerce/mod-customer-accounts`:

  - `membershipPort.detachToPersonal({ customerAccountId, source })` moves an account to its own personal Organization as its Administrator. If that Organization does not exist yet, it is created in the same transaction. It runs `customer_account.organization.change` in the new mode `detach_to_personal`. That mode refuses to move the last active administrator out of a company (`409 ORG_OWNER_DEPLETION`). An account that is already in its own personal Organization is returned with `changed: false`, and nothing is written or recorded.
  - `customerAccountLifecycleWritePort.setOrganization` and `.detachToPersonalOrganization` (deprecated) now run the same Command with `source: 'operator'`. They record **`customer_account.organization.change`** with `mode` and `source`, and no longer the hand-written `customer_account.organization_assigned` / `customer_account.organization_unassigned` entries. Entries written before keep their old action names. Both methods ignore `actorAdminUserId`: the actor is the one in the current context. `detachToPersonalOrganization` no longer reads its `personalOrganizationId` and `organizationRoleId` arguments, because the Command finds the account's own personal Organization and its Administrator role. A move now also announces `customer_account.organization_changed.v1`, and command hooks on that action now run for these moves.
  - The customer-account audit allowlist now includes `mode` and `mergeId`.

  `@endora-commerce/mod-customers`: the admin _Assign to organization_ and _Unassign_ actions run `membershipPort` (`source: 'operator'`). The routes and the screen are unchanged. **Behaviour change:** _Assign_ now also refuses to move a company's last active administrator into another Organization (`409 ORG_OWNER_DEPLETION`), as _Unassign_ already did. The duplicate depletion check in this module is removed.

  `@endora-commerce/mod-organizations`: when `personalOrganizationPort.ensureForCustomerAccount` repairs an account whose Organization row is missing, it now uses `membershipPort.detachToPersonal` with `source: 'personal_organization_repair'`. That is one recorded Command instead of a provisioning write followed by the unaudited `attachToOrganization`. The manifest acknowledges the `membershipPort` edge to `customer_accounts`.

  **Upgrade note:** audit-log readers, reports and hooks that filter on `customer_account.organization_assigned` or `customer_account.organization_unassigned` must also match `customer_account.organization.change`. Its `stateAfter.mode` is `move` or `detach_to_personal`.

- 2282300: **The retention sweep's anonymisation is a declared erasure, and a deployment may put rules on the profile fields** (`specs/193-admin-form-extensions/` T128; D-300.54; constitution 4.7.0 XV).

  - The `customer_account` field-set registration declares `erasures: [customer_account.anonymized]`. The scrub is still a Command Bus write with its audit entry, and its action, state and event are unchanged.
  - **Behaviour change:** a deployment override on `customer_account.email`, `.firstName` or `.lastName` may now set `validation` or `writePermission`. Before, composition refused it (`override-not-accepted`). When one is set, the server enforces it on the admin member create, the profile edit and a registration a system caller starts. It is not enforced on a buyer's own storefront write (a self-registration, an invitation acceptance or a federated sign-in). No such rule refuses the anonymisation. With no override, nothing changes.

- 2d472a3: The account Commands now read the Organization and its roles on their own transaction, through `organizations`' `PersonalOrganizationProvisionApi` (issue #1966). This covers the depletion guard of `customer_account.blocked` and `.deleted`, the last-administrator guard of `change_role` and `remove_member`, `promote_organization_admin`, and the membership move `customer_account.organization.change`. Each read used to take a second pooled connection while the Command's transaction held one. A Command run as a child of a parent that has just written the Organization now sees that write, so the child no longer answers 404 for an Organization or role the parent created.

  Behaviour: blocking or deleting an Organization's administrator now share-locks the Organization's row (`for share`) before it decides whether the Organization is personal. A concurrent conversion to a company is waited for, and the sole administrator of what is now a company is refused `409 ORG_OWNER_DEPLETION`. A member's block reads nothing of the Organization and does not wait. A move or a detach share-locks its source Organization after the target's membership rule. A merge reads both Organizations without a lock.

  None of the following is on a published subpath. They change for code that builds them by hand from the package's `dist` files:

  - `CustomerAccountCommandService` takes `organizationFacts` in place of `roles` and `isPersonal`. Its `personalOrganizations` dependency narrows to `provisionFor` and `assertMembershipAllowedWithin`.
  - `createCustomerAccountRoleCommandPort` takes `organizationFacts` in place of `roles`, and `createCustomerRolePort` takes `organizationFacts` beside `roles`, which now serves only the member list.
  - The membership Command's deps take `organizationFacts` in place of `roles`, `organizations` and `personalOwnership`.
  - `organizationFactsOver(() => personalOrganizationProvisionApi)` builds `organizationFacts`.

- 1333c0f: `CustomerAccountMemberCommandPort` gains `markEmailVerifiedCommand(customerAccountId, { verifiedAt })`,
  returning a new `CustomerAccountEmailVerifiedCommand` whose result is a new
  `CustomerAccountEmailVerifiedResult` (`{ customerAccountId, emailVerifiedAt }`) (issue #2128). It is
  `customer_account.email_verified` — the Command `customerAccountCommandPort.markEmailVerified` runs in a
  transaction of its own — as a Command factory, for a caller to run as a child through `ctx.run`, so the
  stamp and its entry commit or roll back with the caller's write. An account already verified keeps its
  first stamp and records nothing; an unknown id is refused `404 NOT_FOUND` inside the run, which fails the
  caller's Command. `customerAccountCommandPort.markEmailVerified` is unchanged.

  An implementation of `CustomerAccountMemberCommandPort` outside this repository must add the method.

- 2c4a3ea: The published customer-account write paths refuse putting an account into another customer's personal
  organization (issue #2146), as the membership move already did (#1407). A personal organization is
  permanently tied to the customer it was created for. The rule is `organizations`'. It now holds for every
  caller of these paths, including an ERP connector, an overlay or a third-party module. **Breaking change:
  a call that used to succeed is now refused.**

  | Call                                                                                                                                                                        | Was                                                         | Is                                                                                                                               |
  | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
  | `CustomerAccountCommandPort.create` with a personal `organizationId`                                                                                                        | the account was created in it                               | `422 ORGANIZATION_PERSONAL`, token `assign_member`, inside `customer_account.create`; nothing written                            |
  | `CustomerAccountMemberCommandPort.prepareCreate(...).command(...)` into a personal organization that is not the prepared account's own, run top-level or as a child Command | the account was created in it                               | `422 ORGANIZATION_PERSONAL`, token `assign_member`, first in the Command's run; nothing written, and a parent Command rolls back |
  | `CustomerAccountMemberWritePort.attachToOrganization` (deprecated) into a personal organization that is not the account's own                                               | the account was moved and audited                           | `422 ORGANIZATION_PERSONAL`, token `assign_member`, in the write's own transaction; nothing written or audited                   |
  | `CustomerAccountLifecycleWritePort.setOrganization` (deprecated) into another customer's personal organization                                                              | already refused through `MembershipPort.changeOrganization` | unchanged; the refusal is now stated on the method                                                                               |

  `details` carries `organizationId` and `organizationName`.

  The rule is read on the writer's own transaction, so it sees an organization written earlier in that
  transaction. A join request's personal organization, provisioned for the prepared account's id, takes that
  account and no other.

  A brand-new account is never a personal organization's owner. So `create` refuses every personal
  organization except a legacy one that predates `personalAccountId` and has no active member. Inside a
  transaction, such a legacy organization's row is locked (`select … for update`) before its members are
  counted, so two writes into it at once cannot both find it empty.

  Unaffected:
  - company organizations;
  - company registration, the join request and standalone registration;
  - personal-organization provisioning and the repair (`ensureForCustomerAccount`).

  **`@endora-commerce/mod-organizations`:** the co-transactional seam `PersonalOrganizationProvisionApi`
  (the `./ports` subpath) gains `assertMembershipAllowedWithin(em, organizationId, customerAccountId)`.
  It applies the rule of `PersonalOrganizationPort.assertMembershipAllowed`, read on the caller's
  `EntityManager`. An implementation or a test fake of the seam outside this repository must add the
  method.

  The doc comments in `@endora-commerce/contracts` state the refusal on the four methods. No setting,
  permission or migration changes.

- 56c9c78: The membership Commands take their locks in one order, so they no longer deadlock one another (issue #2211). This covers the move and the detach (`customer_account.organization.change`), the block, the soft delete, `change_role` and `remove_member`. A move used to lock its account first and the source Organization's administrators last, while a block or a role change locked only the administrators. With two administrators of one company, moving one out while the other was blocked or demoted could abort one of the two with PostgreSQL's `40P01` deadlock error instead of a domain refusal.

  The order is now:

  1. Read the account, and a move's target, without a lock.
  2. Lock the Organization rows in ascending id order. A move locks its source `for share`, plus its target when the membership rule locks a legacy personal one. A detach locks its source. A block or soft delete of an administrator locks the account's Organization `for share`.
  3. Lock the account together with, when the last-administrator guard applies, the Organization's active administrators, in one `order by id for update` statement.
  4. Reload the account.
  5. Write.

  The order is stated once, on `lockSubjectAndAdministrators` in `customer-account-role-rules.ts`. A move between two legacy personal Organizations no longer deadlocks against the move the other way.

  Behaviour: these Commands answer `409 VERSION_CONFLICT` when another write committed a change to the account's Organization or role while they waited for the lock. The caller acted on a state that has since changed and should re-read it. A block that finds the account already blocked by then records nothing. A soft delete that finds it already deleted answers `409 CUSTOMER_ALREADY_DELETED`. The mode `merge` is unchanged.

  None of the following is on a published subpath. They change for code that builds them by hand from the package's `dist` files:

  - `CustomerAccountRoleStore.lockActiveHolders` is replaced by `lockAccounts(subjectId, administrators)` and `reload(row)`.
  - `refuseLosingLastAdministrator` and `refuseDepletingCompanyOrganization` are replaced by `lockMember` and `lockForDepletionGuard`, which answer `{ lastAdministrator }` and leave the refusal to the Command.
  - `lockOrganizations` and `lockSubjectAndAdministrators` are new.

### Patch Changes

- e78df9b: **Contracts for membership moves and join requests** (`specs/191-membership-join-requests/`, WP-0, issues #1831 and #1832).

  `@endora-commerce/contracts`:

  - **Registration reply:** `registerOrganizationResponseSchema` is now a discriminated union on `outcome`. `POST /api/v1/organizations/register` answers `201` with `{ outcome: 'organization_registered', organization, customerAccount, emailVerificationSent }`, which is the previous body plus `outcome`. A later release adds `202` with `{ outcome: 'join_request_sent', customerAccount, emailConfirmationSent }`. That reply has no `organization` key, and a store sees it only when it switches the conflict policy to `join_request`. Both members are exported: `registerOrganizationRegisteredResponseSchema` and `registerOrganizationJoinRequestResponseSchema`. Narrow on `outcome` before you read `organization`.
  - **Registration request and options:** `registerOrganizationRequestSchema` takes an optional `joinRequestNote` (trimmed, at most 500 characters). `registrationOptionsResponseSchema` gains `joinRequestsOffered`, which defaults to `false` when the server leaves it out.
  - **Join requests:** the new `organization-join-requests.ts` holds the states (`ORGANIZATION_JOIN_REQUEST_STATES`, `ORGANIZATION_JOIN_REQUEST_OPEN_STATES`), the codes for origin, routing, operator reason, decided-by kind and the `NOT_APPROVABLE` issue, and the views `organizationJoinRequestViewSchema`, `registrantJoinRequestViewSchema`, `companyJoinRequestViewSchema` and `adminJoinRequestViewSchema`. It also holds the placement list `joinRequestPlacementListSchema`, the approve, reject and withdraw bodies, the policy schemas `RegistrationConflictInputSchema` and `RegistrationConflictVerdictSchema`, the events `organization.join_request.created.v1` and `organization.join_request.decided.v1`, and the port interface `OrganizationJoinRequestPort` (container name `organizationJoinRequestPort`).
  - **Hookable actions:** six new refs in `ORGANIZATION_HOOKABLE_ACTIONS`: `joinRequestCreate` and `joinRequestApprove` (`beforeCommit` and `afterCommit`), and `joinRequestSubmit`, `joinRequestReject`, `joinRequestWithdraw` and `joinRequestExpire` (`afterCommit` only). Their data types are `OrganizationJoinRequestHookData` and `OrganizationJoinRequestOutbox`.
  - **Error codes:** `ORGANIZATION_JOIN_REQUEST_LIMIT`, `ORGANIZATION_JOIN_REQUEST_OPEN`, `ORGANIZATION_JOIN_REQUEST_DECIDED` and `ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE`. `REGISTRATION_CONFLICT_CHANGED` comes with the registration branch, which raises it.
  - **Membership:** `membershipChangeSourceSchema` is now the same schema as `aggregateCommandSourceSchema` (same regex). `MEMBERSHIP_CHANGE_SOURCES` gains `personalOrganizationRepair`. The new `MembershipDetachInput` and `MembershipDetachCommandInput` types and `MembershipPort.detachToPersonal` are added, and `MembershipPort.changeCommand` also accepts a detach.
  - **Account creation:** `PreparedCustomerAccountCreate.customerAccountId` is a new **required** field. It holds the id the prepared account will be written with. An implementation of `customerAccountMemberCommandPort` outside this repository must supply it.
  - **Deprecated** (removal no earlier than the release after this one): `CustomerAccountLifecycleWritePort.setOrganization` is replaced by `MembershipPort.changeOrganization`. `CustomerAccountLifecycleWritePort.detachToPersonalOrganization` and `CustomerAccountMemberWritePort.attachToOrganization` are replaced by `MembershipPort.detachToPersonal`. `CustomerAccountOrganizationMoveInput.actorAdminUserId` is ignored: the move's actor is the ambient one.

  `@endora-commerce/mod-organizations`: the registration reply carries `outcome: 'organization_registered'`, and `GET /api/v1/organizations/registration-options` answers `joinRequestsOffered: false`. The four new error codes are declared and translated (en, pl).

  `@endora-commerce/mod-customer-accounts`: `customerAccountMemberCommandPort.prepareCreate` assigns the account id when the creation is prepared, and returns it as `customerAccountId`.

- 1cd06ea: **Documentation for join requests and membership moves** (`specs/191-membership-join-requests/`, WP-7).

  - `@endora-commerce/mod-organizations` ships a new page, `organization-join-requests.md`. It covers the settings, the registrant's and the deciders' sides, approving into a branch and who may choose it, the operator's queue, the notices, the policy point `organizations.registrationConflict`, the `organization.register` vs `organization.join_request.create` hook note, the `201` / `202` registration union, and both APIs. `organizations.md` gains a _Join requests_ section.
  - `@endora-commerce/mod-customer-accounts`: `customer_accounts.md` gains _Moving an account to another organization_. It describes `membershipPort` (`changeOrganization`, `detachToPersonal`, `changeCommand`), the event `customer_account.organization_changed.v1`, and the methods deprecated in 0.114.0.

- 2dc4a1d: The manifests list their rule-check-only actions in the new `ruleCheckActions` (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). `organizations`: `organization.merge.finalize`, `organization.personal.provision` and `organization.update`. `customer_accounts`: `customer_account.register_standalone` and `customer_account.register_social`. `catalog`: `product.bulk_update.item`, `product.duplicate`, `product.scoped_values.copy_to_channels`, `product.scopes.update` and `product.url_keys.update`. No behaviour changes; the field-rule seal now finds each action's owner from the manifest instead of from its namespace.
- bccf2db: **The module page says that a bound API key cannot change a profile field that has a write permission** (#2105). Once a deployment sets a `writePermission` on `customer_account.email`, `.firstName` or `.lastName`, a write that changes that field with an API key bound to an organization is refused with `403 FIELD_WRITE_FORBIDDEN`, `details[].reason` `api-key-scopes-unresolved`, as on the organization field set. The page says why, and what an operator can do instead: leave the field unguarded, or make the write from an administrator who holds the permission, or with an unbound key. Documentation only; the behaviour is unchanged.
- af68941: The recorded owner returning to their own personal organization gets the role provisioning gave
  them, **Administrator**, not **Member** (issue #2147). Nobody else gets it by default.

  - `MembershipPort.changeOrganization` in the mode `move` (`customer_account.organization.change`)
    with no `organizationRoleId` resolves the target's predefined _Administrator_ role only when the
    moving account is the one the personal organization records as its owner. In every other case it
    resolves the target's _Member_, as before: a company, another account already standing in a
    personal organization (a same-organization re-assign skips the #1407 membership refusal), and
    every member of a legacy personal organization that records no owner. A role the caller names is
    kept.
  - `PersonalOrganizationPort.isOwnPersonalOrganization(organizationId, customerAccountId)` is new.
    It reads only and answers `true` only for a personal organization whose recorded owner is that
    account. It answers `false` for a company, an unknown id, another account and a personal
    organization with no recorded owner. **This is a minor change for implementers:** a class or
    test fake that implements `PersonalOrganizationPort` no longer type-checks until it adds
    `isOwnPersonalOrganization`. Callers are unaffected. `@endora-commerce/contracts` is a minor
    change for the same reason: it declares `PersonalOrganizationPort`, which gained the method.
  - The move path of `customer_account.organization.change` now asks the single-owner rule of a
    personal organization (#1407) on the Command's own transaction, through
    `PersonalOrganizationProvisionApi.assertMembershipAllowedWithin(em, organizationId,
customerAccountId)` (#2188), instead of `PersonalOrganizationPort.assertMembershipAllowed` on a
    transaction of its own. A legacy personal organization with no recorded owner is row-locked
    before its members are counted, so of two concurrent moves of different accounts into an empty
    one exactly one succeeds and the other is refused `422 ORGANIZATION_PERSONAL`.
  - `POST /api/v1/admin/customers/:id/organization` with a personal organization names no role and
    leaves the default to the Command. The owner returns as its _Administrator_, and assigning the
    owner to the personal organization they already stand in no longer demotes them to _Member_.
    Any other account keeps _Member_, so `customers:manage` alone grants no Administrator role.
    Assigning to a company is unchanged.

  `MembershipChangeInput.organizationRoleId`'s doc comment states the new default. No setting,
  permission, migration or existing signature changes.

- faf8f38: `customer_account.organization.change` in the mode `move` now refuses to demote an Organization's last active Administrator in place (issue #2226). This is the Command behind `MembershipPort.changeOrganization`. A move into the account's own Organization with a role other than _Administrator_ is a role change, but the last-administrator guard ran only when the source and target Organizations differed. Such a call could leave an Organization with no active Administrator. It is now refused with `409 ORG_OWNER_DEPLETION` and the same message as a move out.

  - The check is the one `customer_account.change_role` applies. The Organization's active administrators are locked with the account and counted.
  - Personal Organizations are not exempt, because the Organization is not left.
  - No Organization row is locked.

  A move in place that promotes, or that names the role the account already holds, is unchanged. The mode `merge` is unchanged.

- fd8aede: Deleting an Organization role no longer deadlocks against a concurrent role change (issue #2234). `organization_role.delete` holds the Organization and its role rows `for update` and then moves each holder through a `change_role` child. A standalone write that moved one of those holders to the replacement role locked the account first and waited on the role row at flush, so PostgreSQL aborted one of the two with `40P01`. This affected `change_role`, `promote_organization_admin`, a move within an Organization (`customer_account.organization.change`) and `CustomerAccountMemberWritePort.attachToOrganization`.

  Every write that changes an existing account's role now takes the Organization the new role belongs to `for share` before it locks the account, and then reads the role again on its own transaction:

  - `change_role` and `promote_organization_admin` take the account's Organization.
  - A move within an Organization takes that Organization. A move into another Organization takes the target inside its existing lock step, after the personal-membership rule.
  - The mode `merge` takes the survivor before it locks the account. It runs as its own Command, so its merge holds no Organization row for it.
  - The attach takes the target after the personal-membership rule and before the write.

  Behaviour:

  - A role change, promotion, move or attach that names a role deleted while it waited now answers `404 NOT_FOUND` ("Organization role not found."). It used to fail with a foreign-key violation (`23503`).
  - When the role change commits first, the deletion that waited now succeeds; it no longer finds the moved account among the holders.
  - `promote_organization_admin` now locks the account and reloads it, like `change_role`. It answers `409 VERSION_CONFLICT` when another write changed the account's Organization or role while it waited.
  - Two identical concurrent writes no longer conflict. When the reloaded account already holds the Command's own target (the same Organization and the role it was about to write), the Command answers as its no-op and records and emits nothing. This covers `change_role`, `promote_organization_admin` and a move. A double-submitted promotion or role change now gives one change, one audit entry and one event, instead of a `409 VERSION_CONFLICT` for the second call. Any other change of Organization or role while the Command waited still answers `409 VERSION_CONFLICT`.

  The order is stated once, on `lockSubjectAndAdministrators` in `customer-account-role-rules.ts`. Its closing statement used to say that no `organizations` Command holding a row `for update` locks an account row. That was wrong: `organization_role.delete` does, through its `change_role` children. The statement now names that case and says why it cannot close a cycle.

  Not on a published subpath, for code that builds them by hand from the package's `dist` files: `lockRoleOrganization`, `rereadRole`, `roleNotFound` and `AccountTarget` are new in `customer-account-role-rules.ts`. `lockSubjectAndAdministrators` takes an optional `target` and now answers `{ others, satisfied }`, and `lockMember` answers `satisfied` beside `lastAdministrator`, and `CustomerAccountMemberWriteService` now needs `organizationWithin` and `findRoleWithin` beside `assertMembershipAllowedWithin` from `PersonalOrganizationProvisionApi`.

- 5473501: An Organization merge can no longer demote the surviving Organization's last active Administrator (issue #2239). `customer_account.organization.change` in the mode `merge` skips the last-administrator refusal because its source is being archived, but it also accepted an account that was already in the survivor and wrote the role mapped from the merge batch's earlier, unlocked read. An account that an operator moved into the survivor and promoted while its batch was in flight was then written back to the stale mapped role, with no refusal, even when that left the survivor without an active Administrator.

  In the mode `merge`, an account already in the survivor is now not written, whatever its role. The Command decides on the locked account row and answers its no-op: `changed: false`, no audit entry, no `customer_account.organization_changed.v1` event. The merge participant therefore counts such an account as not moved. An account still in the loser moves as before, and an account in neither Organization is still refused `409 RECORD_MERGE_IN_PROGRESS`.

- 1337a7c: The audit entry of a buyer's own `customer_account.create` or `customer_account.register_standalone`
  now names the module that claimed it (issue #2250). When `customerAccountCommandPort.create` or
  `createStandalone` accepts a `buyerSelfService` call grant, the Command's after-state carries
  `buyerSelfServiceCaller: '<moduleId>'`, the module id of the verified grant — `customers` for the
  storefront registration, `organizations` for the invitation acceptance. A call without the option,
  and a creation run as another Command's child, record no such key. No signature changes.
- 67727e7: **Breaking change** for a module that calls `customerAccountCommandPort.createStandalone` or
  `create` with `buyerSelfService`: the port checks the option against the caller grant the kernel
  minted for `customer_account.register_standalone` or `customer_account.create` (issue #2207) and
  refuses `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` otherwise, before hashing a password or
  building the Command. Pass `ctx.buyerSelfServiceCallGrant(action)` after listing the action in your
  manifest's `buyerSelfServiceCalls`. `customerAccountMemberCommandPort.prepareCreate` no longer takes
  a claim and holds no grant. A call without the option is unchanged.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-call-grant

- aa2ce81: The buyer's own writes carry the module's buyer-self-service grants (`ctx.buyerSelfServiceGrant`,
  issue #2172) instead of `buyerSelfService: true`: `customer_account.register_standalone` and
  `customer_account.create` when their caller claims buyer self-service, and
  `customer_account.register_social` always. The storefront registration, the invitation acceptance
  and the federated sign-in run as before. `makeRegisterSocialCommand` takes the grant in its deps,
  `makeRegisterStandaloneCommand`'s `buyerSelfService` option is the grant,
  `CustomerAccountCommandService` takes optional `buyerSelfServiceGrants`, and a buyer's own write
  asked of a factory or port holding no grant refuses rather than run without the claim.
- 01c8a0b: The retention sweep's scrub, `customer_account.anonymized`, carries the module's erasure grant
  (`ctx.erasureGrant`, issue #2171), so it still passes a deployment's catch-all `admit` after the
  Command Bus started refusing an erasure without its grant. `makeAnonymizeCustomerAccountCommand`
  takes an optional `erasure`, and `CustomerAccountCommandService` an optional `anonymization` grant.
- Updated dependencies [b01d481]
- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [e78df9b]
- Updated dependencies [5146a95]
- Updated dependencies [1ca6cce]
- Updated dependencies [7f60d3a]
- Updated dependencies [dfe5374]
- Updated dependencies [15c6465]
- Updated dependencies [1cd06ea]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [cc5256c]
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
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [20106cb]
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
- Updated dependencies [2dc4a1d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [8dc924e]
- Updated dependencies [d12ef9a]
- Updated dependencies [f2715a9]
- Updated dependencies [57e97cc]
- Updated dependencies [57e97cc]
- Updated dependencies [1e5d7f1]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [06fe853]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [888d4ce]
- Updated dependencies [18549a1]
- Updated dependencies [b98364f]
- Updated dependencies [08c7034]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [38c65c7]
- Updated dependencies [abbb71e]
- Updated dependencies [6696879]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [c81921d]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [56c9c78]
- Updated dependencies [ffb5695]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [8dbb5ac]
- Updated dependencies [202a350]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [87c2b36]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/mod-organizations@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/admin-kit@0.114.0

## 0.113.0

### Minor Changes

- 2661054: **`customerAccountCommandPort` — every server-side write on a customer account** (issue #1822, `specs/186-aggregate-ports/` US3). Another module, an overlay or an integration worker creates, registers, edits, blocks, unblocks, deletes, restores and anonymises an account, sets its customer group, custom-field values, roll-up capability, role and preferred language, promotes it and marks its address verified through the published port, with the ambient actor (the system actor under `withSystemScope`) and an optional `source` code recorded in the audit entry. `customers`' and `organizations`' admin endpoints run their writes through it, so both see one write path. See _Server-side writes_ on the module's page.

  Block, unblock, soft delete, restore, the customer-group assignment, the standalone registration, the anonymisation, the profile update and the e-mail verification are now Commands: the change and its audit entry commit together (the first five recorded their entry after the write, on another connection), command hooks can see them, and the action strings and audit state are unchanged. A block and a soft delete now refuse the last active, unblocked administrator of a company Organization themselves (`409 ORG_OWNER_DEPLETION`, counted under a lock) and end the account's sessions once they have committed; a session-store failure is logged and no longer fails the request. Their entries now carry the request's IP address, user agent and id, as every Command's entry does. The preferred-language entry of a server-side write records the caller's `source`, or `null`.

  `customerAccountLifecycleWritePort` (except its two Organization moves) and `customerAccountMemberWritePort` (except `attachToOrganization`) are deprecated and delegate to the new port; `actorAdminUserId` and `audit` passed to them are ignored — the actor and the request metadata are the ambient ones.

  For code that builds the services by hand: `CustomerAccountLifecycleWriteService` takes `(emFactory, auditLog, twoFactorEnrolments, { commands, reads })`; `CustomerAccountMemberWriteService`'s fourth argument may carry the aggregate `port`; `CustomerAccountPreferenceService` takes the port as an optional third argument.

- ca23912: `CustomerAccountReadPort.findById` and `findByIds` accept `include` beside their lookup options (`CustomerAccountLookupOptions & EntityExtensionReadOptions`), and `searchByEmail` and `listAll` a trailing `options?: EntityExtensionReadOptions`; each returns `WithEntityExtensions<CustomerAccountRecord>` (`specs/187-side-table-extensions/` B2). `include: ['extensions.<moduleId>']` attaches that module's side-table values for `customer_accounts.CustomerAccount` through the platform's `entityExtensionReads`, on the port's own entity manager. Additive: without `include` every method answers exactly what it answered before.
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

- a3e5547: Organization and Customer custom fields can now be list filters (issue #1903), as order, quote
  request, opportunity, project and task fields already could.

  - `custom_fields`: the `organization` and `customer` entity types offer the _Use as list filter_
    option (`listFilter: true` in `GET /api/v1/admin/custom-fields/entity-types`); a definition of
    either type may set `listFilter`, which was refused with `422 list_filter_unsupported` before.
  - `organizations`: `GET /api/v1/admin/organizations` takes `customFieldFilters` (the JSON shape
    of `customFieldFiltersQueryParamSchema`), and the new
    `GET /api/v1/admin/organizations/custom-field-filters` (`customers:read` or `customers:manage`)
    answers the offered fields. The Organizations list screen shows them behind _More filters_ to
    an administrator holding `custom_fields:read`.
  - `customers`: `GET /api/v1/admin/customers` takes `customFieldFilters`, and the new
    `GET /api/v1/admin/customers/custom-field-filters` (`customers:read`) answers the offered
    fields. The Customers list screen shows them the same way.
  - `customer_accounts`: `customerAccountAdminSearchPort.search()` applies the new
    `customFieldCondition` criterion.

  A filter narrows the list within the caller's reach — a sales representative still sees only the
  Organizations and customers of their book — and the total and the pages are those of the narrowed
  set. A field the list does not offer answers `400 CUSTOM_FIELD_FILTER_UNAVAILABLE`, naming it.
  `organizationsModule()` and `customersModule()` take an optional `customFieldListFilter` option;
  a composition that leaves it out offers no fields and refuses any filter it is sent.

- 533f9f8: The membership move and the members of an Organization merge (issue #1907).

  - New port `membershipPort` (`changeOrganization`, `changeCommand`): moves a customer account to
    another organization as one audited, hookable Command, `customer_account.organization.change`
    (declared hookable for `beforeCommit` and `afterCommit`), publishing
    `customer_account.organization_changed.v1`. Mode `move`: the target's Member role by default, and
    the last active administrator of a company may not leave (`409 ORG_OWNER_DEPLETION`). Mode
    `merge`: only inside the running merge that moves the account, with the role the merge's role map
    names, exempt from the last-administrator refusal. No permission is checked; the caller is the gate.
  - In an Organization merge the duplicate's members — removed and blocked ones included — move to the
    organization that stays in the `members` phase, one membership Command per account.

- 5ab72ad: **Customer-account writes are hookable** (`specs/193-admin-form-extensions/` FR-110, FR-114, D-300). `@endora-commerce/contracts` exports `CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS` with three refs, each offering `beforeCommit` and `afterCommit`: `create` (`customer_account.create`), `updateProfile` (`customer_account.update_profile`) and `customFieldsUpdate` (`customer.custom_fields.update`), all on the object type `customer_account`. Their data types are new exports too: `CustomerAccountCreateHookData` (`customerAccount`, the uncommitted record), `CustomerAccountUpdateHookData` (`customerAccount` as the after-state, plus the sorted `changedFields` and `changedCustomFields`) and `CustomerAccountOutbox` (`customerAccountId`, `organizationId`, `changedFields` and `changedCustomFields`, the last listing the custom-field keys a `customer.custom_fields.update` changed and `[]` on the other two: ids and field names only). The change is additive.

  `customer_accounts` lists the three actions in its manifest `hookableActions` and supplies their hook and outbox data, so a module that depends on it can veto one of these writes inside its transaction, or react after it commits, through the outbox. `customer_account.create` is also run as the child Command of a storefront registration, and a hook sees those runs too, with no `extensions`. `customerAccountCommandPort`'s `create`, `updateProfile` and `setCustomFieldValues` forward the caller's `options.extensions` to the hooks; a key that no present hook module claims is refused with `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. With no hook registered, the three writes behave as before.

- f182877: The storefront's own registrations are buyer self-service (`specs/193-admin-form-extensions/` D-300.10 as amended by D-300.31).

  - `customerAccountCommandPort.createStandalone(input, { buyerSelfService: true })` puts the flag on `customer_account.register_standalone`. Its child `organization.personal.provision` inherits it, so a deployment's tightened field rule does not refuse the visitor. Without the option a `system` caller is bound. `customers`' storefront registration passes it.
  - The federated sign-in's account and personal organisation are one Command, `customer_account.register_social`. Before, it was a hand-audited transaction. It records the same entry under the same action, declares `buyerSelfService`, and runs the provisioning as its child on its one transaction.
  - The manifest lists both actions in `buyerSelfServiceActions`.

- c18ca59: **`customer_accounts` declares the `customer_account` field set** (`specs/193-admin-form-extensions/` WP-E3, FR-041, FR-081, D-300.10, D-300.33).

  - The manifest declares `fieldSets: [CUSTOMER_ACCOUNT_FIELD_SET]`, and the backend registers its writers with `ctx.fieldSets`: the hookable `customer_account.create`, `customer_account.update_profile` and `customer.custom_fields.update`, and, rule-check-only, the two self-registrations `customer_account.register_standalone` and `customer_account.register_social`. Both registrations now supply hook data for the field-rule check; neither becomes hookable, and a hook registered on either is refused at composition.
  - `CustomerAccountCreateInput.buyerSelfService` is honoured: `customer_account.create` declares `buyerSelfService` when its caller says so (the invitation acceptance), and the manifest lists the action in `buyerSelfServiceActions`. An operator's member create is unchanged.
  - The field set invites no server-enforced kind yet, so no deployment rule binds an account write today. The writers are registered so that slot hooks ride on the hookable ones and the widening, once the erasure question (#2039) is decided, changes `accepts` alone.

### Patch Changes

- 2206909: `@endora-commerce/platform`: new `EventBus.afterScope(fn)` (issue #1926). Inside an
  `EventBus.run` scope it queues `fn`; when the scope's function resolves, the queued functions
  run in order, each awaited, and only then do the scope's buffered events dispatch. When the
  scope throws, they are discarded with the events. Outside any scope `fn` runs and is awaited
  immediately. `CommandBus.run` wraps its transaction in a scope, so for a Command `fn` runs after
  the commit. A deferred function that throws is logged the way a failing event handler is; the
  remaining deferred functions still run, the events still dispatch, and the scope does not reject.

  `SalesChannelMembershipService` (`salesChannelMembershipPort`) now enlists in the caller's
  transaction when `options.em` has one open. Each `sales_channel.membership.changed` audit entry is
  recorded with `AuditPort.recordWithin(options.em, …)`, so it rolls back with the caller. Before,
  a vetoed `organization.create` or a failed `organization.register` left entries behind for an
  Organization that was never created. The Organization access-cache drop is deferred with
  `EventBus.afterScope`, so it runs after the commit and before `sales_channels.membership_changed`
  is dispatched. Before, it ran before the commit, and a request in that gap could re-cache the old
  channel set for up to five minutes. Callers that pass no `em`, or an `em` with no transaction
  open, behave as before. If you call the writer with `em` from a plain `em.transactional(...)`
  outside a Command, wrap that transaction in `eventBus.run(...)` to get the post-commit drop.
  Without that wrapper the drop runs at once.

  `@endora-commerce/mod-customer-accounts`: standalone registration and the federated sign-in's
  account creation run their transaction inside an `EventBus.run` scope, so the personal
  organisation's access-cache drop follows the commit.

  `@endora-commerce/contracts` and `@endora-commerce/mod-sales-channels`: documentation only. The
  `SALES_CHANNEL_AUDIT_ACTIONS` header and the `sales_channels` developer guide say when a
  membership entry is co-transactional.

- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [d6ef074]
- Updated dependencies [4f23016]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [e8cfcf6]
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
- Updated dependencies [7c3bcf5]
- Updated dependencies [a3e5547]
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
- Updated dependencies [8b80bd6]
- Updated dependencies [f182877]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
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
- Updated dependencies [af719ba]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/mod-organizations@0.113.0
  - @endora-commerce/platform@0.113.0
  - @endora-commerce/admin-kit@0.113.0

## 0.112.0

### Patch Changes

- 19885e5: Issue #1338: two operator writes on the organization screens now run as Commands on the Command Bus, so each write and its audit entry commit together. Before, the audit entry was written after the change was saved, and a failure in between left a change with no audit entry.

  - Deleting an organization (`DELETE /api/v1/admin/organizations/:id`) runs the `organization.delete` Command. The response, the `404` and the `409 has_children` refusal are unchanged, and so is the entry: the status, VAT status, whether it is personal, the parent by id and the version.
  - Turning a member's roll-up on or off (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup`) runs the `customer_account.set_subtree_rollup` Command of `customer_accounts`, which records the flag before and after and names the operator. Each toggle now writes this one entry. The second, hand-written `customer_account.admin_rollup_change` entry is no longer recorded. If you filter the audit log on `customer_account.admin_rollup_change`, filter on `customer_account.set_subtree_rollup` instead. Older entries keep their action.

- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

- 28181ed: One card implementation with density tokens (issue #1438, UX audit DS-04; SHELL-18 #1502). This
  changes how every admin card looks, including the cards third-party modules render.

  - `theme.css` declares `--card-pad` (16px), `--card-pad-sm` (12px), `--card-gap` (16px),
    `--section-gap` (24px), `--fs-page-title` (20px), `--fs-section-title` (14px) and `--fs-hint`
    (12px). A client can redeclare them after the import like any other token.
  - `Card`, `CardHeader`, `CardContent` and `CardFooter` pad with `--card-pad` (16px) instead of
    `p-6` (24px). `CardContent` drops its top padding only when it follows a `CardHeader`, so a
    card without a header no longer needs `className="pt-6"`. Every part carries a `data-slot`.
  - `CardTitle` renders an `h2` by default and takes `as` (`h2`–`h6`, or `div` to stay out of the
    heading outline); its size is `--fs-section-title` (14px, was 16px). A `CardTitle` that wrapped
    its own `<h2>` now nests a heading in a heading: pass the `id` to `CardTitle` and drop the inner
    element. A test that found a card title with `getByText` still does; one that counted headings
    now counts the card titles too.
  - `<Card flush>` removes the content padding and clips the corners, for a table that runs to the
    card's edge. New types: `CardProps`, `CardTitleProps`, `CardTitleElement`.
  - `.b2b-card`, `.b2b-card--clickable` and `.b2b-card__head` / `__title` / `__sub` / `__body` /
    `__body--flush` / `__foot` are **deprecated** but still published; they read the same tokens.
    The only visible change there is the header's vertical padding, 14px to 12px. Use `Card`.

  Every module's card call sites drop the `pt-6` workaround and the redundant `text-base` on
  `CardTitle`, and the 14 titles that wrapped their own `<h2>` carry the `id` themselves.

- 9f37a4c: The settings and admin screens show an action's result beside the control that caused it. They no longer show it as a success banner at the top of the page (issue #1499, UX audit SALES-17; owner decision DEC-12 a). Each result is an `InlineStatus`, a polite status region that is mounted before it has any text, so screen readers announce it. Errors are still a page-level banner, and an error clears the result region.

  - Dictionaries (Languages, Currencies, Countries): "Made default", "Saved" and "Deleted" appear in the list toolbar, beside the add button.
  - E-mail branding, global search configuration, the ordering defaults panel (when it has its own Save) and the PWA screen: "Saved" appears beside Save. On the PWA screen, each action's result appears beside its own button: reset to global, icon upload, VAPID key generation, and push send. Changing the scope clears them.
  - Taxes, admin users and admin roles: the saved tax rule, the reset password and the deleted role appear beside the header's "New …" button.
  - Customer groups, payment methods and delivery methods: a save appears beside the form's title. On customer groups, a deletion is announced to screen readers only, because the deleted row is already gone from the list.
  - SEO: a regenerated sitemap appears in the sitemap card's header.
  - Webhooks: "Replay queued" appears in the deliveries card's toolbar.

- 2d0537e: The admin customers list (`GET /api/v1/admin/customers`) now orders by `id` after the creation time when no search field is selected, so accounts created in the same instant no longer repeat or go missing across pages (#1760).
- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- 4425200: The Customer groups screen is now a standard list page. _New customer group_ in the header opens a dialog, so the create form is no longer always open above the list. _Edit_ and _Delete_ are in each row's action menu, and _Delete_ asks for confirmation first. An empty list shows an empty state with a create action. In a new group the code is proposed from the name, and a code another group already uses is refused rather than overwriting that group.
- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [2c67b8b]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [1042e2a]
- Updated dependencies [19885e5]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [b2ae377]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [988436f]
- Updated dependencies [932821f]
- Updated dependencies [ced3b46]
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
- Updated dependencies [e9af4f0]
- Updated dependencies [87fb9c3]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [998ac87]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [7329865]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [45fd8dc]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [204b98c]
- Updated dependencies [a02b5e6]
- Updated dependencies [df16345]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [b2c1723]
- Updated dependencies [ab0ad24]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
- Updated dependencies [bfc21d3]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [3f7b5ae]
- Updated dependencies [b98739c]
- Updated dependencies [4e7afbf]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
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
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/mod-organizations@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0

## 0.111.0

### Minor Changes

- f39d37f: Account custom-field values at creation (`specs/175-buyer-input-custom-fields/`).

  - `CustomerAccountMemberWritePort.create` stores `CustomerAccountCreateInput.customFieldValues` as given (`{}` when absent). The bag is already validated by the caller through custom_fields' value port — the registration surface or the admin member create — and is not re-validated here.

- 695636f: An account's creation is now the `customer_account.create` Command (`specs/176-command-hooks-outbox/`
  FR-002, FR-004).

  - A new port, `customerAccountMemberCommandPort`, prepares it. `prepareCreate(input)` hashes the
    password before any transaction and returns a builder whose `.command({ organizationId,
organizationRoleId })` a caller runs as a child of its own Command through `ctx.run`.
  - `customerAccountMemberWritePort.create` keeps its contract. It now runs the same Command through
    the Command Bus, so the bus writes the `customer_account.create` audit entry. The action, the
    object and the audit state are unchanged, and the port's own hand-written entry is removed. The
    entry now also carries the request id, IP address and user agent.
  - `CustomerAccountMemberWriteService`'s fourth constructor argument is now
    `{ commandBus, roles? }`. `create` refuses without a bus instead of writing unaudited. Only a
    hand-built service is affected: the composed port is wired as before.

- 32384c9: Issue #470 (D-288): a customer account's audit entries carry names and structure, never its values. The platform audit log is one table read under `audit_log:read` without organization reach, so a tenant's account data no longer reaches it.

  - `customer_account.update_profile` records `changedFields` instead of the e-mail and the names before and after.
  - `customer_account.create`, `.register_standalone` and `.register_social` record `changedFields` (the fields the account was created with), `organizationRoleId` and `emailVerified` instead of the e-mail and the organization.
  - `customer_account.organization_assigned`, `.organization_unassigned` and `.attach_organization` record the move as `changedFields: ['organizationId', 'organizationRoleId']` with the role ids, without the organization ids (the tenant anchor).
  - `customer_account.blocked` and `.unblocked` record `hasBlockReason` instead of `blockReason`.
  - `customer.custom_fields.update` records `changedCustomFields` instead of the custom field values before and after.
  - `customer_account.change_role`, `.remove_member` and `.promote_organization_admin` record the role as `{ id, kind }`, without a custom role's name.
  - `CUSTOMER_ACCOUNT_AUDIT_KEYS` lists the keys an account audit state may hold, and a sentinel test per write holds it to that list.
  - No history reads an account's values back from the audit log, so no value store is added: the account row holds the values. Audit entries written before the upgrade are not rewritten.

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new customer account entries show field names instead of values. See _Customer account values leave the platform audit log_ in the upgrade guide.

- d0c5dc8: A customer account records the language its owner reads (issue #652). New column `customer_accounts.preferred_language` (`varchar(35)`, nullable, not backfilled); run your migrations.

  - **Captured at creation** from the creating request's `Accept-Language` header, resolved against the request's sales channel by `requestScopeLanguage` (q-weighted) — business and individual registration, invitation accept and a first federated sign-in. An operator's direct create records none.
  - **Filled at sign-in while unknown.** A password sign-in stores the request's language once the password, the block and the store access have been accepted, before any second factor; it never replaces a language the account already has, and a failed capture is logged without failing the sign-in. A refused sign-in and an impersonation store nothing.
  - **New port `customerAccountPreferencePort`** (`CustomerAccountPreferencePort`): `setPreferredLanguage` for the account holder's own choice and `captureIfUnset` for a sign-in. Both run the new `customer_account.set_preferred_language` Command, whose audit entry is `{ changedFields: ['preferredLanguage'], source }` and never contains the language. A write that changes nothing writes no audit entry.
  - `customerSocialLoginPort.autoCreate` accepts `context.preferredLanguage`.
  - The anonymisation sweep erases the language. An account anonymised earlier that still holds one is listed as due and finished by the next sweep, without a second announcement.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- 2e603f7: Admin screens confirm destructive and consequential actions in the kit's `ConfirmDialog` rather
  than the browser's `window.confirm()` (issue #313). This covers deleting, revoking, removing and
  resetting across these modules, switching a module off on the Modules screen, undoing a bulk
  edit, making a sales channel the default, and preparing a customer's basket from a quote. The
  dialog names the action on its confirm button (for example _Delete_, _Revoke_, _Unassign_), and a
  destructive question opens with focus on Cancel.

  The three native `alert()` calls are now notices on the page: deleting an attachment type that is
  still in use (`catalog`), unassigning a channel's default warehouse (`inventory`), and activating a
  megamenu binding that replaces another (`megamenu`, announced through a live region). Renaming a
  setting group (`settings`) uses a one-field dialog instead of `prompt()`. Removing a colour from
  the page builder's palette (`page-builder-admin`) is confirmed inline in its row, because the
  palette is already a modal.

  Several of these questions were untranslated English literals. They are now bundle keys in
  English and Polish: the country, currency and language deletes (`dictionaries`), the e-mail block
  and template deletes (`transactional_emails`), the setting-group delete and rename and the setting
  reset (`settings`), and the sales-channel delete and rebind questions (`sales_channels`). The
  assets-library folder delete no longer says "OK = … / Cancel = …". `mod-i18n` adds
  `common.confirm.title` and the subscription-cancel button labels.

  Two native dialogs stay on purpose: the unsaved-changes navigation guard
  (`use-unsaved-changes-prompt`), which has to answer synchronously inside the click it intercepts,
  and the settings screen's discard-on-channel-switch guard, which is the same kind of guard. They
  will be replaced together in a later change.

- a3b1da5: Customer-group admin replies are described by their contract (issue #599, section 6):

  - `@endora-commerce/contracts` publishes `customerGroupListResponseSchema` / `CustomerGroupListResponse` for `GET /api/v1/admin/customer-groups`, a `data` array of `customerGroupSchema` rows. The rows were already described, but the list envelope was not.
  - `mod-customer-accounts` builds every customer-group reply as the contract's `CustomerGroup` instead of `Record<string, unknown>`. The list handler returns `CustomerGroupListResponse` and the upsert handler returns `{ data: CustomerGroup }`. The admin customer-groups client's `AdminCustomerGroup` is now an alias of the contract's `CustomerGroup` instead of a hand-written interface of the same shape. Nothing on the wire changes.

- b064fec: Documentation only. The module page (English and Polish) names the customer sign-in routes as served (`/api/v1/auth/customer/login` and `/logout`, by `organizations`), the customer-group admin routes and where the password hasher lives.
- Updated dependencies [baa0dae]
- Updated dependencies [ee0698d]
- Updated dependencies [0e16877]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [f8382b4]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [8abfd03]
- Updated dependencies [7616ef1]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [644739b]
- Updated dependencies [fc16db9]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [ecbf12a]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [990e457]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [a2d306f]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [5c148de]
- Updated dependencies [577e94c]
- Updated dependencies [4d0a26d]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [75027ef]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [20cda0c]
- Updated dependencies [d1cbf57]
- Updated dependencies [1774bf5]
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
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [5f8eede]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [b064fec]
- Updated dependencies [42a9a4b]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/mod-organizations@0.111.0
  - @endora-commerce/platform@0.111.0

## 0.110.0

### Minor Changes

- a206da9: Every customer account holds an organization role (`specs/170-organization-roles/`, WP-02b).

  - Migration `Migration20261103T190132CustomerAccountsOrganizationRoleAssignment` adds `customer_accounts.organization_role_id`, backfilled for every account (blocked and deleted ones included) from `role` — and to _Administrator_ for every account of a personal organization, whose `role` is left as it was — then `not null`, a composite foreign key to the account's own organization's roles (`on delete restrict`), and a `before insert` trigger that fills it for a row inserted without one.
  - Changing a member's role, removing a member and the operator's break-glass promotion are the Commands `customer_account.change_role`, `customer_account.remove_member` and `customer_account.promote_organization_admin`, audited against the organization; a role change emits `customer_account.organization_role_changed.v1`. The last-administrator refusals (`CANNOT_DEMOTE_LAST_ADMIN`, `CANNOT_REMOVE_LAST_ADMIN`) now count active (unblocked) administrators under a row lock, so two concurrent demotions cannot both pass. `RoleService` and its `customerRoleService` registration are removed; `customerRolePort` keeps its shape.
  - New port `customerAccountRoleCommandPort`; `customerAccountReadPort.countAdministrators`; the account record carries `organizationRoleId`; `customerOrgResolver` answers it, so the request actor carries the member's role.
  - Self-registration and an account created by a federated sign-in hold their personal organization's _Administrator_ role; moving an account to another organization writes the destination's role with it.

- 9bfb0b8: The legacy two-value organization role is removed (`specs/170-organization-roles/`, WP-12). Breaking for every consumer that still names it. A member holds a role **id**, and what they may do follows from that role's permissions. Old → new:

  - `organizationRoleSchema` and `OrganizationRole` (`'organization_admin' | 'regular_user'`, from `common.ts`) are removed. Use `OrganizationRoleRef` (`{ id, name, kind }`) and `OrganizationRoleKind` (`administrator`, `member`, `custom`) instead.
  - `CustomerAccountRole` is removed, and so are `CustomerAccountRecord.role` and `CustomerAccountCreateInput.role`. Read and write `organizationRoleId` instead; it is required on create.
  - `CustomerAccountReadPort.countByOrganizationRole(organizationId, role, options)` is removed. Use `countAdministrators(organizationId, options)`, which takes the same options. `listByOrganization` still answers the Organization's _Administrator_ holders first, then by creation date.
  - `CustomerRolePort.changeRole(organizationId, customerAccountId, newRole)` is removed. Use `customerAccountRoleCommandPort.changeRole({ organizationId, customerAccountId, roleId })`, the `customer_account.change_role` Command. `customerRolePort` keeps `listMembers` and `removeMember`.
  - `RfqCustomerContext.isOrgAdmin` is removed. Ask `OrganizationPermissionPort.isAdministrator(subject)` instead (research R-30). `carts`, `orders`, `quick_order` and `shopping_lists` no longer pass it.
  - `OrganizationRecord.requiresCartApproval`, `OrganizationCartApprovalWritePort` (the container name `organizationCartApprovalWritePort` is no longer registered), `CartApprovalPolicyWriteResult`, `setCartApprovalPolicySchema` / `SetCartApprovalPolicy` and `cartApprovalPolicyResponseSchema` / `CartApprovalPolicyResponse` are removed, together with the `organization.set_cart_approval_policy` Command. Approval now follows the member's `carts.order_without_approval` permission (OR-3), and the policy endpoints were already removed.
  - On responses, `role` is no longer described on `customerAccountSchema`, `customerLoginResponseSchema`'s `customerAccount` or `impersonationStartResponseSchema`'s `impersonatedCustomerAccount`. `organizationRole` is now **required** on all three, and `permissions` is required on the first two: every producer sends them. `POST /api/v1/admin/organizations/:id/impersonate` (`admin_users`) no longer sends `role` and now sends `organizationRole`, read through `organizationRoleReadPort` (an acknowledged dependency on `organizations`); `POST /api/v1/admin/customers/:id/impersonate` (`customers`) always sends it.
  - The request schemas `inviteMemberRequestSchema` (`{ email, role? }`), `changeMemberRoleRequestSchema` (`{ role }`), `adminDirectMemberRequestSchema` (`role?`) and `adminPatchMemberRoleRequestSchema` (`{ role, expectedUpdatedAt? }`) are removed. Use `inviteMemberToRoleRequestSchema`, `assignMemberRoleRequestSchema`, `adminDirectMemberToRoleRequestSchema` and `adminAssignMemberRoleRequestSchema`, which take `roleId`. They stay strict, so a body that still sends `role` is refused with `400`.
  - The customers CSV export (`import_export`) carries `organization_role_name` (a predefined role's English label, or a custom role's name) and `organization_role_kind` (`administrator`, `member`, `custom`) in place of its `role` column. It reads them through `organizationRoleReadPort`, a new non-binding `degrades-without` edge on `organizations`. The export is export-only, so no import is affected.
  - `carts`' published bundles (`i18n/en.json`, `i18n/pl.json`) drop five unread keys that described the removed policy and the administrator-only approval: `approval.banner.pending`, `approval.banner.rejected`, `approval.banner.policy_on`, `approval.banner.policy_off` and `reject.email.body`.
  - The `CustomerAccount` entity loses `role`. `Organization` loses `requiresCartApproval`, and `OrganizationInvitation` loses `role`, so its `organizationRoleId` is now required. Nothing writes the legacy value any more.
  - New migrations `Migration20261104T094535OrganizationsDropLegacyRoleColumns` (M4) and `Migration20261104T094540CustomerAccountsDropLegacyRoleColumn` (M5):
    - M4 drops `organizations.requires_cart_approval`, `organization_invitations.role` and the invitation default trigger that read it.
    - M5 drops `customer_accounts.role` with its index.
    - M5 also redefines the account default: an account inserted without a role holds _Administrator_ in a personal Organization, else _Member_.
    - Each `down()` re-derives the dropped values from the role reference.

- 2da23d2: `customer_account.anonymized.v1`: a customer account's anonymisation is announced once.

  - `@endora-commerce/contracts`: `CUSTOMER_ACCOUNT_ANONYMIZED_EVENT` (`'customer_account.anonymized.v1'`), `CustomerAccountAnonymizedEventV1Schema` and `CustomerAccountAnonymizedEventV1` — `{ eventId, occurredAt, customerAccountId, organizationId }`, strict, ids only.
  - `@endora-commerce/mod-customer-accounts`: `CustomerAccountLifecycleWritePort.anonymize` emits it on the in-process event bus after its write and its audit row, on the transition only — anonymising an account that is already anonymised emits nothing. A module holding data attributed to the account can erase it in the same step. The event is not offered to outbound webhooks. `CustomerAccountLifecycleWriteService` takes an optional sixth constructor argument, the emit callback; a service built without it announces nothing.

- 248bf1b: The audit log names a customer who acted for themselves (issue #741; `specs/170-organization-roles/` FR-065). Before this change, a role, invitation or member change made by an Organization administrator on the storefront was shown as _system_.

  - `@endora-commerce/contracts`: `auditLogEntrySchema` gains `actorCustomerAccountId`, nullable and optional. A payload without it still parses.
  - `@endora-commerce/mod-audit-logs`: each row from `GET /api/v1/admin/audit-log` carries `actorCustomerAccountId` and `actorCustomerLabel`. The label comes from the `customer_account` audit reference, the same lookup already used for impersonated customers. The audit log viewer renders such a row as _Customer: <label>_. The audit log viewer falls back to the short account id when there is no label.
  - **Breaking:** in `GET /api/v1/admin/audit-log/recent-activity`, `actorKind` gains the value `'customer'` beside `'admin'` and `'system'`. For those rows `actorDisplayName` is the customer's label. A consumer that switches exhaustively on `actorKind` must handle the new value.
  - `@endora-commerce/admin-shell`: the Recent activity card prefixes a customer actor with _Customer:_.
  - `@endora-commerce/mod-customer-accounts`: the `customer_account` audit reference now names the person as `<first> <last> (<e-mail>)`, or the e-mail alone when the account has no name. Before, it was the Organization's name. Impersonation rows (`… (as <customer>)` on Recent activity) now name the person too. `registerCustomerAccountAuditReferences` no longer takes an `OrganizationDetailsPort`.
  - `@endora-commerce/mod-i18n`: adds `auditLog.actor.customer` and `home.activity.actor.customer` in English and Polish.

- 54ad556: `customers.allow_registration_without_organization` is now read for the request's sales channel (issue #773). `POST /api/v1/customers/register` and `GET /api/v1/storefront/settings/customer-registration` (through `CustomerRegistrationService.allowsStandalone()`) resolve the value set for the channel the request resolves to, then the all-channels value, then the manifest default (`false`). Until now both read the system-default channel's value and applied it to every channel, so a value set only for another channel had no effect.

  **Behaviour change on upgrade.** An installation that enabled the setting only for its default channel had B2C registration on every channel; after this release it has it only on the default channel, and its other channels refuse standalone registration with `REGISTRATION_REQUIRES_ORGANIZATION`. To keep the previous behaviour, set the value for all channels, or for each channel that should offer it, on the admin settings screen.

  **Federated sign-up (`mod-customer-accounts`).** A first sign-in through an external identity provider (`GET /api/v1/auth/customer/oauth/:provider/callback`) creates an account through `customerSocialLoginPort.autoCreate`, which now reads the same setting for the channel the sign-in was started on (the channel `SocialIdentityService` carries out of the OAuth transaction) instead of the system-default channel. Where the setting is off for that channel the sign-in answers `registration_required` and creates no account; a caller that names no channel gets no account either. The same upgrade note applies: federated sign-up stops on every channel that does not have the setting on.

  **Outside a request** (no resolved sales channel), the `mod-customers` registration gate now answers `false` rather than the system-default channel's value. `customers.deletion_retention_days` and `customers.presence_freshness_minutes` still read the system-default channel.

### Patch Changes

- b2db8c3: English module names and admin sidebar labels are now sentence case, like the rest of the UI. The manifest `name` changes for 22 modules and for the platform's `_lifecycle` module ("Quote Requests" becomes "Quote requests", "API Keys" becomes "API keys", "Module Lifecycle" becomes "Module lifecycle"). The English `module.name` for Quick order, Quote requests and Shopping lists changes the same way. That string heads their permission groups on the organization role form and appears on the modules screen. The admin sidebar labels in blog ("Blog posts", "Blog categories", "Blog tags"), cms ("CMS pages", "CMS blocks", "CMS templates", "CMS hooks"), custom_fields ("Custom fields"), import_export ("Import / export"), newsletter ("Tags & fields") and transactional_emails ("Transactional emails", "Email blocks", "Email templates") change the same way. Product names (Google Analytics, Google Tag Manager, LinkedIn Ads, Meta Ads) keep their capitals. Polish strings do not change. If your code compares a manifest `name` against the old title-case string, update the comparison. Better, compare the module `id`.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- a6bc891: The customer federated sign-in redirect contract changes (issue #789). A refused customer sign-in is now sent back to `/login?error=<code>` with a code from the new `federatedSignInErrorCodeSchema` / `FederatedSignInErrorCode` in `@endora-commerce/contracts`. It no longer carries an English sentence. The codes are `unknown_provider`, `provider_unavailable`, `sign_in_cancelled`, `sign_in_expired`, `sign_in_failed`, `email_unverified`, `no_matching_account`, `account_blocked`, `registration_disabled_in_channel`, `mfa_setup_required`, `sales_channel_sign_in_required` and `sales_channel_not_permitted`.

  A storefront that matched the old sentences must map these codes and treat any other value as its generic sign-in failure. `registration_disabled_in_channel` is new. It replaces "No account found. Please create an account first." for a sign-up refused because personal (org-less) registration is off on the sign-in channel (`customers.allow_registration_without_organization` off); business registration stays open. The codes are redirect codes, not API `error.code` values, so they are lower-case and fall outside `errorCodeRe`. In `@endora-commerce/mod-mfa`, `SocialSignInResult`'s `registration_required` reason is renamed `registration_disabled_in_channel`. The Admin UI surface still receives its sentences, unchanged.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- a9398c8: The customer anonymization sweep is restartable (issue #800). It now scrubs a personal organization, then its saved addresses, and anonymizes the account last, so an account whose cascade was interrupted stays due and the next run completes it. Each account runs on its own: one that fails no longer stops the run, which anonymizes the others and then throws once, naming the failed account ids. A `ModuleDisabledError` still aborts the run.

  `PersonalOrganizationPort.anonymizeIfOrphaned` is convergent. It writes only the part of the scrub that is still missing, keeps an existing `deletedAt` (an operator's soft-delete), and records `organization.anonymized` in the same transaction as the scrub, only when something changed. It answers the organization on a repeat call too, and answers `null` only for an org-less account, a non-personal organization, or one that still has a live member.

  `POST /api/v1/admin/customers/:id/restore` answers `409 CUSTOMER_RESTORE_WINDOW_ELAPSED` once `customers.deletion_retention_days` has elapsed since the deletion, even before the sweep has anonymized the account. It used to succeed in that case. `CustomerDeletionService` takes the retention-days resolver as a new constructor argument. `CUSTOMER_RESTORE_WINDOW_ELAPSED` now has a sentence in English and Polish in `customer_accounts`' bundle, so both raise sites answer in the reader's language.

- 0b56038: The customer anonymization sweep now clears every field that can hold the person's data (issue #802). On a personal organization, `PersonalOrganizationPort.anonymizeIfOrphaned` also sets `legalName` to `null`, empties `orderConfirmationEmails` (so `orders` stops mailing those addresses) and clears all custom field values. A personal organization scrubbed by an earlier release is finished on the next sweep run. On the account, `CustomerAccountLifecycleWritePort.anonymize` also clears all custom field values.

  `CustomerAccountLifecycleWritePort.anonymize` now writes the scrub and its `customer_account.anonymized` audit entry in one transaction, and announces `customer_account.anonymized.v1` only after that commit. Before, the audit entry was written after the scrub had committed, so a crash between the two left an anonymized account with no audit entry.

  The two audit entries no longer store the data they erase. `customer_account.anonymized` no longer has `stateBefore.email`; its `stateBefore` is `{ anonymizedAt: null, customFieldKeys }`, the sorted keys that held a value. `organization.anonymized` no longer has `stateBefore.name`; its `stateBefore` records `wasDeleted`, `hadLegalName`, `orderConfirmationEmailCount` and `customFieldKeys` (the sorted keys that held a value).

- f00a20d: `CUSTOMER_ALREADY_DELETED` now has a sentence in English and Polish in `customer_accounts`' bundle (issue #828), so deleting an already-deleted customer answers in the admin's language instead of the raiser's English fallback. The sentence is worded to fit every raise site, including the refusal to impersonate a deleted customer (issue #814).
- 57145f7: The customer anonymization sweep now erases the reasons operators wrote about the customer (issue #843). `PersonalOrganizationPort.anonymizeIfOrphaned` sets a personal organization's `blockedReason` and `rejectedReason` to `null`; `CustomerAccountLifecycleWritePort.anonymize` sets the account's `blockReason` to `null`. The block or rejection itself is kept: the status, `blockedAt`, `rejectedAt`, `blockSource` and who applied the block. A company organization keeps its reasons.

  The audit entries record only whether a reason existed: `organization.anonymized` gains `stateBefore.hadBlockedReason` and `stateBefore.hadRejectedReason`, and `customer_account.anonymized` gains `stateBefore.hadBlockReason`. None of them stores the reason text.

  A subject anonymized by an earlier release is finished on the next sweep run. `CustomerAccountLifecycleWritePort.listDueForAnonymization` now also lists an anonymized account that still has a block reason or custom field values (left by a scrub before #802), whatever the retention cutoff, so raising `customers.deletion_retention_days` cannot strand it. For such an account, `anonymize` clears what is left and writes one more `customer_account.anonymized` entry. That entry's `stateBefore.anonymizedAt` is the original anonymization time, where the first scrub's is `null`; `hadBlockReason` and `customFieldKeys` say what was left. It keeps `anonymizedAt` and does not announce `customer_account.anonymized.v1` again. A personal organization with a reason left is finished whenever the sweep reaches its account.

  The `customers` module page now describes this, and says that audit entries written earlier keep the reason they recorded until #844 ships.

- 76d89ab: The daily anonymization sweep no longer enters the system scope when no account is due, so an idle instance stops writing one `tenant.escape_hatch` audit row a day (issue #857).

  - `CustomerAccountLifecycleWritePort` gains `hasDueForAnonymization(cutoff): Promise<boolean>`: whether `listDueForAnonymization(cutoff)` would list anything, answered yes or no over the same predicate. An implementation of the port outside this repository must add it.
  - The sweep tick reads `customers.deletion_retention_days` and asks that question before it enters its scope. A question that fails counts as yes, so the sweep then runs as before.
  - `CustomerAccountLifecycleWritePort.anonymize` locks the account row before it checks `anonymizedAt`, so two overlapping sweep runs anonymize an account once, with one `customer_account.anonymized` audit entry and one `customer_account.anonymized.v1` event.

- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [4b7543c]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [ca52dff]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [ff60e93]
- Updated dependencies [6f19230]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [3890037]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [2056a2e]
- Updated dependencies [5bbb389]
- Updated dependencies [d591bbe]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [8ad737c]
- Updated dependencies [d24be0e]
- Updated dependencies [a9398c8]
- Updated dependencies [90a4a76]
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
- Updated dependencies [289fc12]
- Updated dependencies [76d89ab]
- Updated dependencies [5cbffb9]
- Updated dependencies [6bd2ab7]
- Updated dependencies [ca120cc]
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
  - @endora-commerce/mod-organizations@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/admin-kit@0.110.0

## 0.109.0

### Patch Changes

- c99b4cd: The command-palette actions of the commerce modules (`carts`, `catalog`, `comparisons`, `credit_limits`, `customer_accounts`, `customers`, `custom_fields`, `delivery_methods`, `dictionaries`, `document_templates`, `import_export`, `inventory`, `invoice_ledger`, `invoices`, `payment_methods`, `price_lists`, `product_feeds`, `promotions`, `quote_requests`, `sales_channels`, `taxes`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`utwórz cennik`, `wyjaśnienie ceny`, `kolejność cen`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- 5038a3a: Multi-factor sign-in is now called **two-step verification** (Polish: **weryfikacja dwuetapowa**) in every user-facing string, replacing "two-factor authentication", "uwierzytelnianie dwuskładnikowe" and bare "2FA". Identifiers, permission codes (`mfa:reset`, `mfa:manage`), setting keys (`mfa.admin.totp_enforced` and its siblings) and error codes are unchanged.

  - `@endora-commerce/mod-mfa`: the four TOTP setting names (now "Admin UI — allow two-step verification", "Admin UI — enforce two-step verification", "Storefront — allow two-step verification", "Storefront — enforce two-step verification"; the `MFA_DEACTIVATION_BLOCKED` sentence quotes the new name), the English and Polish error sentences, permission labels, the Admin UI account-security screen, the manifest's module, setting and permission descriptions, and the federated sign-in refusal sentence. The `open-security` palette action also matches "two-step verification" / "weryfikacja dwuetapowa"; "two-factor", "2fa" and "dwuskładnikowe" still match.
  - `@endora-commerce/mod-i18n`: `adminRoles.field.requires2fa`, `adminUsers.column.twoFactor` and `organizations.detail.twoFactor`.
  - `@endora-commerce/mod-customers`: the reset actions on the customer list and detail screens.
  - `@endora-commerce/admin-kit`: the sentence shown when an administrator's password sign-in needs a second-step setup.
  - `@endora-commerce/contracts`: the validation message of the MFA disable request body.
  - `@endora-commerce/mod-admin-users`, `mod-admin-roles`, `mod-auth`, `mod-customer-accounts`: module documentation pages.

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
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [04fa275]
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
  - @endora-commerce/mod-organizations@0.109.0

## 0.108.0

### Minor Changes

- 14bcf1d: Feature 160 (D-287 P1) on the edges of pricing.

  - **customer_accounts** — demo data of its own: the _VIP_ customer group (code `demo-vip`) of the owner's E3 pricing scenario; `demo reset` withdraws it by its code.
  - **import_export** — the products import refuses a file carrying a `default_price`, `defaultPrice`, `price`, `price_override` or `priceOverride` column with `400 PRICE_SET_IN_PRICE_BOOKS` and imports nothing: a product has no price of its own, so the column would otherwise be dropped without a word. Adapters may declare such columns with the new `refusedHeader`.
  - **demo-composition** — the price-list backfill step (`DefaultPriceListMigrator` over each product's `defaultPrice`) is replaced by _base prices and price books over the demo catalogue_, which calls `price_lists`' `seedDemoPriceBooks` with the demo's ids, and _demo organisation joins the VIP customer group_; the `color` attribute is flagged as a price-rule attribute.

### Patch Changes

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
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
- Updated dependencies [8d62ff8]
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
  - @endora-commerce/mod-organizations@0.108.0

## 0.107.0

### Minor Changes

- bf9881f: `customerAccountAdminSearchPort.search` honours the two new optional criteria of
  `CustomerAccountAdminSearchCriteria`: `qFields` matches `q` only against the e-mail and/or the first
  and last name, literally, ordered by an exact e-mail, then one starting with `q`, then the most recent
  change; `excludeDeleted` leaves out deleted and anonymized accounts. Without either, the search — and
  the admin Customers list built on it — behaves exactly as before.
- ac24f80: Customer password sign-in follows the sales-channel assignment of the customer's Organization.
  After a correct password and a non-blocked account, a sign-in on a channel the Organization is not
  assigned to answers 403 `SALES_CHANNEL_NOT_PERMITTED` with `details.channelCode`, and sets no
  cookie, creates no session, starts no second factor and leaves `lastLoginAt` unchanged. A wrong
  password is still answered 401 first. This holds with the `mfa` module switched off.

  Individual self-registration assigns the new personal Organization the channel of the store the
  visitor registered on. An account created by a federated sign-in does the same:
  `customerSocialLoginPort.autoCreate(email, { salesChannelId })` takes the channel the sign-in was
  started on, which `mfa` carries in the OAuth transaction, and gives the new personal Organization
  exactly that channel, so the session issued next is accepted there. Without a channel the system
  default applies.

### Patch Changes

- 1525d86: Customer sign-in, the customer second factor and password-reset requests are now limited per
  account, the way administrator sign-in already was.

  - `@endora-commerce/platform/kernel` publishes `AuthenticationAttemptThrottle`, the attempt
    counter administrator sign-in used, with the profile types an owner of accounts builds one
    over (`AttemptThrottleProfile`, `AttemptPolicy`, `AttemptCounterStore`, `ThrottledAttempt`,
    `ThrottledCheckResult`, `ThrottledCredentialState`) and `ADDRESS_POLICY`, `ACCOUNT_POLICY`,
    `ABANDONED_AFTER_SECONDS`, `DEFAULT_STORE_DEADLINE_MS`, `addressOrigin`. `admin_users`' own
    throttle is now a profile over it; its keys, cookie values, codes and audit rows are unchanged.
  - `@endora-commerce/contracts` adds `CustomerAuthenticationThrottlePort` (container name
    `customerAuthenticationThrottlePort`, owner `customer_accounts`) with
    `CustomerAuthenticationAttempt`, `CustomerAuthenticationCheckResult`,
    `CustomerAuthenticationOrigin` and `CustomerAuthenticationFactor`; the error codes
    `CUSTOMER_AUTHENTICATION_THROTTLED` (429, with `Retry-After`) and
    `CUSTOMER_AUTHENTICATION_UNAVAILABLE` (503); the cookie name
    `CUSTOMER_KNOWN_DEVICE_COOKIE_NAME` (`b2b_customer_device`) and its lifetime. Optional
    additions: `CustomerLoginInput.knownDevice`, `CustomerLoginResult.knownDevice`, and a second
    `context` argument on `CustomerPasswordResetPort.requestReset`.
  - `customer_accounts` counts wrong passwords per folded e-mail address (50 in 30 minutes from a
    device the account has not signed in on, 10 from a known one), and password-reset requests per
    address (5 an hour). There is no per-address counter: the storefront signs shoppers in from its
    own server. A completed sign-in sets the signed `b2b_customer_device` cookie, and an attempt
    carrying it is held to that device's own budget. Asking for a new reset link retires the
    earlier unused ones.
  - `mfa` checks customer second-factor codes inside the customer throttle (20 in 30 minutes,
    10 from a known device) and sets the customer known-device cookie when a customer sign-in
    completes there.
  - `organizations` reads and sets the customer known-device cookie on
    `POST /api/v1/auth/customer/login` and reads it on `POST /api/v1/auth/password-reset/request`.

- 30c61d9: Two ports answer more about the account they read:

  - `customerSocialLoginPort.resolveByEmail` answers `{ id, organizationId, blocked }` (was `{ id }`), and `autoCreate` answers `{ id, organizationId }`. A blocked account is still returned — it is the account the address belongs to — so federated sign-in refuses it instead of creating a second one.
  - `customerOrgResolver` answers `{ organizationId, active }`, or `null` for an account that does not exist (was the organisation id, or `null`). `active` is `false` for a blocked or deleted account. Its one consumer is `@endora-commerce/mod-auth`'s request hook; upgrade the two packages together.

- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [ac24f80]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [649fe8d]
- Updated dependencies [248a9df]
- Updated dependencies [afaa86a]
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
  - @endora-commerce/mod-organizations@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/admin-kit@0.106.0
  - @endora-commerce/mod-organizations@0.106.0

## 0.105.0

### Minor Changes

- 560f2e3: More credential changes withdraw the sessions and pending sign-ins obtained before them.

  - **`admin_users create` run again for an existing account** replaces the password, so it now
    ends every session of that account and withdraws its pending second-factor challenges and
    setup tickets, through the same path as a peer reset. The write is audited as
    `admin_user.change_password` with `via: 'cli'` and no acting administrator. Creating a new
    account is unchanged.
  - **Removing a second factor.** Disabling your own two-factor authentication
    (`POST /api/v1/admin/account/mfa/disable`, `POST /api/v1/account/mfa/disable`) ends every other
    session of the account and keeps the one the request was made from. An administrator's reset of
    a customer's second factor (`POST /api/v1/admin/customers/:customerId/mfa/reset`, and the bulk
    route for each account it actually resets) ends every session of that customer. Both withdraw
    the account's pending challenges and setup tickets. Enrolling a factor ends no session, and a
    disable or reset that removes nothing ends none either.
  - **Customer password change** (`POST /api/v1/me/customer/change-password`,
    `POST /api/v1/me/password`) ends every other session of the account and keeps the calling one.
    **Redeeming a reset token** (`POST /api/v1/auth/password-reset/confirm`) ends all of them. Both
    mark every other outstanding reset token of the account as consumed and withdraw its pending
    second-factor challenges and setup tickets.

  In every case the new state is persisted first and the sessions are revoked after it.

  Port changes, all additive: `AuthSessionPort.destroyAllForCustomer` takes an optional
  `{ exceptSessionId }` (`AuthDestroyAllForCustomerOptions`), mirroring `destroyAllForAdmin`;
  `CustomerAuthPort.changePassword` takes an optional fourth argument
  `{ sessionCookieValue }` (`CustomerChangePasswordContext`) naming the session to keep — a caller
  that omits it keeps none. No port member was removed or changed incompatibly.

  Not ports, but changed for anyone constructing these classes directly: `PasswordResetService`'s
  constructor takes the session port as its second argument (the audit port moved to third), and
  `MfaEnrolmentService.disable` returns whether a factor was removed.

### Patch Changes

- 38e8818: Sign-in does the same password-hash work whether or not the address belongs to an account.

  Administrator and customer sign-in looked the account up first and verified the password only when
  there was one. An address nobody holds, a deleted customer and an inactive administrator were
  therefore refused tens of milliseconds sooner than a wrong password for a real account, and the
  difference told a caller which addresses have an account. Both now verify the submitted password
  once in every case — against a dummy hash made once per process with the parameters of a stored
  hash when there is no usable account — and answer exactly as for a wrong password.

  `@endora-commerce/platform/kernel` exports `verifyPasswordOrDummy(hash, password)` for this.

  **Behaviour change for customer sign-in.** `403 ACCOUNT_BLOCKED` used to be answered before the
  password was looked at, so it told anybody that the address has an account and that it is blocked.
  It is now answered only when the password is correct; a wrong password for a blocked account is
  `401 INVALID_CREDENTIALS` like any other.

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
  - @endora-commerce/mod-organizations@0.105.0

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
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/mod-organizations@0.104.0
  - @endora-commerce/platform@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/mod-organizations@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [f2a2dca]
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/mod-organizations@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [489a0b6]
- Updated dependencies [489a0b6]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/mod-organizations@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/mod-organizations@0.101.1
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/admin-kit@0.101.1
  - @endora-commerce/contracts@0.101.1

## 0.101.0

### Patch Changes

- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/mod-organizations@0.101.0
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- 54c7417: Documentation comments only: the demo-data notes in these modules now point at `@endora-commerce/demo-composition`, where the cross-module demo wiring they describe lives, instead of a file path in the platform repository's host. No behaviour or export changes.
- Updated dependencies [54c7417]
- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/mod-organizations@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/mod-organizations@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.10.8

### Patch Changes

- Updated dependencies [4b1844c]
- Updated dependencies [2ffcda5]
  - @endora-commerce/mod-organizations@0.11.4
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
  - @endora-commerce/mod-organizations@0.11.3
  - @endora-commerce/platform@0.13.3

## 0.10.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/mod-organizations@0.11.2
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
  - @endora-commerce/mod-organizations@0.11.1
  - @endora-commerce/platform@0.13.1

## 0.10.4

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [b8ad861]
- Updated dependencies [e67a074]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/mod-organizations@0.11.0
  - @endora-commerce/platform@0.13.0
  - @endora-commerce/admin-kit@0.9.4

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3
  - @endora-commerce/mod-organizations@0.10.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2
  - @endora-commerce/mod-organizations@0.10.2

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
  - @endora-commerce/mod-organizations@0.10.1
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
  - @endora-commerce/mod-organizations@0.10.0

## 0.9.1

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/mod-organizations@0.9.1
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

- 6c8d958: Two tables are created by the packages that own them: `api_keys` and `customer_groups`
  (`specs/120-migration-closure-bridge-ownership/` Phase 3, FR-014 and the owner's ruling of
  2026-09-12).

  Both were created by whichever module needed them first rather than by the one that owns them. That
  is normally harmless — 27 such creations stay where they are, because a consumer who omits the
  creating module gets an empty table and nothing worse — and these two were not, because each also
  produced a reference from outside the referencing module's dependency closure: a fresh database
  could not be migrated by a member set that omitted the creator.

  **They move between two already-applied migration bodies, and that is the whole design.** The
  ordinary repair — take the statement out and re-add it in a new migration — is right for a
  _reference_, which can only move later in the computed order. It is wrong for a _creation_: a new
  migration runs after the entire frozen historical prefix, and both tables are referenced by
  migrations inside it, so the creation would have landed after its own consumers and broken a fresh
  database. Each creation therefore moves into the frozen body that carries the **earliest** reference
  to it, so no position in between is affected.

  **No class is renamed.** `mikro_orm_migrations` persists the class name and holds no checksum
  (measured on `@mikro-orm/migrations@6.6.13`), so neither edited body is re-offered to a database
  that has applied it, and nothing is pending anywhere from this change.

  **`create table if not exists`, and it is load-bearing rather than defensive.** A database that
  applied the _donating_ migration and has not yet reached the _receiving_ one — anything a release or
  more behind — already has the table while the receiving migration is pending. A verbatim creation
  fails there; the guarded one is a no-op. Both spellings were measured against a fully migrated
  database: guarded skips, unguarded raises `relation already exists`.

  **`@endora-commerce/mod-api-keys`** — `Migration20260724T173916ApiKeysDistributorBinding` now creates
  `api_keys` and its `key_hash` index, above its own `alter table`, and drops the table in `down()`.
  Its position already preceded both frozen references — its own `alter`, and `orders`' foreign key.

  **`@endora-commerce/mod-webhooks`** — `Migration20260425T091359WebhooksUs7Init` no longer creates
  `api_keys`. The two modules were one surface until the US7 split and the creation stayed behind;
  this package names `api_keys` in no statement of its own. A consumer installing `mod-webhooks`
  without `mod-api-keys` no longer receives the table, which is the point: it is not this package's.

  **`@endora-commerce/mod-customer-accounts`** — `Migration20260611T140403CustomerAccountsLifecycle`
  now creates `customer_groups`, above the foreign key it already had to it, and drops the table in
  `down()`. This package's `CustomerGroup` entity has always owned the table.

  **`@endora-commerce/mod-price-lists`** — `Migration20260426T075235PriceListsPricingInit` no longer
  creates `customer_groups`. Tiered pricing needed customer groups first and created them where it
  needed them; nothing in this package references the table — `price_list_assignments.customer_group_id`
  is a nullable column with an index and no foreign key.

- bd596a9: The sales-channel bridge tables are declared by the modules that own them, not by the platform.

  **`@endora-commerce/platform`** — `SalesChannelMembershipService` no longer holds a map total over
  `ChannelMemberEntityTypeSchema`. It resolves `{ table, entityIdColumn }` through a new
  `ChannelBridgeRegistry`, which each owning module fills at compose time, and a composition root
  contributes as the container name `salesChannelBridgeRegistry`. `composeSalesChannelsKernel` takes
  an optional `bridgeRegistry` and returns the one it used on `SalesChannelsKernel.bridgeRegistry`.

  For a consumer the visible change is at the call site: a membership call for an entity type **no
  installed module registered** now refuses with `503 MODULE_DISABLED`, naming the entity type in
  `error.details`, **before** it reaches the database. It previously executed SQL against the table
  the map named, which on an instance that never installed the owning module is a relation that does
  not exist — inside whatever transaction the caller had already opened. `ChannelMemberEntityType`
  is unchanged and stays the published vocabulary; the registry decides which of its members are
  live.

  `SalesChannelMembershipService`'s constructor takes the registry as an optional fourth argument,
  defaulting to the process-level one, so an existing construction site compiles and runs unchanged.

  **The module packages** — each now exports `salesChannelBridges`, the bridge or bridges it owns,
  from its `./backend` subpath, and registers them from a boot hook. `catalog` owns two (`product`
  and `category`); the other seven own one each. The registration is a contribution and carries no
  presence probe: the rows outlive an operator switching the module off, so the bridge stays
  readable, exactly as the asset-reference and language-reference registries state for their own
  contributions.

  **`@endora-commerce/mod-sales-channels`** — `SalesChannelsService` held a second copy of the same
  nine triples, read by the channel-delete sweep, justified by a circular import that had not existed
  since the membership service moved into the kernel. It is gone; the service takes the registry as a
  new required constructor argument, in fifth position, and the delete sweep iterates the bridges
  that are actually registered — so a channel can be deleted on an instance that never installed
  `cms`.

- 2fe0b8d: Each sales-channel bridge table is now created by the module that owns its far side.

  Under D-226 a bridge between an always-present near side and a switchable far side belongs to the
  far side. All nine `sales_channel_*` tables move accordingly, so an instance that does not install
  `cms` no longer carries a migration corpus naming `cms_pages`.

  **Nothing is re-offered to a database you have already migrated, and no reset is required.**
  `mikro_orm_migrations` stores the migration class **name** and no checksum — measured on
  `@mikro-orm/migrations@6.6.13`: `MigrationStorage.ensureTable()` builds `id`, `name` and
  `executed_at`, `logMigration` inserts `{ name }`, and `getPendingMigrations()` is `umzug.pending()`
  over those names. No class is renamed and no stamp moves, so the two edited bodies are not pending
  anywhere.

  **`@endora-commerce/platform`** — two frozen migrations lose statements and keep their class names.
  `Migration20260430T170044CoreSalesChannelsPromote` loses eight `create table "sales_channel_*"`
  statements with their indexes from `up()` and the matching eight `drop table` from `down()`;
  `Migration20260424T165847CoreFoundationInit` loses `create table "sales_channel_products"`, its
  index and its `drop table`. Everything those migrations do to a kernel table is untouched — the
  channel identity columns, the backfills, the one-system-default partial unique index and the
  `quote_requests.sales_channel_id` column all stay exactly where they were. `BASELINE_MIGRATIONS` is
  byte-identical, so no position in the frozen prefix moves.

  **Each far-side module** gains one migration (`@endora-commerce/mod-catalog` gains two, for
  `sales_channel_products` and `sales_channel_categories`). Each is a `create table if not exists`
  carrying the frozen statement's own column list, primary key, both foreign keys and index, plus a
  `create index if not exists`, and each drops its own table in `down()`. On a database that has
  applied the frozen migrations every one of them is a no-op: measured on a throwaway database
  migrated at the previous release and then upgraded, all nine relations keep their `pg_class` OID,
  so no table is recreated and no row is touched. On a fresh database they are the creation, later in
  the computed order than before — which is where they have to be for an instance that omits one of
  these modules to migrate at all.

  **One behaviour changes on purpose.** A hard uninstall reverts by registry `moduleId`, so
  `module:uninstall --hard cms` now drops `sales_channel_cms_pages` along with the rest of that
  module's schema. That is the ownership rule doing what it says, and it is what an operator would
  expect of a table whose far side has just been removed.

  The published `ChannelMemberEntityTypeSchema` vocabulary is unchanged, and no wire shape moves.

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
  - @endora-commerce/mod-organizations@0.9.0
  - @endora-commerce/admin-kit@0.8.1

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

- 6e037cd: The module declares `demo: false` — a decision recorded rather than a field filled in.

  The demo shop does have a buyer and it is not this module's demo data:
  `customer_accounts.organization_id` is `NOT NULL` (Principle XI), so there is no account to
  create before an `organizations` row exists to hold it and "create the account, then join it"
  cannot be written at all. The account and its organisation are created in one statement, which
  makes them two modules' rows and the instance composition's.

  Absent and `false` are different states, so this changes no behaviour: it says the module owes
  nothing rather than leaving it undecided.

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
- Updated dependencies [6e037cd]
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
  - @endora-commerce/mod-organizations@0.8.0

## 0.7.0

### Minor Changes

- 73d0887: Publish `MfaEnrolmentStatePort`, and make `twoFactorEnabled` the live enrolment.

  `activeSubjectIds(subjectType: MfaSubjectType, subjectIds: readonly string[]):
Promise<string[]>` answers which of the given subjects hold an active second
  factor, on the `mfaEnrolmentStatePort` container. Batched rather than per row,
  because every caller is a list surface; the answer is plain ids, because
  `MfaEnrolment` carries the encrypted TOTP secret and no consumer has business
  holding it.

  New surface on `mfa` — nothing is removed there. A consumer resolves it with
  `lazyPort<MfaEnrolmentStatePort>(ctx, 'mfaEnrolmentStatePort')` and declares the
  edge; both consumers in this repository declare it `degrades-without`, because
  `mfa` is deactivatable and a locked consumer binding it would make the operator's
  MFA switch a dead one.

  **Two mappers gained a required parameter, and that is a breaking change to a
  call, not to a wire shape.** `toAdminUserRecord(admin, twoFactorEnabled)` and
  `toCustomerAccountRecord(account, twoFactorEnabled)` no longer derive the field
  themselves; each package also exports a batching helper
  (`toAdminUserRecords` / `toCustomerAccountRecords`, plus
  `toOneCustomerAccountRecord`) that takes the reader and does one `mfa` read per
  response. The parameter has no default deliberately: it replaces a derivation
  that was silently wrong, and a default would let the next call site reintroduce
  it. Two service constructors take the reader as a new argument —
  `CustomerAccountReadService(emFactory, twoFactorEnrolments)` and
  `AdminUserReadService(emFactory, twoFactorEnrolments)`, with the same addition on
  `CustomerAccountMemberWriteService`, `CustomerAccountLifecycleWriteService` and
  `CustomerAccountAdminSearchService`.

  `twoFactorEnabled: boolean` is unchanged on every response and on both published
  records; what changed is where the value comes from. It was
  `Boolean(x.twoFactorConfirmedAt)` — a column with no writer on either identity
  table, whose last non-null writer was the superseded customer TOTP path deleted
  on 2026-08-25 — so the field was a provably constant `false`. `/admin-users`
  reported no second factor for an administrator who had enrolled an hour earlier,
  and `GET /api/v1/me/customer` told a buyer their own account was unprotected
  while it was not.

  `two_factor_confirmed_at` is now read by nothing on either table. Dropping the
  two columns is a separate migration and is not in this change.

- 4013a8b: `promotions`, `payment_methods`, `customer_accounts` and `product_feeds` ship their admin
  surfaces, on a new `./admin` subpath each; `KnownIconNameSchema` gains one member and the kit's
  icon map the glyph behind it.

  Each of the four module packages now exports `contributions` from
  `@endora-commerce/mod-<id>/admin` as an `AdminContributions` object whose every component is a
  dynamic-import factory, so a consumer's bundler emits one chunk per screen and none of it is
  downloaded by an operator who cannot reach it. Seventeen routes and eight sidebar entries move,
  and not one of the routes changes its path: `/promotions`, `/promotions/new`, `/promotions/:id`,
  `/promotions/:id/stats` and `/promotion-rules`; `/payment-methods`; `/customer-groups`; and the
  ten `/product-feeds*` paths.

  Six things a consumer has to know:
  - **The subpath is a new `exports` entry, so it needs a build.** `./admin` resolves at
    `dist/admin/index.js`, emitted by each package's new `tsconfig.ui.json`. A checkout that has
    not run `pnpm run build:packages` cannot resolve it.
  - **`@endora-commerce/admin-kit`, `react`, `lucide-react` and `react-router-dom` become peer
    dependencies of all four.** They were backend-only packages before this. The kit is where
    every screen's design-system import now resolves, and React is peered rather than depended on
    so the application resolves one copy.
  - **Every route carries a `requiredPermission`, and the admin enforces it.** `promotions:read`
    for all five promotion routes, `payment_methods:read`, `customer_groups:read` and
    `product_feeds:read` — in each case the code the screen's own API enforces on its entry
    handler. A host `<Route>` was ungated, so a consumer who deep-links one of these paths for an
    operator without the code now gets the admin's not-found treatment where the screen used to
    render and its API answered 403. The write codes each of these modules also owns
    (`promotions:write`, `promotions:delete`, `payment_methods:write`, `customer_groups:write`,
    `product_feeds:write`) gate controls **inside** a screen and are unchanged.
  - **`KnownIconNameSchema` gains `PercentDiamond`.** A nav entry names its icon, and both of
    `promotions`' sidebar rows drew that glyph as a `lucide-react` import inside the admin's own
    `AppShell.tsx` until this change — so keeping the sidebar looking the same meant adding the
    name rather than substituting one already on the allowlist.
    `@endora-commerce/admin-kit`'s `resolveIcon` maps it. Widening a `z.enum` is additive for a
    producer and narrowing for a consumer that exhaustively switches on `KnownIconName`; nothing
    in this repository does. The other three modules needed nothing — `CreditCard`, `Users` and
    `Rss` are already on the list, each added by an earlier palette action of that same module.
  - **`@endora-commerce/mod-product-feeds` gains two sales-channel reads of its own.**
    `feedSalesChannelReads.list()` and `.getByCode()` on the module's admin client build
    `GET /api/v1/admin/sales-channels` requests from the published `apiClient` and the contract's
    own `SalesChannelListResponse` / `SalesChannelDetail`. The create form used to import
    `sales_channels`' admin client for the same two calls; duplicating one HTTP call is
    deliberate, because the only place two modules could share it is the admin kit and the kit
    holds no module knowledge.
  - **`product_feeds`' download anchors now read the API origin from
    `@endora-commerce/admin-kit`'s `apiBaseUrl`.** They read `import.meta.env.VITE_API_BASE_URL`
    directly before, with a `''` fallback — same-origin, which in a dev tree is the Vite server
    and has no API behind it. The kit's fallback is `http://localhost:3001`. Whenever the
    variable is set the two are identical, so this is a repair to the unset case and not a change
    to any configured one.

  Each of the four modules' nav labels move out of the shared `_i18n` bundle into the package's
  own `i18n/`, under module-relative keys (`nav.promotions.label`, `nav.promotionRules.label`,
  `nav.paymentMethods.label`, `nav.customerGroups.label`, `nav.productFeeds.label`). One shared
  key is deliberately kept: `appShell.nav.paymentMethods` is still the parent crumb of five
  breadcrumb trails the admin holds for the payment-gateway settings screens.

  Nothing is removed and no existing export changes shape, so a consumer of any of the four
  `./backend`, `./migrations`, `./ports` or root subpaths is unaffected.

- 7af67c0: Declared as `peerDependencies` the packages these seven already publish types from (D-181).

  Each of them emits a `.d.ts` that imports a specifier its manifest declared only as a
  `devDependency`, which a consumer's install does not resolve. The consequence is silent:
  the type becomes `any`, and under `skipLibCheck: true` — what `tsc --init` writes — there
  is **no diagnostic at all**. Measured on `@endora-commerce/mod-catalog` with
  `@endora-commerce/mod-custom-fields` not installed: the exported
  `CatalogCradle.customFieldDefinitionService` typed as `any`, clean compile; with it
  installed, the correct `CustomFieldDefinitionApplyApi` and a refused assignment.

  Eleven peers, in two shapes:
  - **A published port interface of another module package** — `mod-catalog` →
    `mod-custom-fields`, `mod-customer-accounts` → `mod-organizations`, `mod-orders` →
    `mod-carts` / `mod-credit-limits` / `mod-inventory` / `mod-invoices` / `mod-promotions`,
    `mod-payments` → `mod-orders`. All are `import type … from '<pkg>/ports'` and all appear
    in the emitted declarations, so a consumer type-checking the package resolves them.
  - **A `@types/*` companion whose library reaches the declarations** — `@types/pdfmake`
    for `mod-invoices` and `mod-comparisons` (`pdfmake/interfaces.js` has no types without
    it), `@types/ssh2-sftp-client` for `mod-product-feeds`.

  **If you install one of these packages**, its peers are now install-time requirements
  rather than something your own tree happened to provide. `@types/nodemailer` and
  `@types/web-push` are deliberately _not_ among them: their libraries are imported inside
  function bodies and reach no published signature. Neither is `@types/react` or any other
  types package that contributes global declarations — those exist once in a program by
  construction, and forcing our copy is a conflict you could not fix.

  `minor` rather than `major`: nothing here changes an exported symbol or a call, and the
  requirement is one a consumer that type-checks these packages already had to satisfy for
  the types to mean anything. It is more than a patch because a resolver that was silently
  succeeding will now report an unmet peer.

- 44d0ec3: `customer_accounts` and `inventory` become workspace packages (feature 080,
  T040b, batch six). Each ships `dist` and resolves through its own `exports`
  map — the root for its manifest, `./backend` for `registerModule` plus the
  `entities` array, `./migrations` for its migration classes, and, for
  `inventory`, a type-only `./ports` — exactly as the fifty-nine packages before
  them.

  **`./backend` publishes the `entities` array and no entity class by name**
  (D-168). A consumer that needs `CustomerAccount`, `CustomerGroup` or
  `PasswordResetToken` as a runtime class takes it off that array by name:

  ```ts
  import { entities } from '@endora-commerce/mod-customer-accounts/backend';
  import { entityNamed } from '<host>/packages/package-entity-lookup.js';

  const CustomerAccount = entityNamed<CustomerAccountRow>(
    entities,
    'CustomerAccount',
    '@endora-commerce/mod-customer-accounts/backend',
  );
  ```

  The `CustomerAccountsCradle` type moves with it and is named at
  `@endora-commerce/mod-customer-accounts/backend`.

  **This is the first package to declare another module package as a
  devDependency.** `@endora-commerce/mod-organizations` is reached only by
  `import type` at `@endora-commerce/mod-organizations/ports`, whose emitted
  module exports no runtime binding, so the manifest generator renders it into
  `devDependencies` at `workspace:*` and leaves `peerDependencies` alone (R4 as
  narrowed for contract surface). Nothing of `organizations` appears in this
  package's emitted `.js`; the implementation is still resolved at runtime through
  the container name `personalOrganizationProvisionPort`, so the gate that answers
  503 `MODULE_DISABLED` when `organizations` is switched off is the registration
  and not a call anybody has to remember to write.

  No exported symbol changed shape. What changed is where a consumer names it.

  **`@endora-commerce/mod-inventory` publishes a `./ports` subpath.** It is
  type-only: `tsc` emits `export {};`, and it is where a consumer names
  `InventoryReservationApplyPort` instead of reaching into the owner's directory.

  ```ts
  import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
  ```

  **It also publishes two runtime bindings by name on `./backend`**, beside the
  `entities` array: `WarehouseChannelReconciler` and `DEFAULT_WAREHOUSE_ID`. D-168
  keeps entity classes off that door; a service and a constant are not entities,
  and the development catalog seed must hold the _same_ reconciler the platform
  composed rather than a second copy evaluated from source (D-160.6.1) — the shape
  `price_lists` already ships as `DefaultPriceListMigrator` / `DEFAULT_PRICE_LIST_ID`.

  No exported symbol changed shape. What changed is where a consumer names it.

### Patch Changes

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
- Updated dependencies [f66359f]
- Updated dependencies [81726cf]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [94e8f3f]
- Updated dependencies [4db867c]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [d7dca40]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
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
- Updated dependencies [73da94f]
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
- Updated dependencies [9b2a43e]
- Updated dependencies [c4703f9]
- Updated dependencies [49164fb]
- Updated dependencies [cf97e05]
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
- Updated dependencies [e7bbadc]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [efa4111]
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
  - @endora-commerce/mod-organizations@0.7.0
  - @endora-commerce/platform@0.7.0

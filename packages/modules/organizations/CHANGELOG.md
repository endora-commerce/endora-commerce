# @endora-commerce/mod-organizations

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- a7a9bd6: An organization's page has a **History** tab: what was changed, by whom and when, with the values before and after for the name, the tax ID, the VAT status, the fulfilment strategy and the custom fields (#1031). The values are in the module's own table `organization_value_changes`, written in the transaction of the change, and never in the platform audit log, its export or the webhooks. New `GET /api/v1/admin/organizations/:id/history`, under the page's own permission; custom fields need `custom_fields:read`. The legal name, the registered address, the customer group and the order-confirmation recipients are named without values, and so is every change recorded before this release. Anonymising a private customer's organization, and converting it to a company, delete its rows. A migration creates the table.
- 64e5241: An administrator with `customers:manage` can add, edit and remove an organization's delivery and billing addresses and choose the default ones, in the **Addresses** section of the organization's **Overview** tab or through `POST`, `PATCH` and `DELETE /api/v1/admin/organizations/:id/addresses`. Personal organizations are included. Buyers can remove a phone number with `phone: null` (#1294).
- 144eadd: A tax-ID lookup the registry did not answer (`deferred`) is repeated automatically: after 5 minutes, 30 minutes, 2 hours and 12 hours, then it gives up and leaves it to the operator (#1878). "Not registered" is an answer and is never repeated, a registry that says it is unavailable or busy uses up no attempt, and a Polish number is not asked about again while the setting for Polish sources is `gus`. The VAT validation panel says when the next attempt is, or that the attempts have ended. An operator who approves, rejects, blocks or edits the organization, or corrects its tax ID, ends the attempts, and an answer that arrives afterwards is not stored.

  A migration adds `tax_id_retry_at`, `tax_id_retry_attempts` and `tax_id_retry_since` to `organizations`. It schedules only organizations pending verification whose unanswered lookup is at most 30 days old and had a registry to ask.

  `organizationsTaxIdClients.vies` may have `unavailableCountries()`, which a composition that contributes its own client can add; without it every country is asked.

- c7fbaf3: The module no longer announces `customer_account.created.v1` itself: `customer_accounts` does, for every account. Registrations, invitations and members an operator creates are announced once, as before.
- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- e30029c: Organization role names are compared in one canonical form (issue #2733). A new custom role, or a rename, is refused with `409 ORGANIZATION_ROLE_NAME_TAKEN` when its name matches another custom role of the organization, or a predefined role's name in an enabled language, once full-width letters, ligatures and other compatibility characters are read as their plain letters, invisible formatting characters are dropped, runs of whitespace count as one space and case is ignored. Letters of different scripts stay different, and so do `ß` and `ss`. A name made only of invisible characters is refused with `400 VALIDATION_FAILED`, as an empty name is. The stored name is unchanged: as typed, trimmed.

  - **Existing roles are kept, and none is renamed.** The upgrade rewrites `organization_roles.name_normalized` to the new form, in batches, and marks with the new column `name_collision_kept` every role whose form an older role of the same organization already has. Both roles go on working; saving one with its name unchanged keeps it, and renaming it clears the mark. A role whose name now matches a predefined role's is kept the same way. `name_normalized` becomes `text`.
  - **An organization merge matches roles as before**, by the name with case and surrounding spaces ignored, so two roles that only look alike stay two roles with their own permissions. A copied role whose form the surviving organization already has is marked `name_collision_kept`.

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 73880cd: A person removed from a company is told so by the new `organization_member_removed` e-mail (#3115), whether the company's administrator or an operator removed them. It says that their access to the company has ended, that the account was closed where it was, and, when the account owns a running newsletter subscription, that it goes on, with a link that ends it. An operator edits it or switches it on and off under **Transactional emails**. It is on in a new installation and off after an upgrade. The dialog that removes a member on the organization's page now also asks what should end with the account.
- ca6dc79: A private customer is asked to verify their e-mail address (issue #3174).

  - The new e-mail `customer_email_verification`, a template in English and Polish, goes out after a private registration and after an administrator changed the address, on the sales channel and in the language of the request or of the account.
  - `POST /api/v1/me/email-verification/resend` sends it again: at most 5 e-mails an hour for one account and for one address, and 10 a day for one address, with the same 202 in every case.
  - A verification link proves the one address it was sent to, and a new link replaces the earlier ones. Links sent before the upgrade are refused.
  - The delivery log no longer keeps the link of a verification e-mail or of a request to join a company.
  - An unverified customer can do everything as before, and existing accounts get no e-mail on their own.

- 9559883: A completed password reset verifies the account's e-mail address, because its link was opened in that mailbox. A request to join a company that waits for the address is submitted with it. An account is recorded as verified once, with one `organization.verified.v1` event, whichever links are opened later.
- 262ffe8: An invitation sent from the admin panel is for the invited company's own sales channel: its shop's address, language and template. It used the channel of the operator's request, which is the default one. An invitation a company administrator sends on the storefront now uses the template and the language of the channel it is sent on too; only its link did.
- 40c6236: An invitation to a company opens the shop of the sales channel it was sent on (its _Storefront URL_, else `STOREFRONT_BASE_URL`). It opened `STOREFRONT_BASE_URL` whatever the channel. The module serves the new `organizationMailChannelPort`.

  An e-mail to a company that has left the channel it registered on, or whose channel is switched off, uses the only active channel it is connected to. It used the default channel. This is also true of the approval and rejection e-mails.

- f8c2122: **Breaking.** The warehouses assigned to an organization bind its orders (issue #3840). Before, they changed only the stock shown on the product page, and an order took its stock from any warehouse of the sales channel.

  - An order takes stock from the channel's warehouses that are assigned to the organization, whoever places it: checkout, one-click buy, an accepted quote, an administrator, the external API. No warehouse assigned: as before.
  - A list with none of the channel's warehouses leaves nothing that tracks stock to order there. The organization's page warns about it, and an administrator who places such an order reads the reason (`details.code`: `no_warehouse_for_organization`).
  - `InventoryStockReadPort` gains `listOrderWarehouses(salesChannelId, organizationId)`. A deployment that replaces this port answers the new method.
  - Orders already placed, and their reservations, are not changed.

- 9031b0e: The strategy `defined_order` is not saved without a warehouse in its list (`422 FULFILMENT_WAREHOUSE_ORDER_REQUIRED`), in the settings, on an organization and on a product (issue #3920). One that is stored so already takes stock as `default_first` does instead of refusing every order.
- 3728817: The consumer's withdrawal, from the shop's side (issue #905).

  - The admin warns when private customers can order and no product is marked as returnable, because then nobody can withdraw from a contract in the shop: on the empty list of returns and on _Statuses_. New: `GET /api/v1/admin/returns/withdrawal-readiness`.
  - The e-mail about an authorised return no longer asks for a parcel when the customer withdrew before the order was completed. New variables of that e-mail: `goodsExpected` and `goodsNotExpected`. A template you saved yourself keeps its text.
  - After a customer's data was erased, an account number for the refund is recorded only while money is still owed to them.
  - The storefront's footer keeps the link to withdraw from a contract while a private customer has an account, also when private registration is off. `GET /api/v1/storefront/settings/customer-registration` answers `personalAccountExists`.
  - New ports: `catalogReturnableReadPort` and `personalOrganizationReadPort`.

- 760094a: _New organization_ in the admin has a _Fetch company data_ button beside the tax ID. It asks the public company registries (GUS REGON and the VAT White List for a Polish NIP, VIES for another EU VAT number) and fills the name and registered address fields that are still empty or still hold what an earlier fetch filled; a value typed by hand is kept and named in the message under the field, a field a form override hides or locks is never filled, and a fetch for another tax ID that finds nothing empties what the previous fetch filled. It never saves the form. Behind it is `POST /api/v1/admin/organizations/registry-lookup`, gated by `customers:manage`, limited to 30 lookups per administrator per 10 minutes and to a third of each registry's platform-wide budget, and independent of the storefront's `organizations.registration.registry_lookup_enabled` switch; it shares the registration lookup's cache.
- 70590d2: **Breaking.** A sales representative gets an organization above the one they look at by its name alone when they do not reach it. Answers to a platform administrator, and to a representative who reaches the whole tree, do not change.

  - `GET /api/v1/admin/organizations/:id/ancestors`: such an organization is `{ name, outOfReach: true }`, in its place in the chain. It has no `id`, `parentId`, `depth` or `status`.
  - `GET /api/v1/admin/organizations/:id/subtree` and `/ancestors`: an organization whose parent is out of reach has `parentId: null` and `parentOutOfReach: true`. A root has `parentId: null` alone.
  - `GET /api/v1/admin/quote-requests/branch-search`: the `root` of a branch is `{ name, outOfReach: true }` in place of `{ organizationId, name, taxId }`. A search that matches an organization out of reach lists only the branches in reach below it.

  A client that reads these answers checks for `outOfReach` before it uses an id. In `@endora-commerce/contracts` the items of `OrganizationAncestorsResponse` and the `root` of `AdminQuoteRequestBranchSearchResponse` are unions of the two shapes, so code that reads an id from them compiles only with that check.

  The hierarchy on the organization page shows such an organization as plain text.

- fbe8f7e: Issue #3411: `POST /api/v1/organizations/invitations/inspect` says whether an invitation link can still be redeemed, so the invitation page can say on first opening that a link is no longer valid.

  - The body is `{ token }`, as on `accept`; the answer is `{ data: { usable } }` and nothing else.
  - `usable` is `false` alike for a used, expired, revoked or unknown token, so the answer tells nothing that submitting the form would not.
  - The route is open whatever the sales-channel access rule, and limited to 60 requests per 10 minutes per visitor address (the one the storefront forwards when trusted as a proxy) (`429 RATE_LIMITED`).
  - It only reads, and answers `Cache-Control: no-store`; an inspected invitation stays redeemable.
  - `inspectInvitationRequestSchema` and `inspectInvitationResponseSchema` are new in `@endora-commerce/contracts`.

  The storefront's invitation page asks this before it shows its form: a link that can no longer be redeemed shows the "no longer valid" view at once, and any other outcome (a refusal, no answer within 3 seconds, an error) shows the form as before, so accept decides.

- 1ac6ec7: Organization detail: the Commerce tab's sections fold, the panels other modules add included. A folded section keeps its draft, says it holds unsaved changes, and opens on a refused field; the Save summary's link opens it before focusing the field.
- b6755ca: Organization detail: an active organization's Overview tab opens on the panels other modules add and closes with the moderation section; one awaiting verification, blocked or rejected still opens on it, so the decision or the reason comes first. The page header shows the status read-only. An Approve leaves the section in place.
- 8e6737d: **Breaking.** `parentId` and `path` of an organization name only the organizations the sales representative reaches, in the answers of the list, of `GET /api/v1/admin/organizations/:id` and of every write on an organization. Answers to a platform administrator, and to a representative who reaches the whole tree, do not change.

  - An organization whose parent is out of reach has `parentId: null` and `parentOutOfReach: true`. A root has `parentId: null` alone.
  - `path` leaves out the organizations out of reach, so it starts at the topmost organization the representative reaches and always ends with the organization itself.

  A client that tells a root by `parentId: null`, or reads the depth or the root of the tree off `path`, checks `parentOutOfReach` first. `GET /api/v1/admin/organizations/:id/ancestors` names the organizations above that are out of reach.

- 1eebf22: Requests that were accepted until now are refused with 422 when they carry a new Polish tax ID whose last digit does not match the other nine, through the HTTP routes and through the ports and Commands alike. The refusal says "Check the tax ID: the last digit does not match." at the field: at registration, in New organization (also a connector's `create`), Convert to company, Change tax ID and a new payer organization (`422 ORGANIZATION_TAX_ID_INVALID`); as the billing tax ID typed at checkout (`422 ORDER_BILLING_TAX_ID_INVALID`); and in a buyer's payer request or a payer's invitation (`422 RELATED_PAYER_TAX_ID_INVALID`). At registration and in a payer request the digit is checked from what was sent alone, before the tax ID is looked up, so the reply is the same whether a company holds that number or not. A tax ID that is already stored is never checked, nor is another country's, nor a branch's tax ID that is its parent's stored one.

### Patch Changes

- bf8f9f4: When a merge cannot start because a table is not declared, the notice names each table and gives a text to pass on to whoever maintains the shop, and the API answer says what to declare (#1984).
- c2dba55: An Organization merge no longer defaults a custom field to the merged-away value when that value would be refused (`specs/223-project-value-and-parties/`): an empty survivor field marked as a web address keeps its own value by default when the merged-away record holds a value that is not an address, so the merge is not refused with `422` unless the operator chooses that value. The difference is still listed in the preview. The preview, the start and the finalize hold the same defaults, through the new `refusedCustomFieldFills`. The Organization editor hands the custom-field panel its stored values, so a web-address link follows the saved address, not the text being typed.

  An operator who does choose such a value is refused as an edit would be: starting the merge answers `422 CUSTOM_FIELD_VALUE_INVALID` with one `{ path, issue }` per field instead of `500`, and no merge is recorded. A chosen value that the definitions refuse only after the start (a field marked, or the stored value changed, in between) stops the finalize with the same code as the merge's `lastErrorCode`, instead of the error's class name. The admin merge flow returns to the review step and marks each refused custom-field row with the refusal, which names the field. Every custom-field write of the module now maps the refusal through one function, `mergeOrganizationCustomFields`.

  A merge stopped at the finalize with `CUSTOM_FIELD_VALUE_INVALID` is said in words on the merge's page and in the attention list (`merge.error.CUSTOM_FIELD_VALUE_INVALID`, English and Polish: change the field's settings, then resume, as the merged-away organization is frozen by then and the merge can no longer be cancelled), instead of the bare code. Reviewing another duplicate after a refused start no longer carries the refused start's marks onto its rows.

- 4263807: An `afterCommit` handler is no longer told about a write that did not happen (issue #2252). When a Command changes nothing, for example an edit that sets the values already stored, the Command Bus writes no outbox row for it. Until now it wrote one with an empty `changedFields`. The `beforeCommit` hooks still run, and when one of them notes a write of its own (`noteAuditChanges`), the handlers are told as before.

  **If a deployment has its own `afterCommit` handlers:** one that relied on being called for an edit without changes is not called any more. This includes `product.update`, whose documentation promised such a call. A `beforeCommit` hook on the same action still sees every such edit. No handler that ships with the platform relied on it, and rows already waiting are delivered.

- afb6d87: **Breaking.** `@endora-commerce/mod-returns` no longer exports `RETURNS_DEFAULT_TIME_ZONE`. The default
  zone is the sales channel's: read it with `salesChannelTimeZoneFor`, or take
  `DEFAULT_SALES_CHANNEL_TIME_ZONE`, both from `@endora-commerce/contracts`.

  Customers see dates in the time zone of the sales channel, set on the channel's page: in the store, in
  e-mails, and in quote and comparison PDFs (issue #2991). `returns.time_zone` is empty by default and only
  overrides the channel's zone. The quote PDF prints the day of the current revision, not of the download
  (issue #3423).

- b2e0ea8: A failed job of the verification e-mail keeps the error's code and SMTP status only, and is not tried again when the mail server refused the e-mail for good (#3115).
- 8de0da1: The e-mails about a join request, the verification of an address and the approval or rejection of a company use a language the sales channel offers: the recipient's own, else the channel's default one.
- d1d97bb: The e-mail about a new organization has a button to the organization in the admin panel, with its full address (template variable `adminUrl`). It gave only the path, `/organizations/<id>`. While `ADMIN_BASE_URL` is not set, the e-mail has no link. The variable `linkPath` stays for texts you saved yourself.
- 22b0faa: Issue #3375: the cart in use belongs to the buyer's current organization. After a join request, an assignment or a detachment, the next cart read closes the cart of the organization the buyer left (`abandoned`, no notification) and opens one for the current organization with the same products, checked and priced again. A cart made from a quote is not carried over. A cart that is already in the wrong organization corrects itself on the next read.

  - `GET /api/v1/cart` answers `previousOrganization`, `null` in every other case.
  - An order placed from the old cart is refused with `409 VERSION_CONFLICT`, `details.code` `cart_organization_changed`.
  - The cart history has two new actions, `closed_organization_changed` and `lines_carried_over`.

  Issue #3378: the cart opened after a rejection and the restored lines are written together, so no read answers it empty first. The audit log has one `cart.lines_restored_from_rejection` entry for them instead of one more per line; the cart's own history still lists every line.

- 20afdcc: Registering a company, verifying an e-mail address, setting a new password from a reset link, accepting an invitation and signing in work when the request carries the session of another customer (#3397).
- 69ae9c6: `POST /api/v1/organizations/invitations/inspect` answers about the invitation whoever is signed in, as accepting it does (#3411). A person signed in as another company's customer now gets the form for an invitation that can still be redeemed.
- 8440cff: The API description publishes what the routes of this module accept where they parse the request themselves, among them every route of the partner API (`/api/v1/external/*`) (#3432). What they accept and answer has not changed.
- b8d8df5: The command palette actions _Organizations_ (`open-organizations`) and _Moderation queue_ (`open-moderation-queue`) now name both codes that open the Organizations list, `customers:read` and `customers:manage`, either of which offers them (#3603). A role holding only `customers:manage` finds both entries in the palette, as it finds the list in the sidebar.
- dee4662: The history of an organization names a change of its cart approval limit (#3611).
- f9916d1: The organization history uses the shared history helpers of the platform and the admin kit; what it shows is unchanged (#3627).
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- 4986978: Links and tokens are not kept in the delivery log: the invitation e-mail no longer passes its link as metadata, and the password-reset and newsletter confirmation e-mails are named by a digest.
- aaabbde: Organization ids in requests are compared in one spelling.
- 37669bb: The organization tree (`GET /api/v1/admin/organizations/:id/subtree`) and the organization pickers of the promotion and push-message rule builders hold the organizations the administrator reaches, as the documentation says. In the tree, a branch in reach below one that is not is listed under its nearest listed ancestor: its `parentId` names that ancestor and its `depth` is one more.
- 7b2cbb3: The allowed payment methods, delivery methods and warehouses on an organization's page load separately. When one of the modules that own them was switched off, or one list could not be read, the whole section showed an error. Now the part of a module that is off is left out and its stored list is kept on Save, and a list that cannot be read says so in its own place.
- 850f583: The organization's Commerce tab no longer shows two "no permission" errors to a role without `customers:manage`: the allowed methods and the applicable price lists, which that role may not read, are not offered.
- 577a43f: The registration of a business checks every value of the request before the e-mail address of the first user. A valid request is answered as before.
- 04c3b75: On the storefront's registration form, the company data fetched from the registry no longer overwrites what the buyer typed while the answer was on its way. An answer about a tax ID or a country the buyer has changed since is dropped. Changing the tax ID or the country afterwards clears the name and address that only the registry filled in, and keeps what the buyer typed.
- b29438e: A folded `EditorSection` also opens on content carrying `data-section-attention` (exported as `SECTION_ATTENTION_ATTRIBUTE`), for a state to see on arrival that should not interrupt a screen reader the way `role="alert"` would. It opens when attention begins, not on every later change, so an operator who folds it again while the warning is still there keeps it folded. The README's _Folding sections_ states the contract.

  The credit-limit summary marks its overdrawn line that way, so a folded Commerce section opens on a customer over its limit. The organization page opens the restrictions section when their write is refused without a field error.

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
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [cc92d64]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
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
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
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
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f430163]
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
  - @endora-commerce/email-components@0.118.0

## 0.117.0

### Minor Changes

- c50ef90: A completed customer sign-in runs the steps modules registered in the new `customerSignInStepRegistry` port, so a generated instance does what this repository's own composition did. A failing step is logged as `customer_sign_in_step_failed` (before: `cart_merge_on_login_failed`) and stops neither the sign-in nor the other steps. The sign-in answers `basketMerge` instead of `cartMerge`. `organizationsLoginHook` is deprecated; a composition that contributes it keeps working, and its basket merge is not repeated (#3096).
- 240920c: `OrganizationDetailsPort.searchByName` accepts `liveOnly` in its options: deleted and merged Organizations are left out before `limit` counts. Without it the method answers what it did before (#3112).
- f86a738: The approval and rejection e-mails of a company are written in the language recorded on the buyer's
  account, with the template of the sales channel the company registered on. They used the default language
  and the template of the system-default channel. When the company is no longer connected to that channel,
  or the channel is not active or was deleted, the default channel's template is used (issue #3107).

  The registration records the channel in the new column `organizations.registered_sales_channel_id`. A
  company registered before the upgrade has no such record: its only channel is used, and with several the
  default one.

- a1f84dc: **Breaking.** A private person is charged VAT like any other buyer, also on saved baskets, open quotes and quotes accepted but not ordered yet. A personal organization is created with
  `vatStatus: 'vat_payer'`; it was `vat_exempt`, so a customer who registered privately, or signed in
  with Google or Microsoft, was shown the net price as gross and placed the order with no VAT.

  A migration makes the existing personal organizations `vat_payer` too. One whose VAT status an operator
  or an integration set, by the audit log, keeps it. The migration logs how many it changed and how many
  it left. Saved baskets, open quotes and quotes accepted but not ordered yet show VAT from then on: the
  agreed net price stays, and the amount to pay grows by the VAT. Placed orders, their invoices and
  returns are not changed.

  The admin panel labels the status of a private person _VAT charged_ instead of _VAT payer_.

### Patch Changes

- 2602687: _New organization_ says what is missing or malformed in the operator's language instead of in the
  browser's bubble: under the field for its own fields, and above the form, naming the field, for a
  custom field. A tax ID is measured without spaces, dots and dashes, as the server reads it. A tax
  ID that is already in use is answered in the operator's words, with a link to the organizations
  list searched for that number; a refusal takes focus, so it is never off screen.
  `/organizations?q=…` opens the organizations list already searched. The form keeps a form's width
  on a wide screen, and its address fields stay in line when one of them shows a message. On the
  organization's page the parent, order-confirmation e-mail and fulfilment-strategy fields and the
  allowed payment, delivery and warehouse checklists no longer stretch over the whole card, and the
  e-mails placeholder reads as an example.
- 1b2239d: The migration that makes existing private persons `vat_payer` also runs where the module is installed
  from its package. It was missing from the package's `migrations` array, so such an instance would have
  skipped it.
- 6c40cb0: The e-mails a company registration sends — verify your address, confirm your request to join, this
  tax ID already has an account — go out on the sales channel and in the language the visitor
  registered in, and their links open that channel's own shop. They were written in the default
  language of the system-default channel and linked to the shop the backend is configured with.
- 99fc3b1: A verification link followed again while it is still valid answers as the first time instead of
  saying that it is invalid. A browser or a mail program that loads the page twice no longer tells
  the buyer that an address it has just confirmed was not. Nothing is recorded, sent or submitted a
  second time. An expired link, an unknown one, and one whose account has changed its address since
  are refused as before.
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
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [3aa2bd8]
- Updated dependencies [8221ec4]
- Updated dependencies [32a4c01]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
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
  - @endora-commerce/email-components@0.117.0

## 0.116.0

### Minor Changes

- af99e8f: The organization screen's Overview tab renders the admin zone `organization.detail.overview`
  directly under the moderation panel, handing each contribution the organization's id, the screen's
  save session and its current status. The status follows the screen: after **Approve**, **Reject**,
  **Block** or **Unblock** the organization is read again and the zone renders with the new status.
  A contribution is a section of the tab's card. A contribution that joins the screen's one Save
  marks the Overview tab, not Commerce, while it holds a change, and **Show** in the save summary
  finds its field there. Without a contribution the Overview tab is unchanged.
- bd05b02: Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

  - `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
  - `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
  - `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
  - `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
  - `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
  - `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.

- db66572: An organization merge preview counts only the products the requesting administrator sees.

  - `MergePreviewInput` gains an optional `viewer: MergeViewer` (`{ adminUserId }`), and `MergeParticipantPreview` and the preview's participants (`recordMergePreviewSchema`) an optional `narrowed: true`. A participant may narrow `counts` and `deletedCounts` to what the viewer sees; its refusals, conflicts and warnings are never narrowed. A participant that ignores the viewer is unaffected.
  - `RecordMergeService.preview(hostType, survivorId, loserId, options?)` takes an optional `{ viewer }`, passed to the participants only, never to the host. The runner's re-count and `organizationDetailsPort.previewMerge` pass none and keep totals.
  - The `catalog` participant counts, for a viewer whose product visibility scope narrows, only the product audience lists of products they see, and answers `narrowed: true`; without a viewer, or for an unrestricted one, its statements and counts are unchanged. Its merge batches still move every row.
  - `POST /api/v1/admin/organizations/:id/merge-preview` and the merge start count for the requesting administrator. The `organization.merge.start` audit entry records the counts that administrator was shown in `participantCounts`, and adds `participantCountsNarrowed`, the sorted module ids that narrowed, only when one did.

- db66572: A merge record read by an administrator whose product visibility is restricted names the `catalog` step without its moved count.

  - New `recordMergeStepViewSchema` and `recordMergeRecordViewSchema` (types `RecordMergeStepView`, `RecordMergeRecordView`): a merge record as an admin route answers it, where a step may leave out `movedCount` and carry `narrowed: true`. `organizationMergeViewSchema` (`OrganizationMergeView`) now extends `recordMergeRecordViewSchema`, so code that reads its steps' `movedCount` as a `number` must allow for its absence. `recordMergeStepSchema`, `RecordMergeRecord` and every port that returns a merge record keep the count.
  - `MergeParticipant` gains the optional `countsNarrowedFor(viewer)`, and `RecordMergeService` gains `narrowForViewer(records, viewer)`: a step whose present participant answers `true` is answered without `movedCount` and with `narrowed: true`. The stored record keeps the full count.
  - `GET /api/v1/admin/organization-merges/:mergeId`, the merge list and the start, resume and cancel answers apply it for the requesting administrator. Unrestricted administrators, and everyone while `product_visibility_rules` is off, get the records as before. The organization merge screen shows such a step without a count.

- b9484a2: Two credential settings declare their owning module's permissions, so the generic Settings routes (`GET /api/v1/admin/settings`, `GET …/:code`, `PUT …/:code/value`, `DELETE …/:code/values`) ask for them on top of `settings:read` / `settings:write`:

  - `organizations.registration.gus_credentials`: see `customers:read`, change `customers:manage`.
  - `prompt_actions.llm_credentials`: see and change `prompt_actions:configure`, a new permission code (_Configure the prompt assistant_), labelled in English and Polish. It does not let a role use the assistant; that stays `prompt_actions:use`.

  A role that holds only `settings:read` or `settings:write` no longer sees these two settings on the Settings screen, and the generic routes answer it `403 FORBIDDEN`; a role that may see a setting but not change it sees it read-only. Neither setting has a screen of its own, so that is the intended change. Grant the codes above to the roles that should keep choosing these credentials; see the 0.116.0 upgrade notes.

### Patch Changes

- e511c7a: Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
- 0493170: Built with TypeScript 6.0 (`typescript` `^6.0.3`, was `^5.9.3`). No exported symbol, signature
  or type changes. What the published files differ in:

  - **Declarations, `@endora-commerce/contracts` only.** A few `z.ZodEnum<…>` object types — in
    `megamenu`, `page-builder-props`, `product-feeds` and `promotions`, `megamenuPresentationSchema`
    among them — list their members in another order (`link` before `catalog`, for example).
    TypeScript treats the reordered object types as the same type, so code compiled against 0.115.0
    compiles unchanged. No other package's `.d.ts` changes.
  - **JavaScript, every package listed here.** TypeScript 6 drops comments written inside JSX
    expressions, such as an `eslint-disable-next-line` before an element. Nothing else in the emitted
    code differs.

  The declarations still compile under TypeScript 5.9, so a consumer does not have to move to read
  them. One thing a TypeScript 6 consumer can meet that it did not before, though the files are as
  0.115.0 shipped them: `PageBuilderEditor` (`@endora-commerce/mod-cms/admin-ui`) and the email
  editor (`@endora-commerce/page-builder-admin`) import `@puckeditor/core/puck.css` and
  `@endora-commerce/cms-components/styles.css` for their side effect, and `tsc` copies those imports
  into the emitted `.d.ts`. TypeScript 6 checks them (`noUncheckedSideEffectImports`), so a program
  compiling those declarations with `skipLibCheck: false` and no `*.css` declaration reports TS2882
  there. A Vite program has one through `vite/client`; any other declares
  `declare module '*.css';`.

  The four module admin layers that import a stylesheet for its side effect (`cms`,
  `document_templates`, `forms`, `newsletter`) declare it for their own build in a
  `src/admin/stylesheets.d.ts`, which `tsc` does not emit.

- 70dd83d: The new-organization e-mail the module composes itself, when no `new_org_registration` template is
  defined, is written in the default language of the system-default sales channel whenever that
  language is enabled on the Languages screen, not only in English or Polish; a language that is not
  enabled gives English.
- 6c659b1: The values a template e-mail carries follow every enabled language, not only English and Polish.
  The role in an organization invitation (`organizations`) is named in the system-default sales
  channel's language when it is enabled. The kind of a return or complaint (`returns`) is read from
  the module's translations, new keys `notifications.kind.return` and `notifications.kind.complaint`,
  so an operator's translation applies; its status, and the sales channel in a quote request e-mail
  (`quote_requests`), are named in the e-mail's language, then by a name stored for the same primary
  language, then by the default name, then in English. A quote request e-mail names a channel with
  none of these by its code rather than by a name in a third language. A language that is not enabled
  reads English.
- bddf732: Add optional `labelKey` to `FieldDeclaration` and `AdminFormSection`. `FormLayoutDetail` now serves that host label as `fields[].core.label` and `sections[].label` (`EffectiveText` with `source: 'code'`). The label is not copied onto `EffectiveField.label` or into a code override layer.

  `ORGANIZATION_FIELD_SET` and `ORGANIZATION_FORMS` name the keys the Organization screens already show. The form layout screen translates them for section titles, core field labels, the preview, and position choices. Option values stay the field and section keys.

- 89fe864: Admin lists, pickers and filters name sales channels, payment and delivery methods, blog posts, tags and categories, attribute sets, attributes, attachment types and comparison attributes in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see the English or Polish name although a German one was stored, and a record named only in another language showed its code.

  The order is the language's own name, a name of the same primary language, the record's default where it has one, English, any stored name, then the code.

  - `catalog`: the bulk-edit dialog's channels, attribute sets and attributes (an attribute's `labelDefault` comes before English), and the product's attachment types.
  - `organizations`: the restrictions' payment and delivery methods, and the sales-channel checklist and panel.
  - `payment_methods`, `delivery_methods`: the default list renderer. The stored `default` name comes before English, and a method with no name shows its code.
  - `blog`: the post and tag lists, the tag and related-post pickers and the category tree.
  - `sales_channels`: the channel list and an entity's channel membership.
  - `orders`: the channel, payment-method and delivery-method filters and their chips.
  - `settings`: the channel context. `document_templates`: the _New template_ scope choice. `quick_order`: the ordering-defaults panel. `pwa`: the push audience picker. `comparisons`: the comparison detail's attribute rows.

- c17c7fb: A custom organization role may not take a predefined role's name (Administrator, Member) in any language enabled on the Languages screen, as translated on the Translations screen; before, only the English and Polish names were refused (`409 ORGANIZATION_ROLE_NAME_TAKEN`). Existing roles keep working: only a new role, or a rename, is checked. An update that sends a role's stored name unchanged (compared case-sensitively) is not checked against the reserved names, so a role whose name now matches keeps it and saves as before.
- 4298b01: A module's admin screen can now add its own breadcrumb crumbs with `useBreadcrumbTrail` from `@endora-commerce/admin-kit/components`, for example the name of the record it shows. The admin shell appends them to the trail it derives from the route. A crumb whose label is still empty while the record loads reads "…", never the record's id. A path no route derives a trail for shows the screen's crumbs in place of the raw URL segments. The crumbs disappear with the screen and are ignored on any other path. The organization detail screen uses the hook and shows the organization's name in the breadcrumb.
- 21ff18d: The storefront invitation limit — 30 invitations an hour per organization — is now counted in
  Redis, one count per organization, so every API process of a deployment spends the same budget
  instead of each process allowing 30 of its own. The window, the limit and the refusal are
  unchanged: the 31st invitation is `429 RATE_LIMITED` with `Retry-After`. While Redis does not
  answer, an invitation is refused with the same `429 RATE_LIMITED` and `Retry-After: 5`, and no
  invitation is written or sent.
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
- Updated dependencies [0e63690]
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
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

- 36f5e83: Issue #1382: two member writes on the organization screen now record one audit entry each, the Command's, written in the write's transaction. Before, the route also wrote a second entry by hand after the write had committed.

  - Editing a member's profile (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.update_profile` from `customer_accounts`: the names of the fields that changed and the operator. The hand-written `customer_account.admin_profile_update` entry is no longer recorded.
  - Removing a member (`DELETE /api/v1/admin/organizations/:id/members/:customerAccountId`) records `customer_account.remove_member` against the Organization: the member by id and its role by id and kind. The hand-written `customer_account.admin_remove` entry, recorded against the member, is no longer recorded.

  The responses, status codes and permissions are unchanged. If you filter the audit log on `customer_account.admin_profile_update` or `customer_account.admin_remove`, filter on `customer_account.update_profile` or `customer_account.remove_member` instead; for a removal, look it up on the Organization rather than on the member. Older entries keep their action.

  `customer_accounts`' documentation no longer says that the member panel's profile edit and removal record a `customer_account.admin_*` entry of their own; only adding a member still does (`customer_account.admin_create`).

- 00c9f87: A tab other modules add to the organization detail can join the page's one Save
  (`specs/197-universal-record-tabs/`, WP-12, layer 2a). A contributed panel that does not take part
  behaves as before.

  - The panel receives the page's `saveSession` beside `organizationId`. A participant it registers
    with `useSaveParticipant` is counted in the page's Save and its leave prompt. Its write runs
    after the organization's own write.
  - The contributed tab shows the unsaved marker while its participant holds a change. Commerce's
    marker no longer counts a participant that lives on a contributed tab.
  - In the save summary, **Show** for that participant opens its tab and focuses the first invalid
    field.
  - A version conflict discards the participant's change with the rest, and the open panel
    remounts and reads its values again.

- 658df71: The organization detail draws tabs other modules contribute to `organization.detail.tabs`
  (`specs/197-universal-record-tabs/`, WP-5). With no contribution the screen's tabs, their order
  and their behaviour are unchanged.

  - Contributed tabs follow the screen's last tab (Sales, or Tax when Sales is not offered), ordered
    by weight, then module id, each with its label, count and `data-module="<module>"`. Their panels
    receive `organizationId` and save their own data immediately: the page's one Save, its unsaved
    count, its tab markers and its leave guard do not include them.
  - `?tab=<id>` selects a contributed tab on first paint; selecting one replaces the history entry and
    keeps the other query parameters and the navigation state,
    and Overview stays the bare address. An id nobody may see now (module off on either axis,
    permission missing) opens Overview and leaves the address alone.
  - The create form offers no contributed tab.

- 1474442: Backend consumers of operator-edited translations (`specs/206-module-translation-overrides/`, WP-6).

  - `contracts`: `GetAdminActionsQuerySchema`, the palette reply's `meta.language`,
    `AdminSearchCapabilityQuerySchema`, `AdminSearchQuerySchema` and
    `AdminSearchProviderQuery.language` take a `TranslationLanguage` instead of `'en' | 'pl'`. A
    global-search provider that switches on the two values must handle any language code.
  - `contracts`: `TranslationsChangedEventPayloadSchema` gains a second shape, `{ scope: 'all' }`, with
    no `language` and no `surface`; a consumer narrows on `scope` before reading them.
  - `mod-i18n`: every full drop of the translation snapshots — a subscriber reconnect, an unreadable
    message, a reset after a reconcile — announces `i18n.translations.changed` with `scope: 'all'`.
  - `platform`: `isEnabledTranslationLanguage(code)` on `./kernel` — whether a route may answer in a
    language code; the rule the `_i18n` bundle route applies to `?language=`.
  - `mod-admin-actions`: `GET /api/v1/admin/admin-actions` accepts any enabled translation language
    (400 for one that is not enabled). The palette asks for instance wording and, on
    `i18n.translations.changed` with `scope: 'instance'`, drops the snapshots of that language — every
    language's for English — and everything on `scope: 'all'`; channel and storefront changes leave it
    alone. A palette built while a change arrived is not kept, and a snapshot expires after five
    minutes (`ADMIN_ACTIONS_CACHE_TTL_MS`).
  - `mod-admin-search`: the capability, search and configuration routes accept any enabled translation
    language and hand it to providers.
  - `mod-cms`: the contact-form e-mail looks its sentences up with `translateRich` and renders them
    with the contracts' `renderHtml` (HTML part) and `renderPlain` (text part and subject), at
    instance scope: it is addressed to the shop's recipients.
  - `mod-customer-notifications`: an entry is worded for the reader's resolved channel.
  - `mod-forms`: the confirmation e-mail is worded for the entry's channel, the shop notification at
    instance scope; the notification dispatch's `translate` dependency takes the channel as a fourth
    argument.
  - `mod-pwa`: an order status push is worded for the channel it is sent on.
  - `mod-quote-requests`: a quote push is worded for the request's channel, or for the system default
    channel of a request raised with none.
  - `mod-organizations`: the new-registration e-mail to the shop's recipients asks for instance
    wording (it is sent inside the buyer's registration request); `organizationsProse` and
    `OrganizationsTranslate` take optional translate options. An invitation's role label is worded for
    the channel the invitation is for (its accept link's), also when an operator invites.
  - `mod-orders`: the in-code order confirmation is worded for the order's channel;
    `ordersProseTable` and `OrdersTranslate` take optional translate options.
  - `mod-catalog`, `mod-crm`, `mod-customers`, `mod-organizations`, `mod-projects`, `mod-tasks`: their
    global-search providers take any translation language.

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

- 6f75231: Adds `POST /api/v1/organizations/invitations/accept`, which redeems a member invitation with its token in the request body (`acceptInvitationByTokenRequestSchema`) and answers as the path form. `POST /api/v1/organizations/invitations/:token/accept` is deprecated in 0.115.0 and may be removed from 0.116.0; until then it answers as before and the request log masks its token segment.
- b375985: `POST /api/v1/auth/password-reset/request` counts the request in the throttle, queues `{ normalizedEmail, salesChannelId, language, origin }` on `organizations.password_reset.request` for every address and answers an empty `202`; it no longer looks the account up or writes a token. A worker process consumes the queue: it looks the address up, mints the token and sends the `customer_password_reset` e-mail. The token and the link are never part of a job. A job is tried up to five times; a retry after a failed send mints a new token, which retires the unsent one, and a job whose e-mail was sent is not sent again. A job stores no result; a finished job is removed once older than an hour (completed) or a day (failed), checked as later jobs finish, and by count before that. A job that meets a switched-off module it needs fails at once, without the retries. The worker is attached with `logJobData: false`, so its `queue job active` / `queue job failed` log lines do not carry the address. A deployment with no worker process sends no reset e-mails.

  A request the throttle refuses queues a `throttled` job `{ normalizedEmail, retryAfterSeconds }` on the same queue, at most one per address per delay (a Redis `SET NX` claim that expires with the delay), whether or not an account has the address; a claim whose job could not be queued is given back, so the next refusal of the delay queues it. The worker writes the `customer_account.authentication_throttled` audit log entry when an account has the address. See the 0.115.0 upgrade notes.

- 744dcbd: Business registration answers `202 { outcome: 'registration_received' }` for every tax ID and e-mails the outcome to the submitted address: the address verification for a new company, the join-request confirmation, or the new non-deactivatable transactional e-mail `organization_registration_tax_id_registered` when the tax ID belongs to a business account the registrant cannot join. It is never `201`, `409 ORGANIZATION_TAX_ID_EXISTS`, `429 ORGANIZATION_JOIN_REQUEST_LIMIT` or `409 REGISTRATION_CONFLICT_CHANGED`; `409 EMAIL_ALREADY_REGISTERED` and the `422` validations are checked first, in the same order for every tax ID, and the custom fields of both the organization and the first user are validated even when no company is created. `POST /api/v1/organizations/mine/invitations` answers `201` for every address with no account in the inviting organization and allows 30 invitations an hour per organization, then `429 RATE_LIMITED` with `Retry-After`; `InvitationService.invite` takes an optional `{ refuseAddressOfAnotherOrganization }`, which the Admin UI route sets. See the 0.115.0 upgrade notes.

### Patch Changes

- bd6b5ee: Each module's documentation page now says that other modules may add tabs to its record screen,
  names the record-tab zone (`product.editor.tabs`, `order.detail.tabs`, `organization.detail.tabs`,
  `customer.detail.tabs`, `quote_request.detail.tabs`, `project.detail.tabs`, `task.detail.tabs`),
  what the zone hands a contribution and where contributed tabs go, and points to the _Admin record
  tabs_ guide (`specs/197-universal-record-tabs/`, WP-10). The Projects page no longer says a project
  takes no contributed tab. Documentation only; no code changes.
- 3df2817: The organization detail routes a refused slot field on a contributed record tab to that tab
  (`specs/197-universal-record-tabs/` WP-14, FR-052): a field-rule or slot refusal from the one
  Save, and Show on the host part, select the tab the refused key is laid out on and focus its
  first marked field.
- 1c7c958: `organization_role.delete` reads the deleted role's holders on its own transaction, through `customerAccountRoleCommandPort.holdersOfWithin` (issue #2241). Before, it read them through `holdersOf` on a second pooled connection while its transaction held the Organization `for update`, so every role deletion held two connections at once. It now also sees a holder that a parent Command wrote earlier in the same transaction: run as a child, the deletion moves that holder, or refuses `422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED` when no replacement is named, instead of failing the role row's foreign key with `23503`. The lock order is unchanged.

  Not on a published subpath, for code that builds it by hand from the package's `dist` files: `DeleteOrganizationRoleCommandDeps.accounts` and `OrganizationRoleServiceDeps.customerAccountRoles` now pick `holdersOfWithin` instead of `holdersOf` from `CustomerAccountRoleCommandPort<EntityManager>`.

- 1ba5c50: **The merge freeze also holds re-parenting a child off the organization being merged away** (issue #2314, `specs/192-organization-merge/research-2294.md` §0). The module now declares `Organization.parentId` as a `re_point` reference of its own `host-structure` merge participation. While an Organization merge runs, `organization.move` of a child of the loser to another parent (`POST /api/v1/admin/organizations/:id/parent`, or `organizationCommandPort.setParent`) is refused `409 RECORD_MERGE_IN_PROGRESS` with `details.mergeId`, to the survivor or to any third organization; retry it once the merge has completed. A new organization created under the frozen loser is refused the same way.

  Merge outcomes do not change: the host's structure step still moves the loser's children under the survivor, and stays the only writer of that re-point, recorded in its `organization.merge.structure` audit entry with the merge id. No migration, no new error code, no signature change.

- edfc1fc: `request.responseLanguage()` answers any enabled translation language (#2437).

  - `platform`: **breaking for module and overlay code.** `request.responseLanguage()` now returns a
    `TranslationLanguage` — any language enabled on the Languages screen, as the error envelope
    already did — instead of `'en' | 'pl'`. Code that assigns it to a `SupportedLanguage` no longer
    compiles: pass it on as a `TranslationLanguage` where it only reaches module prose, read operator
    text with `pickOperatorText`, or keep the old answer with
    `supportedLanguageOf(await request.responseLanguage())`.
  - `contracts`: `pickOperatorText(texts, language, recordDefault)` reads operator-entered text in a
    language: the exact key, then the same primary language (`de-AT` for `de`), then the record's own
    default, then English — never a third language, and never a blank entry. `operatorTextIn(texts,
language)` answers the text with the language that supplied it, or `null`.
  - `contracts`: `CustomFieldValuePort.validateForCustomerInput` and
    `validateAndMergeForCustomerInput`, `QuoteRequestReadPort.statusName` and
    `TaskContextDescriptor.renderNote` take a `TranslationLanguage`. An implementation of
    `renderNote` or `statusName` must accept any language code.
  - `mod-custom-fields`: field and option labels on the buyer input surfaces and in
    `describeForCustomer` are read with `pickOperatorText`.
  - `mod-tasks`, `mod-projects`, `mod-organizations`, `mod-quote-requests`, `mod-cms`,
    `mod-customer-notifications`, `mod-transactional-emails`: replies worded from the module's own
    bundle follow any enabled language.
  - `mod-projects`, `mod-quote-requests`, `mod-returns`: project links, quote channel names and return
    labels still answer in English or Polish; the remaining sites are listed in #2437.

- b49f22b: A session an administrator opened on a customer's behalf can no longer change how that customer signs in. Two-step verification setup, activation, disabling and new recovery codes, removing a linked Google or Microsoft identity, the organization's two-step requirement and `POST /api/v1/me/password` now answer `403 IMPERSONATION_NOT_PERMITTED` there, before anything is read or written; the customer's own session is served as before. The new code is in `ERROR_CODES`, with its sentence in English and Polish. `customerActorResolver` now carries `impersonatorAdminUserId` (`null` for the customer's own session), and `recordAuditFromContext` accepts an optional `ipAddress`. The history entries `mfa.enabled`, `mfa.disabled` and `mfa.recovery_codes_regenerated` now name the user who acted, as the other two-step verification entries already did.
- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- b49f22b: The current password a signed-in customer types on the account screens is now checked against the sign-in attempt limit, under the account's e-mail address: changing the password (`POST /api/v1/me/password`) and switching two-step verification off with the password (`customerPasswordVerificationPort`). Wrong passwords there and at sign-in share one budget, and while its wait runs every check answers `429 CUSTOMER_AUTHENTICATION_THROTTLED` with `Retry-After`, as the sign-in form does. A device the account has signed in on keeps its own budget. `CustomerPasswordVerificationPort.verifyPassword` and `CustomerChangePasswordContext` gain an optional known-device origin; `CustomerPasswordVerificationService` now takes the throttle as a required second constructor argument.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
- 9b4c362: `POST /api/v1/auth/admin/logout` and `POST /api/v1/auth/customer/logout` end only the session the cookie's token proves. A cookie whose token does not match, or that names a session that has ended, ends nothing; the route answers 204 and clears the cookie, as it does for a request with no cookie.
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
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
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
  - @endora-commerce/email-components@0.115.0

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

- d8edeea: Moderation is a policy point (`specs/188-policy-points/` WP-B). The moderation setting becomes the default
  rule of `organizations.moderation`; a deployment, or a third-party package it grants in `divergence.ts`,
  contributes rules beside it, any hold wins, a failing rule holds and nothing rejects. With no contributed
  rule the outcomes, e-mails and events are unchanged. Each evaluation is recorded by
  `organization.moderation.record_evaluation` in the new table `organization_moderation_evaluations`
  (migration `20261130T221738_organizations_moderation_evaluations`) and audited; an approval runs the
  approve Command as its child with the source `organizations.moderation`. The policy is evaluated again when
  a pending Organization's deferred registry lookup resolves (`organization.tax_id_validation.resolved.v1`),
  and that evaluation is recorded and applied only when a contributed rule takes part.
  The admin list shows a pending Organization's reasons (`moderation`), `GET
/api/v1/admin/organizations/:id/moderation-evaluations` its history, the Organization page both, and the
  palette action `open-moderation-queue` opens `/organizations/moderation`.

  `OrganizationModerationService`'s fifth constructor argument is now the moderation policy's collaborators
  instead of a mode resolver, and `handleNewlyRegistered` is replaced by `evaluateModeration(id, trigger)`.

- 5146a95: **Join requests: storage, Commands and server-side port** (`specs/191-membership-join-requests/`, WP-2, issue #1832). Nothing reaches a registrant or an administrator yet. The registration branch, the notices and the storefront and admin screens come in later releases. With the default settings, no request is ever created.

  - **Table** `organization_join_requests`, created by migration `Migration20261201T090839OrganizationsJoinRequests`. A request belongs to the Organization it asks to join. An account can have only one open request, and a second one is refused with `409 ORGANIZATION_JOIN_REQUEST_OPEN`. Only an approved request records the placement and the granted role.
  - **Commands:** `organization.join_request.create`, `.submit`, `.approve`, `.reject`, `.withdraw` and `.expire`. Each one is hookable, as declared in the manifest, and records one audit entry with names and codes only. That entry never holds the note, the typed company name, the rejection reason or the placement's id. An approval records `placement: 'target' | 'branch'`. `organization.join_request.erase_texts` is not hookable.
  - **Approval** can place the person in the target or in one of its live, active branches. A company administrator can choose a branch only with roll-up, and an operator only within their reach. A server-side caller can choose any branch. The move itself is the membership Command `customer_account.organization.change`, run as a child with `source: 'join_request'`. A blocked branch is refused with `409 ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE` and the issue `placement_not_active`. A branch that is not eligible, or a role that does not belong to the placement, is refused with `404`.
  - **Port** `organizationJoinRequestPort`: `requestToJoin`, `approve`, `listPlacements`, `reject`, `withdraw` and `findOpenForAccount`. It checks no permission, so the caller is responsible for authority.
  - **Events:** `organization.join_request.created.v1` and `organization.join_request.decided.v1`. The decided event carries `placementOrganizationId`.
  - **Settings:** `organizations.join_requests.decided_by` (`organization_administrators` by default, or `operator`), `.expiry_days` (14, from 1 to 90) `.daily_limit_per_organization` (20, from 1 to 1000) and `.time_zone` (`Europe/Warsaw`). A stored value outside its range is read as the default. The daily limit returns `429 ORGANIZATION_JOIN_REQUEST_LIMIT`. It counts the requests made since the latest midnight in `organizations.join_requests.time_zone`, including on a day the clocks change. A time zone that is not an IANA name is refused with `422 VALIDATION_FAILED`.
  - **Subscribers:** a request's free texts are erased when its account is anonymised. An open request is withdrawn when the account moves to another Organization by any other path.
  - **Organization merge:** the loser's open requests move to the organization that stays. A pending one is routed again for the merged company: to its administrators, or to the operator if it has none or is not active. A decided request stays with the organization it was addressed to. The merge preview counts the open requests (`OrganizationJoinRequest.organizationId`).
  - **Worker:** a BullMQ sweep runs every 15 minutes and expires overdue open requests (`organizations.join_request_expiry.sweep`).
  - The package now declares `bullmq` and `ioredis` as peer dependencies.

- 1ca6cce: **Join requests: registration on an existing tax ID** (`specs/191-membership-join-requests/`, WP-3, issue #1832). With the default setting nothing changes: a registration with a tax ID that already exists is refused with `409 ORGANIZATION_TAX_ID_EXISTS`, as before.

  - **Policy point** `organizations.registrationConflict` (`chain`, from `specs/188-policy-points/`), exported from `@endora-commerce/contracts` as `REGISTRATION_CONFLICT_POLICY_POINT`, with `RegistrationConflictInputSchema` and `RegistrationConflictVerdictSchema`. Its default is the new platform-wide setting `organizations.registration.conflict_policy` (`refuse` by default, or `join_request`). A deployment can refine the verdict with `ctx.policyParticipants`, for example per channel. A participant that throws, overruns its budget or answers outside the schema makes the verdict `refuse`. So does an ambiguous tax-ID match, whatever the chain answered.
  - **Registration** `POST /api/v1/organizations/register`: under `join_request` it creates the registrant's account in their own personal Organization and a request to join the company that holds the tax ID. It then answers `202 { outcome: 'join_request_sent', customerAccount, emailConfirmationSent }`. The reply names no Organization. The company reply is still `201`, now with `outcome: 'organization_registered'`. New refusals on this path: `429 ORGANIZATION_JOIN_REQUEST_LIMIT`, and `409 REGISTRATION_CONFLICT_CHANGED` (new in `ERROR_CODES`) when the company changed between the check and the write. The optional `joinRequestNote` is stored only on this path. The account's custom-field values are kept, and the organization group's values are dropped.
  - **One Command:** the join path is `organization.join_request.create` from the registration origin. It writes the personal Organization, the account (the child `customer_account.create`), the request and the confirmation token in one transaction. Hooks on `organization.register` do not run for it. A deployment that wants every registration hooks both actions. `organization.join_request.create` is now listed in `buyerSelfServiceActions`, and only its registration origin sets the flag.
  - **Closed channels:** on a channel where `customers.allow_registration_without_organization` is not `true`, the registrant's personal Organization is created `pending_verification`, so it cannot transact until the person is approved into the company or an operator activates it.
  - **Confirmation:** a new transactional e-mail `organization_join_request_email_confirmation` (en and pl defaults; it cannot be switched off). Confirming the address with `POST /api/v1/auth/email-verification/verify` submits the request and routes it.
  - `GET /api/v1/organizations/registration-options` answers `joinRequestsOffered: true` when the setting is `join_request`. A change to the setting revalidates the storefront's cached options.

- 7f60d3a: **Join requests: notices** (`specs/191-membership-join-requests/`, WP-4, issue #1832). They are sent after each join-request Command commits, from its outbox row.

  - **Routed to the company** (on submit, or on a port request for an address that is already confirmed): every active Administrator of the company gets `organization_join_request_received`, each in their own language. Administrators of a branch are never told.
  - **Routed to the operator:** one admin bell entry (`organizations.join_request_queued`), when `admin_notifications` is present.
  - **Approved, rejected or expired:** the registrant gets `organization_join_request_approved`, `_rejected` (with the reason, when one was given) or `_expired`. Where `customer_notifications` is present, they also get an entry in the storefront notification centre. The approved notice names the Organization the person joined and, for a branch, the company it is part of. A withdrawal tells nobody.
  - Four new transactional e-mails with en and pl defaults, editable by the operator. The module declares a new non-binding edge `degrades-without customerNotificationRecordPort`.

- dfe5374: **Join requests on the storefront: the registrant and company administrators** (`specs/191-membership-join-requests/`, WP-5, issue #1832).

  `@endora-commerce/contracts`:

  - **Lists:** `registrantJoinRequestResponseSchema` (`{ data: RegistrantJoinRequestView | null }`), `companyJoinRequestListQuerySchema` (`state` `pending` | `decided`, `page`, `pageSize` ≤ 100) with `companyJoinRequestListResponseSchema`, and `adminJoinRequestListQuerySchema` (`state` one state, `decided` or `all`; `routing`; `organizationId`; `sort` `createdAt` | `-createdAt`) with `adminJoinRequestListResponseSchema`. Each page carries `meta: { page, pageSize, total }`.
  - **Members list:** `organizationMemberListResponseSchema` gains an optional `pendingJoinRequestCount`.

  `@endora-commerce/mod-organizations`:

  - **Registrant routes:** `GET /api/v1/me/join-request` answers the caller's latest request, open or decided in the last 30 days, or `null`. `POST /api/v1/me/join-request/:id/withdraw` takes `{ expectedVersion }`. Another account's request answers `404`. Neither reply names the company asked to be joined.
  - **Company administrator routes** (the _Administrator_ role, otherwise `403 FORBIDDEN`): `GET /api/v1/organizations/mine/join-requests`, `GET …/:id/placements`, `POST …/:id/approve` (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) and `POST …/:id/reject` (`{ reason?, expectedVersion }`). They reach only requests addressed to the caller's own Organization and routed to its administrators. Roll-up widens where a person may be placed, never which requests an administrator decides.
  - **Members list:** `GET /api/v1/organizations/mine/members` answers `pendingJoinRequestCount`.
  - **Fix:** `organization_join_requests.decided_by_kind` is widened from `varchar(16)` to `varchar(32)` (migration `Migration20261201T154728OrganizationsJoinRequestDeciderKindLength`). Before the fix, a decision by a company administrator (`organization_administrator`) failed.

- 15c6465: **The operator's queue of join requests** (`specs/191-membership-join-requests/`, WP-6, issue #1832).

  - **Permissions:** `organizations:read-join-requests` (_View organization join requests_, requires `customers:read`) and `organizations:decide-join-requests` (_Approve and reject organization join requests_, requires the read code). Neither is in a predefined role, so grant them to the roles that moderate registrations.
  - **Admin API:** `GET /api/v1/admin/organization-join-requests` (`state`, `routing`, `organizationId`, `sort`, `page`, `pageSize`; pending requests, oldest first, by default) and `GET …/:id` need the read code. `GET …/:id/placements`, `POST …/:id/approve` (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) and `POST …/:id/reject` (`{ reason?, expectedVersion }`) need the decide code. A request whose company the operator does not reach answers `404`. An operator decides whatever the routing.
  - **Admin UI:** the queue at `/organizations/join-requests` has filters, a detail drawer showing _Placed in_ for an approved request, and approve and reject dialogs. The approve dialog offers a _Place in_ choice only when more than one placement is listed. The page also adds a sidebar entry and the palette action `open-organization-join-requests`. The Organization detail's members section links to its pending requests.
  - **Bell:** the operator's in-app notification for a request waiting on an operator now opens that request in the queue (`/organizations/join-requests?request=<id>`) instead of the company's detail.

- cc5256c: **`organization.admin_patch` admits a slot projection** (`specs/193-admin-form-extensions/` issue #2080, D-300.73). Additive only.

  - The writer of `ORGANIZATION_FIELD_SET` on `organization.admin_patch` registers `derivedInput: true`. No other writer does.
  - `makeAdminPatchOrganizationCommand` implements `fieldInput`. `sent()` answers the field-set keys the patch sets. `derive(values)` merges a projected value into the patch before `run`, parsing each with the schema `adminPatchOrganizationRequestSchema` holds that key to, and throws on a value it refuses. A derived value is written and audited exactly as a sent one: `changedFields` names it when it changed.
  - A deployment module may therefore declare `projects` on a `fieldSlotHook` over `organization.admin_patch`, for example to replace `fulfilmentStrategy` with its own field.

- 20106cb: `PersonalOrganizationProvisionApi` (the `./ports` subpath) gains four reads on the caller's `EntityManager` (issue #1966):

  - `organizationWithin(em, organizationId, lock)` returns `{ id, isPersonal, deletedAt, mergedIntoOrganizationId }`, or `null` for an unknown or malformed id. With `lock: 'for_share'` it takes a share lock on the Organization's row for the rest of the caller's transaction, and it throws outside a transaction. With `'none'` it reads without a lock.
  - `isOwnPersonalOrganizationWithin(em, organizationId, customerAccountId)` is `PersonalOrganizationPort.isOwnPersonalOrganization` on the caller's transaction.
  - `predefinedRoleIdWithin(em, organizationId, kind)` and `findRoleWithin(em, organizationId, roleId)` are `OrganizationRoleReadPort.predefinedRoleId` and `.findRole` on the caller's transaction, rather than through the role cache.

  A Command that read these through `organizationDetailsPort` or the role cache took a second pooled connection while its transaction held one, and did not see what the transaction had written. The role cache still answers permission checks and the read ports.

  An implementation or a test fake of `PersonalOrganizationProvisionApi` outside this repository must add the four methods.

  `organization.convert_to_company` (and `OrganizationCommandPort.convertToCompany`, the admin route behind it) now refuses a personal Organization that has no active, unblocked _Administrator_. That is the case when its member is blocked or deleted, and the refusal is `409 ORGANIZATION_CONVERSION_REFUSED` with the new token `no_active_administrator` (owner ruling on issue #1966). A company with no active administrator could never be administered. Before, the check skipped deleted members, did not look at blocked ones, and let the conversion through. The token is declared in the manifest and has its English and Polish message.

- 57e97cc: Buyers can read and edit their Organization's custom fields on their account (issue #2067).

  - `GET /api/v1/organizations/mine/custom-fields` answers every member the Organization's `customer`-audience fields with their values (never an internal one), labels in the request language, and `editable` for the fields open on `organization.account` when the member may edit them.
  - `PATCH /api/v1/organizations/mine/custom-fields` with `{ values }` edits them. It needs the new organization permission `organizations.edit_custom_fields`, which is not a member default, so the Organization's administrators hold it. The write runs the `organization.set_custom_field_values` Command with the customer as the actor. A key not open on `organization.account` is refused `422 CUSTOM_FIELD_VALUE_INVALID` with `not_open_for_input`, naming the field; an empty required field the buyer did not send, and every internal field, never block the save.

- 49e68e9: **The merge screen locks a value the administrator may not change** (issue #2094, `specs/193-admin-form-extensions/` T107, D-300.28). `POST /api/v1/admin/organizations/:id/merge-preview` answers `writable` on each offered field, from the organization field set's effective `writePermission` resolved against the requesting administrator through the form registry. On the review step a field that is not writable keeps the survivor's value, its other option is disabled, and the row says "You do not have permission to change this field", so the start is no longer refused with `403 FIELD_WRITE_FORBIDDEN` for a choice the screen could have prevented. Validation rules (`422`) are still judged at the start. `organizationDetailsPort.previewMerge` does not judge it and answers no `writable`.
- 6696879: **The organization member dialogs show the server-enforced `customer_account` rules** (issue #2115, D-300.90). Through the admin kit's `useEffectiveFieldRules('customer_account')`, the edit dialog and the add dialog's create way make `email`, `firstName` or `lastName` read-only when the deployment guards it with a `writePermission` the operator does not hold. They also check a narrowed validation, or a `requiredWhen` over those three keys, before saving, with the same sentences the server's refusal uses. A create whose required field is read-only is blocked, and the refusal is shown under that field. The invitation writes no account and is unaffected. With no rule served, both dialogs behave as before. Presentation kinds that a deployment sets on forms do not apply to these dialogs.

  Switching the add dialog from creating an account to sending an invitation and back no longer shows stale server refusals on the names and the password (issue #2116 review).

- 1333c0f: Following an e-mail verification link (`POST /api/v1/auth/email-verification/verify`) is one Command,
  `organization.email_verified`, on the Command Bus (issue #2128). The token is consumed under a row lock,
  and the account's stamp (`customer_account.email_verified`) and the registrant's join-request submit
  (`organization.join_request.submit`) run as its children, so the stamp, the submit, the token, their audit
  entries and the `organization.verified.v1` event commit together or not at all; a failing step leaves the
  link valid. The audit action, its `{ customerAccountId }` after-state and the event payload are unchanged.

  Two clicks on one link at the same moment no longer both succeed: the second waits on the token's row and
  is refused `400 TOKEN_INVALID_OR_EXPIRED` with nothing written — no second entry, no second event and no
  second join-request submit.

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

- e78df9b: **Membership moves are one audited Command on every path** (`specs/191-membership-join-requests/`, WP-1, issue #1831).

  `@endora-commerce/mod-customer-accounts`:

  - `membershipPort.detachToPersonal({ customerAccountId, source })` moves an account to its own personal Organization as its Administrator. If that Organization does not exist yet, it is created in the same transaction. It runs `customer_account.organization.change` in the new mode `detach_to_personal`. That mode refuses to move the last active administrator out of a company (`409 ORG_OWNER_DEPLETION`). An account that is already in its own personal Organization is returned with `changed: false`, and nothing is written or recorded.
  - `customerAccountLifecycleWritePort.setOrganization` and `.detachToPersonalOrganization` (deprecated) now run the same Command with `source: 'operator'`. They record **`customer_account.organization.change`** with `mode` and `source`, and no longer the hand-written `customer_account.organization_assigned` / `customer_account.organization_unassigned` entries. Entries written before keep their old action names. Both methods ignore `actorAdminUserId`: the actor is the one in the current context. `detachToPersonalOrganization` no longer reads its `personalOrganizationId` and `organizationRoleId` arguments, because the Command finds the account's own personal Organization and its Administrator role. A move now also announces `customer_account.organization_changed.v1`, and command hooks on that action now run for these moves.
  - The customer-account audit allowlist now includes `mode` and `mergeId`.

  `@endora-commerce/mod-customers`: the admin _Assign to organization_ and _Unassign_ actions run `membershipPort` (`source: 'operator'`). The routes and the screen are unchanged. **Behaviour change:** _Assign_ now also refuses to move a company's last active administrator into another Organization (`409 ORG_OWNER_DEPLETION`), as _Unassign_ already did. The duplicate depletion check in this module is removed.

  `@endora-commerce/mod-organizations`: when `personalOrganizationPort.ensureForCustomerAccount` repairs an account whose Organization row is missing, it now uses `membershipPort.detachToPersonal` with `source: 'personal_organization_repair'`. That is one recorded Command instead of a provisioning write followed by the unaudited `attachToOrganization`. The manifest acknowledges the `membershipPort` edge to `customer_accounts`.

  **Upgrade note:** audit-log readers, reports and hooks that filter on `customer_account.organization_assigned` or `customer_account.organization_unassigned` must also match `customer_account.organization.change`. Its `stateAfter.mode` is `move` or `detach_to_personal`.

- 1cd06ea: **Documentation for join requests and membership moves** (`specs/191-membership-join-requests/`, WP-7).

  - `@endora-commerce/mod-organizations` ships a new page, `organization-join-requests.md`. It covers the settings, the registrant's and the deciders' sides, approving into a branch and who may choose it, the operator's queue, the notices, the policy point `organizations.registrationConflict`, the `organization.register` vs `organization.join_request.create` hook note, the `201` / `202` registration union, and both APIs. `organizations.md` gains a _Join requests_ section.
  - `@endora-commerce/mod-customer-accounts`: `customer_accounts.md` gains _Moving an account to another organization_. It describes `membershipPort` (`changeOrganization`, `detachToPersonal`, `changeCommand`), the event `customer_account.organization_changed.v1`, and the methods deprecated in 0.114.0.

- 72fae14: **Quote request parties: payer candidates and branch search** (`specs/199-quote-request-parties/`).

  `@endora-commerce/contracts`:

  - `OrganizationDetailsPort.listTree(rootId, { limit? })` answers the tree rooted at an Organization, pre-order, root included, deleted Organizations left out, each node with its company tax ID (`organizationTreeListNodeSchema`, type `OrganizationTreeListNode`). It is a new required method: a hand-written implementation of the port must add it.
  - `RelatedPayerLinkReadPort` (container name `relatedPayerLinkReadPort`) answers a buyer's payer links that are usable on a sales channel at an instant, with no person's permission asked.

  `@endora-commerce/mod-organizations` implements `listTree`. `@endora-commerce/mod-related-payers` registers `relatedPayerLinkReadPort`, judged by the same rule as order placement. A quote with no recorded channel is judged on the default channel.

  `@endora-commerce/mod-quote-requests` adds two admin routes, both gated on `rfqs:handle`:

  - `GET /api/v1/admin/quote-requests/party-candidates`: the payer candidates of a branch (linked payers, the root of its tree, the branch itself), the preset payer and the contacts of the branch and its root, with their eligibility.
  - `GET /api/v1/admin/quote-requests/branch-search`: Organizations found by name or tax ID, each tree expanded from its root and kept where the operator reaches.

  The module now declares `addresses` as a dependency and `related_payers` as `degrades-without`. Without `related_payers` a quote has no linked payers.

- b0e02a5: `OrganizationSalesChannelOptionSchema` gains an optional `defaultCurrency: string` (issue #2001):
  the channel's default currency, which a quote request raised on that channel is priced in.
  `GET /api/v1/admin/organizations/:id/sales-channels` and
  `GET /api/v1/admin/organizations/sales-channel-options` now send it on every option. The field
  is optional only so a producer written before it (a test fixture, an overlay's mock) still
  type-checks and parses; a consumer should treat its absence as "currency unknown". No route,
  permission, request body or migration changes.
- 2dc4a1d: The manifests list their rule-check-only actions in the new `ruleCheckActions` (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). `organizations`: `organization.merge.finalize`, `organization.personal.provision` and `organization.update`. `customer_accounts`: `customer_account.register_standalone` and `customer_account.register_social`. `catalog`: `product.bulk_update.item`, `product.duplicate`, `product.scoped_values.copy_to_channels`, `product.scopes.update` and `product.url_keys.update`. No behaviour changes; the field-rule seal now finds each action's owner from the manifest instead of from its namespace.
- 8dc924e: **The personal organization scrub runs on the Command Bus as a declared erasure** (issue #2039; `specs/193-admin-form-extensions/` T134; D-300.54; constitution 4.7.0 XV).

  - `PersonalOrganizationPort.anonymizeIfOrphaned` runs the retention sweep's scrub of a personal organization with no live member as a Command. It used to write the row and its audit entry in a transaction of its own, outside the bus. It writes the same fields, and the bus records the same one `organization.anonymized` entry, with no actor and the same names-only state, only when something changed. The audit log is unchanged.
  - The organization field-set registration declares `erasures: [{ action: 'organization.anonymized', objectType: 'organization' }]`, so a deployment's narrowed `validation`, `requiredWhen` or `writePermission` on `name`, `registeredAddress` or `orderConfirmationEmails` never refuses the scrub. It is not a writer and not a hookable action.
  - The scrub needs the service's Command Bus and an ambient tenant scope. The retention sweep's tick already opens a system scope, and the published composition passes the bus. A `PersonalOrganizationService` built without a bus now refuses `anonymizeIfOrphaned`, as it already refused the repair and the detach.

- 1e5d7f1: The module documentation states that an Organization reference held as text, or behind a
  discriminator column, is not detected by the merge coverage check and must be declared in
  `merge.participates` (with `polymorphic: { discriminator, value }` where it applies), with an
  example, in English and Polish.
- 888d4ce: **The VAT validation panel respects `customers:manage`** (#2100). Both the validation history read and the "Validate now" trigger require `customers:manage`. Before this change, an administrator with only `customers:read` saw the panel fail with a 403 error. The panel now shows such an administrator only the last-result summary the Organization detail already carries: it reads no history and shows no buttons. The routes and their permissions are unchanged.
- b98364f: **The member dialogs say a refused profile field at the field** (#2105). On the Organization page's _Add member_ (create the account now) and _Edit member_ dialogs, a `403 FIELD_WRITE_FORBIDDEN`, a `422 FIELD_RULE_VIOLATION` or a request validation failure whose `details[].path` names the e-mail, a name or the temporary password is now shown under that field, as on a declared form, and is cleared once the operator changes the field. The envelope's sentence is still shown at the bottom of the dialog. The routes and what they send are unchanged.

  The module page now documents the remaining gap, next to the member profile route: the two dialogs are not a declared form, so they do not show the effective field rules on `customer_account.email`, `.firstName` and `.lastName`. A field with a `writePermission` the operator lacks stays editable, narrowed validation is not checked before saving, and presentation overrides (label, help, order, read-only) do not reach them. The server still enforces every rule on save. Showing the effective rules there is issue #2115.

- b225868: **The organization member dialogs judge each served `requiredWhen` condition on its own** (issue #2129, D-300.94). A module's condition that reads only `email`, `firstName` or `lastName` is checked before saving; one that reads any other field is left to the server. Before, a field with several modules' conditions was checked or skipped as a whole.
- c81921d: The organization merge's review step names the values it offers instead of printing their codes
  (issue #2132). The **Customer group** row shows the group's name, read from `customer_accounts`'
  admin API (`GET /api/v1/admin/customer-groups`) only when the preview offers that row; a group
  that no longer exists, or a list the operator cannot read, shows the id. The **Fulfilment
  strategy** row shows the strategy's label from the `core` bundle (`fulfilment.strategy.<code>`),
  in English and Polish, with a code no bundle labels shown as itself.

  `fieldValueText` (`src/admin/merge/merge-view.ts`) takes an optional fourth argument,
  `FieldValueLookups` (`translate`, `customerGroupNames`); a call without it behaves as before
  except that the strategy stays its code. New: `customerGroupIdsOf(preview)` and, in
  `merge-api.ts`, `customerGroupNames()`.

- 378e716: **The merge screen says before the start that the combined order-confirmation e-mails need a permission the administrator lacks** (issue #2169). When the union of both organizations' e-mails changes the survivor's list, `POST /api/v1/admin/organizations/:id/merge-preview` answers `orderConfirmationEmails: { writable, permission? }`, from the organization field set's effective `writePermission` on `orderConfirmationEmails`, asked of the form registry for the requesting administrator. When `writable` is `false`, the review step shows the read-only _Order confirmation e-mails (combined)_ row with the permission an administrator needs to start the merge. Next and Merge stay enabled: the start's `403 FIELD_WRITE_FORBIDDEN` remains the control, and its refusal lands on the same row as before.
- 56c9c78: The JSDoc of `PersonalOrganizationProvisionApi.assertMembershipAllowedWithin` and `organizationWithin`, and the conversion to a company's comment, now point to where `customer_accounts` states the order it takes these locks in (issue #2211). Comments only.
- fd8aede: `PersonalOrganizationProvisionApi.findRoleWithin` now reads the role from the database on every call (`refresh: true`), never from the caller's unit of work (issue #2234). `customer_accounts` reads a role again after waiting on its Organization, and must see a role deletion that committed meanwhile. The signature is unchanged.

  The JSDoc of `organization_role.delete` now points to the lock order it relies on, stated on `customer_accounts`' `lockSubjectAndAdministrators`. Comment only.

- 67727e7: The invitation acceptance passes the module's caller grant for `customer_account.create`
  (`buyerSelfServiceCalls` in the manifest, issue #2207) as the port option instead of
  `buyerSelfService: true` on the input, and runs as before. `InvitationService` takes the grant as a
  required `buyerSelfService` dep, and `OrganizationBuyerSelfServiceGrants` carries
  `invitationAccountCreate`.
- aa2ce81: The storefront business registration, `organization.register`, and its join path,
  `organization.join_request.create`, carry the module's buyer-self-service grants
  (`ctx.buyerSelfServiceGrant`, issue #2172) instead of `buyerSelfService: true`, so a deployment's
  tightened field rule still does not refuse the registering buyer. `makeRegisterOrganizationCommand`
  and `makeRegistrationJoinRequestCommand` take the grant in their deps, and `RegistrationService` and
  the plugin's `OrganizationsModuleOptions` take `buyerSelfServiceGrants`.
- 01c8a0b: The retention sweep's scrub of a personal organization, `organization.anonymized`, carries the
  module's erasure grant (`ctx.erasureGrant`, issue #2171), so it still passes a deployment's
  catch-all `admit` after the Command Bus started refusing an erasure without its grant.
  `makeAnonymizePersonalOrganizationCommand` takes an optional `erasure`, and
  `PersonalOrganizationService` an optional sixth constructor argument, the grant.
- 87c2b36: The join request's text erasure (`organization.join_request.erase_texts`) is reconciled daily
  (issue #2242). The `customer_account.anonymized.v1` subscriber runs it once. A run that an exact
  `admit` (a legal hold) refused, one that failed, or an account anonymised while `organizations` was
  switched off used to leave the note, the typed company name and the rejection reason in place for
  good. A second job scheduler on the join-request expiry queue now walks every account that still
  holds a text once a day and erases those of anonymised accounts with the module's erasure grant.
  An account whose erasure is refused or fails is skipped and the walk goes on, so one such account
  cannot hold back the rest; the pass ends with one `warn` giving the number of skipped accounts and
  the first five ids, and the next day's pass retries them.
  `JoinRequestService.reconcileErasuresInScope` is new, the service's `accounts` dependency now
  needs `findByIds`, and the service takes a required `log` (`warn`).
- 8b82f19: `organization.join_request.erase_texts` is a declared erasure (manifest `erasureActions`,
  `specs/189-command-middleware/` T102) and carries the module's erasure grant, so erasing the free
  texts of an anonymised account's join requests passes a deployment's catch-all or prefix `admit`,
  which refused it before. It runs as the root Command of the `customer_account.anonymized.v1`
  subscriber, not as a child of the anonymisation. Only an `admit` that names the action exactly can
  hold it. `makeEraseJoinRequestTextsCommand` takes a required `erasure`, and `JoinRequestService` a
  required `erasure` grant.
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
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

- d6ef074: **`organizationCommandPort` — every server-side write on an Organization** (issue #1821, `specs/186-aggregate-ports/` US1). Another module, an overlay or an integration worker creates, updates, places in the tree, approves, rejects, blocks, unblocks and deletes an Organization, sets its custom-field values, sales channels, allow-lists, credit-inheritance mode and sales representatives through the published port, with the ambient actor (the system actor under `withSystemScope`) and an optional `source` code recorded in the audit entry. Each method runs the Command its admin endpoint runs, with the same refusals; `create` and `setSalesChannels` answer an unknown sales channel `422 UNKNOWN_SALES_CHANNEL` as `organizationWritePort.create` always has. `organizationWritePort` and `organizationCustomFieldWritePort` are deprecated and delegate to it, writing the same entries as before.

  The allow-list writes (`organization.allow_lists_replace`, `organization.allow_list_patch`) and the sales-representative assignment (`organization.sales_rep_assign`, `organization.sales_rep_unassign`) are now Commands: the change and its audit entry commit together, command hooks can see them, and the action strings and audit state are unchanged. Assigning a representative already assigned records nothing, as before. Two changes on the published `organizationSalesRepScopePort.assign`: called without `assignedByAdminUserId` it now records the ambient administrator (it recorded `null`), and an unknown Organization is now refused `404` instead of failing in the database. The allow-list and sales-representative endpoints keep their requests, responses and audit entries.

  Replacing an Organization's sales channels (`PUT /api/v1/admin/organizations/:id/sales-channels`, `organizationCommandPort.setSalesChannels`) is now the Command `organization.sales_channels.set`. Besides the one `sales_channel.membership.changed` entry per channel added or removed, which are kept and now commit in the same transaction, it records one `organization` entry with the channel ids before and after; the same set again still records nothing. The endpoint's request, status codes and response are unchanged; the extra `organization` audit entry is the one change it makes.

  The customer's approval and rejection e-mails are now sent by this module's subscriber of `organization.status_changed.v1`, after the change commits, so they also go out when an approval runs inside another Command. The event gains `notifyCustomer: boolean` (`false` for a rejection with `notifyCustomerEmail: false`, and for a block or unblock).

  For code that builds the services by hand: `OrganizationRestrictionService` and `SalesRepAssignmentService` take the Command Bus as their second constructor argument, in place of the audit port; `OrganizationWriteService` takes `{ commands, lookup }` and `OrganizationCustomFieldWriteService` the aggregate port; `OrganizationModerationService.approve` / `reject` / `block` / `unblock` take `expectedVersion` as optional, and no longer send the notice themselves — subscribe `notifyStatusChanged` to the event to send it.

- 4f23016: Approving, rejecting, blocking and unblocking an Organization are now Commands (issue #1821,
  `specs/186-aggregate-ports/` T026): `organization.approved`, `organization.rejected`,
  `organization.blocked` and `organization.unblocked`, the same action strings as before. The status
  change and its audit entry now commit in one transaction. Before, the entry was written after the
  commit, and a failed audit write left a transition nobody had recorded. The entry's actor is the
  ambient one: the administrator of the request, or the `system` actor for the approval that `auto`
  moderation makes on registration. `organization.status_changed.v1` is dispatched once, on commit.
  The customer e-mail is still sent after the commit, best effort. The HTTP API, the refusals
  (`404`, `409 VERSION_CONFLICT` with `currentVersion`, `422 ORGANIZATION_STATUS_INVALID`) and the
  audit state are unchanged.

  `OrganizationModerationService` changes for code that builds it by hand. Its second constructor
  argument is now the Command Bus (`Pick<CommandBus, 'run'>`), in place of the audit port and the
  event bus. `ApproveOptions`, `RejectOptions`, `BlockOptions` and `UnblockOptions` no longer take
  `actorAdminUserId` or `requestId`; the bus takes both from the ambient scope. A caller outside a
  request runs the service under `withSystemScope`, or the bus refuses to run. The three moderation
  error classes now live in `organization-moderation-errors.ts`, and the service module still
  re-exports them.

- 76b51f4: `OrganizationDetailsPort.findById`, `findByIds`, `searchByName` and `findByTaxId` accept a trailing `options?: EntityExtensionReadOptions` (`findByTaxId` merges it with `includeDeleted`) and return `WithEntityExtensions<OrganizationRecord>` (`specs/187-side-table-extensions/` B1, FR-058). `include: ['extensions.<moduleId>']` attaches that module's side-table values for `organizations.Organization` through the platform's `entityExtensionReads`, on the port's own entity manager. Additive: without `include` every method answers exactly what it answered before.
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

- 3086641: The Organization merge in the Admin UI (issue #1907, `specs/192-organization-merge/`), under
  `organizations:merge`.

  - **Merge flow.** _More → Merge a duplicate into this organization…_ on a company organization's
    page opens three steps: choose the duplicate (company organizations you reach), review the
    preview — every refusal in words, a _Merging is not available yet_ notice naming the modules
    while a start would be refused with `RECORD_MERGE_PARTICIPATION_INCOMPLETE`, the records that
    would move per module, conflicts and warnings, a choice per differing value — then confirm
    with an explicit _cannot be undone_ tick and start.
  - **New screens:** `/organizations/merge` (the flow from ⌘K, choosing the organization to keep
    first), `/organizations/merges` (merges, _needs attention_ first, with **Resume**) and
    `/organizations/merges/:mergeId` (progress by phase and step, **Resume**, and **Cancel** before
    any record moved).
  - **Palette actions** `merge-organizations` and `open-record-merges`, both under
    `organizations:merge`.
  - An archived (merged) organization's page is read-only and says _Merged into … on … by …_,
    linking to the organization that stays; a running merge shows a notice on both organizations'
    pages, and the survivor lists _Merged organizations_ on its Overview tab.
  - **Bell entries:** when a merge needs attention, every active holder of `organizations:merge`
    who reaches both organizations is notified; when it completes, the administrator who started
    it. Nothing is recorded while `admin_notifications` is off.
  - The merge routes now answer each merge with `survivorName`, `loserName` and `actorName` beside
    the ids (`OrganizationMergeView`).
  - New page in the module's docs: _Merging duplicate organizations_ (English and Polish).

- 9c4ffea: Organizations can be merged (issue #1907, `specs/192-organization-merge/`): this module hosts the
  `organization` record type in the platform's merge mechanism.

  - New admin routes under the new permission `organizations:merge` (not granted to the predefined
    sales-representative role): `POST /api/v1/admin/organizations/:id/merge-preview`,
    `POST /api/v1/admin/organizations/:id/merges`, `GET /api/v1/admin/organization-merges`,
    `GET /api/v1/admin/organization-merges/:mergeId`, and `…/:mergeId/resume` and `…/:mergeId/cancel`.
    The actor must reach both Organizations.
  - New audited, irreversible Commands `organization.merge.start` (hookable), `.cancel`, `.resume`,
    `.structure` and `.finalize`; every entry carries the merge id, and field choices are recorded as
    codes only.
  - `organizationDetailsPort` gains `previewMerge`, `resolveMerged` and `getMerge`.
  - A merged Organization is archived (soft-deleted, with `merged_into_organization_id`, `merged_at`
    and `merge_id`); its detail still answers with the survivor's id, and a write naming it is
    refused with `409 ORGANIZATION_MERGED`. A migration adds the columns and relaxes the company
    tax-ID presence check for merged rows only.
  - `organization.merged.v1` is published once per merge and offered as a webhook event type.
  - An Organization merged into the loser earlier is re-pointed to the survivor at finalize, so a
    pointer is never more than one hop. The conversion to a company asks the freeze before it writes
    its roles.
  - Until every module holding an Organization reference declares its participation, a start is
    refused with `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`; the preview works.

- 8b80bd6: **Organizations is the first adopter of admin form extensions** (`specs/193-admin-form-extensions/` WP-E1, FR-013, FR-080, FR-081).

  - The manifest declares `fieldSets: [ORGANIZATION_FIELD_SET]` and `adminForms` (`organization.create`, `organization.edit`). The backend registers the field set's writers with `ctx.fieldSets`: `organization.create`, `organization.register`, `organization.admin_patch`, `organization.set_custom_field_values` and `organization.convert_to_company`. The conversion's hook data now carries the converted Organization (`organization`), from which the check projects its name, address and VAT status, so a deployment may tighten `name` and the rule binds a conversion too. A deployment's tightened field rule therefore binds the admin form, the admin API, the integration port and a worker alike. `organization.update` (the integration port's `update`) also registers, as a rule-check-only writer: it now supplies hook data, it stays non-hookable, and a hook registered on it is refused at composition.
  - `POST /api/v1/admin/organizations` and `PATCH /api/v1/admin/organizations/:id` accept `extensions`, per module id, and hand it to `organization.create` and `organization.admin_patch` unchanged. A hook module on the action receives its own slice inside the one transaction. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Without `extensions` both routes behave as before.
  - _New organization_ and the Organization page render their fields through the admin kit's declared form. A module may add a slot field at an anchor, and the field's value is saved in the host's one request. The page reads it back on `?extensions=`, asking only for the modules whose slots it renders. Effective overrides (label, help, placeholder, position, hidden, read-only) apply. With no slot and no override, both screens are unchanged.
  - `organization.register` declares `buyerSelfService: true`, and the manifest lists it in `buyerSelfServiceActions` (D-300.10). A storefront self-registration, which runs as the anonymous system actor, is not bound by a deployment's tightened rule (D-300.3). An operator's create is. The invitation acceptance asks the account owner to create the invitee as a buyer's write.

- f182877: **The merge and personal-organisation provisioning are held to a deployment's field rules** (`specs/193-admin-form-extensions/` D-300.28, D-300.31).

  - `organization.merge.start` is a writer of the organization field set. A chosen value that breaks a tightened rule is refused at start with `422 FIELD_RULE_VIOLATION`. A changed field whose `writePermission` the admin lacks is refused with `403 FIELD_WRITE_FORBIDDEN`. In both cases `details[].path` names the field and nothing is recorded, frozen or enqueued. The order-confirmation e-mail union is held like any changed field. A system actor is held to validation only. The start's hook data carries the outcome (`survivor`), computed by the same function the finalize applies.
  - `organization.merge.finalize` is a rule-check-only writer (validation only, in the merge runner's system scope), the backstop for a rule deployed mid-merge. Such a refusal is a new cause of _needs attention_, and resume completes the merge once the rule admits the value.
  - The merge screen marks a refused value on its choice row with the rule's message, or that the admin may not change the field, and offers _Keep the survivor's value_. A refused e-mail union is shown on a read-only _Order confirmation e-mails (combined)_ row with its remedy. After a refused start, focus moves to the refusal's summary. _Keep the survivor's value_ leaves focus on the value it chose. A permission is named by its label. A refused union says on screen that nothing there fixes it. A refusal that names no row the screen shows is reported where the start failed. The new strings are in `en` and `pl`.
  - Every provisioning path runs one Command, `organization.personal.provision`, a rule-check-only `create` writer. It writes `name`, `status`, `vatStatus`, `registeredAddress` and `taxId`, and reports only the derived `name` as chosen, so `writePermission` never refuses the fixed `vat_exempt`. It runs as the caller's child Command in the standalone registration and the federated sign-in, and as a root Command on the repair (`personalOrganizationPort.ensureForCustomerAccount`) and the detach-to-personal. Those two record one names-only entry each.

  **Breaking change** for a consumer of `@endora-commerce/mod-organizations/ports`: `PersonalOrganizationProvisionApi.provisionFor(em, input)` is now `provisionFor({ em, run }, input)`. `run` is the caller Command's `ctx.run`, through which the provisioning runs as its child, on its transaction. Old: `await port.provisionFor(em, input)` inside your Command's `run`. New: `await port.provisionFor({ em, run }, input)` with the `em` and `run` of your `CommandContext`. `customer_accounts` is the one caller in this repository. `PersonalOrganizationService` takes the command bus as an optional fifth constructor argument; the repair and the detach refuse without it. `PersonalOrganizationService.provisionFor(em, input)`, which ran the write off the bus, with no rule check and no audit, is removed (D-300.34); `provisionCommand` is the one way in.

  A re-found personal organisation is not held as if it were created. The repair and the detach look the account's personal organisation up before they run `organization.personal.provision`, and answer an existing one without running it. The Command's own look-up remains as the race guard, held to the row's stored values. Without this, a tightened `required` that the seal admits (for example on `vatStatus`) refused the detach of an account that already had one. The Command's object is now the organisation it creates, whose id it chooses, rather than the account.

- c18ca59: **The member profile edit carries `extensions`** (`specs/193-admin-form-extensions/` WP-E3, FR-013). `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` accepts `extensions`, per module id, and hands it to `customer_account.update_profile` unchanged. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Without `extensions` the route behaves as before.

  **The member create carries `extensions` too** (D-300.57 as amended, T139). `POST /api/v1/admin/organizations/:id/members` runs `customer_account.create`, a writer of the `customer_account` field set, and now accepts `extensions`, per module id, handed to that Command unchanged. A key no present hook module claims is answered `422 COMMAND_EXTENSION_UNCLAIMED` and nobody is created. Without `extensions` the route behaves as before.

### Patch Changes

- e8cfcf6: The operator's member panel (`/api/v1/admin/organizations/:id/members…` — create, role, roll-up, profile, removal and the recover-admin-access promotion) now writes through `customer_accounts`' `customerAccountCommandPort` (issue #1822, `specs/186-aggregate-ports/`), the port a server-side caller uses. Requests, responses and audit entries are unchanged. The module's options gain `customerAccountCommandPort`, and the admin routes' deps take it in place of `customerAccountWrite`, `customerAccountRoles` and `roleService`.
- 7c3bcf5: Verifying the first user's e-mail address no longer activates the Organization (issue #1893). It used to set the status to `active` whatever `organizations.moderation.mode` said and whatever the current status was, so under `manual` moderation a self-registered organization could trade before an operator approved it, and a click within the token's 48 hours revived an organization the operator had rejected or blocked. The verification now stamps the account and consumes the token only; moderation is the status's one writer, so `auto` still approves on registration and `manual` waits for the operator. The `organization.email_verified` audit entry no longer records a status change: its `stateAfter` carries the `customerAccountId` alone.
- af719ba: **`Migration20261125T082019OrganizationsMergePointer` rolls back on a database that holds a merged organization** (issue #2014). Its `down()` restored `organizations_tax_id_presence` (`is_personal = (tax_id is null)`) and failed with a check violation once a merge had moved the loser's tax ID to the survivor. `down()` now gives each such archived loser a placeholder tax ID first (its own id without dashes, upper-cased) and then restores the rule, validated. The survivor keeps the tax ID it took, and the loser stays archived. Running `up()` again after the rollback succeeds.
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
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 19885e5: Issue #1338: two operator writes on the organization screens now run as Commands on the Command Bus, so each write and its audit entry commit together. Before, the audit entry was written after the change was saved, and a failure in between left a change with no audit entry.

  - Deleting an organization (`DELETE /api/v1/admin/organizations/:id`) runs the `organization.delete` Command. The response, the `404` and the `409 has_children` refusal are unchanged, and so is the entry: the status, VAT status, whether it is personal, the parent by id and the version.
  - Turning a member's roll-up on or off (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup`) runs the `customer_account.set_subtree_rollup` Command of `customer_accounts`, which records the flag before and after and names the operator. Each toggle now writes this one entry. The second, hand-written `customer_account.admin_rollup_change` entry is no longer recorded. If you filter the audit log on `customer_account.admin_rollup_change`, filter on `customer_account.set_subtree_rollup` instead. Older entries keep their action.

- c15eb60: The admin list page pattern (issue #1439, UX audit DS-05) and a pager on the Customers,
  Organizations and Carts lists (issue #1473, SALES-08).

  `@endora-commerce/admin-kit/components` exports `ListPage` (with `ListPageProps` and
  `ListPageLoad`) — the `PageHeader` with its one "New …" action, a toolbar row that is not a card,
  the count in a live region, one results card with loading, error-with-retry and ready states, and
  the `PaginationFooter` under it — and `useListPagination({ scope, maxPageSize })` with the pure
  helpers `pageSizesUpTo`, `fitPageSize` and `lastPageIndex`. The hook keeps the admin's remembered
  page size per list, offers only the sizes the endpoint serves, and moves back to the last page
  that exists when a response reports a smaller total. It reads the page-size preference, so it
  needs `AuthProvider` above it. The `core` bundle gains `common.list.loadError`. The pattern is
  documented in the kit README under "List pages".

  `GET /api/v1/admin/organizations` accepts `page` (one-based, default 1) and `pageSize` (1–200;
  `limit` when omitted) and answers `meta: { page, pageSize, total }` beside `pagination`, whose
  `hasMore` now says whether a later page exists. `@endora-commerce/contracts` adds
  `adminOrganizationListPageQuerySchema` and the `meta` member of
  `adminOrganizationListResponseSchema`. A caller that names neither parameter keeps its one
  `limit`-sized first page, now ordered by `createdAt` and then `id`, so a page boundary never
  repeats or skips a row.

  The Customers, Organizations and Carts admin lists page through every row, open a record from its
  name instead of an "Open" button in each row, tell "none yet" from "none match — Clear filters",
  and offer a retry when the list fails to load. The Customers organization filter is the searchable
  `OrganizationPicker` instead of a list of the first 50 organizations, and resetting two-step
  verification for an organization asks first.

- 074f500: Admin zone contributions now choose a tab or a sidebar by naming the zone for that place (issues #1452 and #1526). Four zones are new: `organization.detail.sales` is the body of the organization's Sales tab, after the sales representatives, and carries `{ organizationId }` with no save session; `order.detail.sidebar`, `quote_request.detail.sidebar` and `opportunity.detail.sidebar` are sidebar cards, and each contribution is a section of the card. The order and quote request screens draw their sidebar only while something fills it. The organization's Sales tab is shown to someone who may assign sales representatives or who sees one of its panels. CRM opportunities and projects moved from the organization's Commerce tab to its Sales tab. The linked opportunity, the project and the tasks moved from the end of the order, quote request and opportunity screens into their sidebars. No zone was removed or renamed: contributions to the `.detail.after` zones keep working unchanged.
- 90320fd: **Breaking:** `PATCH /api/v1/admin/organizations/:id` no longer accepts `status` (issue #1468). A body that carries it is refused with `400 VALIDATION_ERROR` at `status`, and nothing else in that body is written. To change an organization's status, call the moderation endpoints instead: `POST /api/v1/admin/organizations/:id/approve`, `…/reject`, `…/block` or `…/unblock`. They are the only path that checks the allowed transitions, records `approvedAt` / `blockedAt` / `blockedReason`, emits `organization.status_changed.v1` and sends the customer e-mail.

  - Old: `PATCH /api/v1/admin/organizations/:id` with `{ "status": "blocked" }`.
  - New: `POST /api/v1/admin/organizations/:id/block` with `{ "expectedVersion": <version>, "reason": "…" }`.

  In `@endora-commerce/contracts`, `adminPatchOrganizationRequestSchema` refuses `status` with the message in the new `ADMIN_PATCH_ORGANIZATION_STATUS_REFUSAL` export. `vatStatus` is still accepted.

  On the organization screen, the status and VAT status selects are gone, and the page's Save no longer counts or sends either field:

  - The **Moderation** section is the only place the status is shown and changed. Its actions are offered only to operators who hold `customers:manage`.
  - The VAT status is shown in the header. It is changed by the new **Change VAT status…** dialog. The dialog needs `customers:manage`, applies immediately and is audited as `organization.admin_patch`.
  - The remaining section is titled **Contact & notifications**.

  `ModerationActionsPanel` takes a required `canModerate` prop. In the core catalogue, `organizations.detail.accountStatus` and `organizations.detail.statusCard` are removed and `organizations.detail.notificationsCard` is added. A deployment that overrides the removed keys must drop them.

- 4e7afbf: `organization.status_changed.v1` now also carries `previousStatus` and `reason` (issue #1620). `previousStatus` is the status the Organization left. `reason` is the operator's reason for a rejection or a block, and `null` for an approval, an unblock or a block without a reason. Before, a subscriber reacting to a rejection could not read why it happened or which status the Organization had before. The existing fields are unchanged, so subscribers that do not read the new ones need no change.
- 27b977d: Four refusals of `organizations` have error codes of their own instead of `VALIDATION_FAILED`,
  and a sentence in English and Polish filled from `details` (issue #629, part of #86). **Breaking
  change: a client that matches on `VALIDATION_FAILED` for these refusals now receives the new
  code.** Match on the code below, and show the envelope's `message` rather than matching on its
  text. The status stays `422` everywhere.

  | Route                                                                                                            | Was                                                                                                       | Is                                          | `details`                                                                                                                   |
  | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
  | `POST /api/v1/admin/organizations/:id/members` (personal organization)                                           | `VALIDATION_FAILED`, `A personal (individual) organization cannot have additional members.`               | `ORGANIZATION_PERSONAL`, token `add_member` | `organizationId`, `organizationName`                                                                                        |
  | `POST /api/v1/organizations/mine/invitations` (personal organization)                                            | `VALIDATION_FAILED`, `A personal (individual) account cannot invite members.`                             | `ORGANIZATION_PERSONAL`, token `invite`     | `organizationId`                                                                                                            |
  | `POST /api/v1/admin/organizations/:id/sales-reps` (personal organization)                                        | `VALIDATION_FAILED`, `A sales representative cannot be assigned to a personal (individual) organization.` | `ORGANIZATION_PERSONAL`, token `sales_rep`  | `organizationId`, `organizationName`                                                                                        |
  | `POST /api/v1/admin/organizations/:id/approve`, `/reject`, `/block`, `/unblock` (organization in another status) | `VALIDATION_FAILED`, `Organization is in status '…', cannot perform an action that requires '…'.`         | `ORGANIZATION_STATUS_INVALID`               | `currentStatus`, `requiredStatus` (unchanged), plus `currentStatusLabel` and `requiredStatusLabel` in the reader's language |

  An unknown sales channel id on the admin create stays `VALIDATION_FAILED`. `ORGANIZATION_PERSONAL`
  and `ORGANIZATION_STATUS_INVALID` are new members of `ERROR_CODES` in `@endora-commerce/contracts`,
  declared by the `organizations` manifest. No setting, permission or migration changes.

- bfab5bd: **Breaking:** `GET /api/v1/admin/quote-requests` now answers one page instead of every quote request. The server applies `assignmentScope`, `organizationId`, `status`, `q` (a fragment of the business id, the organization name or the customer's name, or a whole id), `sort` (`updatedAt:desc` by default, `updatedAt:asc`, `total:desc`, `total:asc`) and the page (`page`, default 1; `pageSize`, default 25, at most 200). The `pagination` block is now true for the response: it adds `page`, `pageSize` and `total`, and `limit` and `hasMore` describe the page returned (`nextCursor` stays `null`; ask for the next `page`). An invalid `pageSize`, `page`, `sort`, `assignmentScope` or `organizationId` is refused with 400.

  To migrate, a client that read the whole list from one call must page through it with `page` and `pageSize`, or read `pagination.total` when it only needs the count. The contracts publish the query and the envelope as `adminQuoteRequestListQuerySchema` and `adminQuoteRequestListResponseSchema`.

  `SalesRepAssignmentPort` gains `listOrganizationIdsWithAssignments()`; an implementation of the port outside this repository must add it. The admin Quote Requests list now asks the server for each page, filter and sort, and offers a lowest-total sort. The home page's pending-quotes tile and the project link picker read the paged list.

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- 2c67b8b: The organization detail screen no longer shows raw catalogue keys or raw codes (issues #1321 and #1322). The order confirmation e-mail field and its hint now have English and Polish text. The account status and VAT status options show translated labels, and so do the status filter and the VAT column of the Organizations list.

  The VAT status labels moved from `convertToCompany.vatStatus.<code>` to `vatStatus.<code>` in the module's bundle, beside the new `status.<code>` labels. A deployment that overrides the old keys must rename them.

- b2ae377: A customer who asks for a password reset on the storefront now receives the reset e-mail (issue #1371). The request minted a reset token and answered 202, but nothing mailed the link, so a customer who forgot the password could not get back into the account. The link opens `/password-reset/confirm` on the storefront of the request's sales channel (its `sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`), under the prefix of the channel language the request resolved to, and the e-mail is written in that language.

  The message is a new transactional e-mail, `customer_password_reset`, with English and Polish default content, editable under **Transactional emails** like every other customer e-mail. It cannot be switched off, because it is how the customer gets back into the account. A plain English message is sent when no template definition exists. The answer stays 202 whether or not an account has the address, and the e-mail is sent after the answer rather than before it, so the response time does not depend on the mail transport. The request throttle is unchanged.

- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

- 932821f: Editor panels render as sections of the card they sit in, not as cards inside it (issue #1437, UX audit DS-03).

  New in `@endora-commerce/admin-kit/ui`: `EditorSection`, a heading (`h2` by default, `as` like `CardTitle`), an optional one-line `description`, an `action`, and a rule between consecutive sections. It has a `chrome` prop: `'section'` (the default) or `'card'` for a section that stands alone on a page. Also new: `EditorSectionChromeProvider`, `useEditorSectionChrome`, and the types `EditorSectionChrome`, `EditorSectionHeading`, `EditorSectionProps` and `EditorSectionChromeProviderProps`. `Section` now renders through `EditorSection` without the divider; it looks and reads as before.

  **Breaking visual change for modules (0.x, so released as a minor):**

  - `CustomFieldValuesPanel` no longer draws its own `Card`. It renders as a section of the host's card. A panel mounted on its own, between cards, must pass `chrome="card"` to keep its card: `<CustomFieldValuesPanel chrome="card" … />`. It also takes `titleAs` (`'h3'` inside a titled card).
  - `RecordHistory` and `CommentThread` list their entries as rows divided by a rule instead of a bordered box per entry. Both take `chrome="card"` to draw a titled card around themselves.
  - `<AdminZone>` takes `chrome`. A contribution built on `EditorSection` renders as a section by default, and as a card of its own under `<AdminZone … chrome="card" />`. Use that prop for a zone mounted at page level. A contribution that draws its own `Card` is unchanged.

  The CRM, Projects, Tasks, quote-request and quick-order panels contributed to the order, quote-request, opportunity, task, organization and customer screens are now built on `EditorSection`. Those screens mount their zones with `chrome="card"`, so the panels look as they did. The custom-field panels on the customer, organization, order-create, quote-request-create, opportunity-create, project-create and task screens keep their card. Project stages, template stages and project-create members are listed as divided rows.

- ced3b46: More admin screens follow the DS-03 rule that a frame inside a card is a defect unless it is a field (issue #1437, UX audit 2026-11-17).

  - **Form builder** (`forms`): the _Settings_ and _Notifications_ tabs and the field inspector are built on the kit's `EditorSection`, which draws the rule between groups, in place of a `Separator` between them. A notification channel list, an address field's parts and the published versions are rows divided by a rule, not a bordered box each; a form with no published version says so with the kit's empty state.
  - **Account security** (`mfa`): with two-step verification on, the card holds two titled sections, _Recovery codes_ first and _Switch off two-step verification_ last, so the destructive form sits away from the routine one.
  - **Asset detail** (`assets_library`): the drawer is one card of titled sections — _Links_, _Details_, _File_ (with the previous version inside it) and _Referenced by_ — in place of blocks fenced off by hand-drawn rules.
  - **Order statuses** (`orders`): the new-status form is a titled section (_New status_) of the statuses card, and every field on the page is the kit's `Input` / `Checkbox`.
  - **Tax ID scope** (`organizations`): each scope option is drawn as a choice field — the chosen one marked, keyboard focus ringed.
  - **Page builder section presets** (`cms`): the presets list in the block drawer has no box around it; one rule sets it off from the blocks below.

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

- e9af4f0: The bulk order-status dialog, the order-status delete confirmation, the quote-request cancel dialog, the organization moderation reason dialog and the credential configuration preview are the kit's `ModalDialog` / `ConfirmDialog` instead of hand-drawn overlays (issue #1474, SALES-09; #1444): each is named by its title, holds focus and returns it to the control that opened it, and closes on Escape. The bulk status dialog opens with no status chosen each time and announces a failure inside the dialog; the cancel dialog keeps a typed reason on a stray click on the scrim and shows a refused cancellation inside the dialog; the moderation reason field has a visible label, is marked required for a rejection, and a refusal is announced inside the dialog; the delete confirmation opens on _Cancel_; the credential preview's button reads _Close_.
- 87fb9c3: On the Settings screen a boolean setting is a switch instead of a `true` / `false` list, and an enum setting's options read as labels in English and Polish instead of machine codes (issue #1479). The switch changes the draft like every other field; the page's one Save still writes it. The default and global values under a field read as "On" / "Off" and as option labels too.

  A module labels its enum setting's options in its own bundle, under `settingLabels.<setting code>.options.<option value>`; an option without a label is shown as its value. Every enum setting shipped in the platform now has those labels, except `seo.default_robots`, whose directive pairs are the vocabulary.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- 7329865: The order, invoice, quote request, organization and customer detail screens and the promotion editor no longer replace the whole page with "Loading…" when they re-read their record after an action (issue #1496, UX audit SALES-06). The first load shows a skeleton of the page; a status change, a payment change, a custom-field save, an approve or cancel, a regenerated PDF or a member change keeps the page, its open tab, the scroll position and the focus on screen and marks the content `aria-busy` while it re-reads. A first load that fails now shows its error and a Retry button instead of "not found", and the promotion editor no longer shows an empty form over a promotion it could not read. On the organization screen a member change refused as stale now keeps its explanation on screen after the re-read. New string: `orderDetail.errors.load` (en, pl).
- 2040ae9: Action results beside the control that caused them, and at most one banner above a detail screen (issue #1499, UX audit SALES-17; owner decision DEC-12 a).

  - `@endora-commerce/admin-kit/components`: `DetailHeaderActions` takes `status` — normally `useInlineStatus().props` — and mounts an always-present polite `InlineStatus` before the header's buttons, so the last header action's result is said there. Given `status`, the group renders even when the record has no action left. `@endora-commerce/admin-kit/ui`: `InlineStatus` gains a `warning` tone (icon and warning colour) for a result that went through only in part.
  - `@endora-commerce/mod-quote-requests`: the quote-request detail no longer stacks up to six banners. Approve, Cancel, the customer's basket, the PDF outcome and a copied number are said beside the header's buttons; a stored revision in the Modify save bar. The cancellation reason leads the header's meta line. Above the tabs there is at most one banner: an error, else the lapsed deadline with its remedy, else the unsaved draft — the last only away from the Modify tab, where the save bar already says "Unsaved changes".
  - `@endora-commerce/mod-orders`: Issue invoice (a warning when the e-mail was not sent), Reorder, Clone to quote and a copied order number are said beside the header's buttons. A status or payment-status change adds no banner: the control announces it and its badge shows it.
  - `@endora-commerce/mod-organizations`: "Saved" and the results of the header's dialogs are said beside the header's buttons, a member write right above the Members section.
  - `@endora-commerce/mod-i18n`: `core`'s `rfq.detail.validity.lapsed.remedyEditable` and `remedyLocked` shortened to one sentence; `orderDetail.messages.orderMoved` and `orderDetail.messages.paymentMoved` removed.

- 45fd8dc: More admin screens show an action's result beside the control that caused it, not as a success banner (issue #1499, UX audit SALES-17; owner decision DEC-12 a). Each result is an `InlineStatus`, a polite status region that is mounted before it has any text, so screen readers announce it. Errors are still a banner, and an error clears the result.

  - Organization detail, moderation: "Organization approved", "blocked" and the other transitions appear beside the moderation buttons.
  - Organization detail, hierarchy: "Organization parent updated" appears under the parent picker.
  - Organization detail, VAT validation: the outcome appears beside "Validate now". Only a validated identifier is shown as a success; format-only and deferred validations are a warning, a rejected identifier is shown in the error colour.
  - Organization detail, roles: a created, saved or deleted role is reported beside the Create role button in the tab's header. Opening the editor or a delete clears it.
  - CRM opportunity: coming back from creating an order or a quote request, the linking progress and its result appear beside the Create button that started it, instead of a banner under the section heading. A document that was created but not linked is a warning, with its link.
  - CMS brand settings: "Brand settings saved" and "The channel follows the global brand settings again" appear beside Save in the page header. The next edit, a channel switch or starting an override clears it.

- fc7f669: The six sales lists now have one shape (issue #1500, UX audit SALES-24). Each is the kit `ListPage` with the kit `ListToolbar`, so the toolbar is a named `search` landmark in a plain row, not a card. Below it is one results card that holds the bulk bar, the table and the pager. The kit `EmptyState` tells "nothing here yet" apart from "nothing matches these filters", and the second one offers _Clear filters_.

  - **Orders**: _New order_ is in the header for an operator holding `orders:write`. The toolbar, bulk-bar and results cards are now one card. While rows are selected, the bulk _Change status_ button is outline, so _New order_ stays the one filled primary. Each row has a menu with _Change status…_ and _Print invoice_ for that one order, plus _Open organization_. The pager offers only the page sizes the endpoint serves.
  - **Quote requests**: the hand-built toolbar, filter toggle and chips are replaced by the kit toolbar, so the advanced filters sit behind _More filters (n)_. Each row's menu has _Open organization_.
  - **Returns**: the four configuration links (workflow, reasons, return methods, clauses) are one _Settings_ menu next to _Export CSV_. The search is no longer listed as a chip. _Clear all filters_ empties the search too. When a case has an order, its row menu has _Open order_.
  - **Customers**, **Organizations**, **Carts**: these use the kit toolbar and the kit empty state. Each filter is named by its label, and its first option says what it is ("All statuses"). Customers and Carts rows have _Open organization_.

  Removed unused translation keys: `orders.open`, `orders.loading`, `orders.empty`, `rfq.list.open`, `rfq.list.loading`, `rfq.list.filter.toggle`, `rfq.list.filter.clearAll`, `returns.loading`, `returns.empty`, `returns.action.open`, `returns.filter.clearAll`, `organizations.filter.all` (core); `list.search.chip` (returns); `list.clearFilters` and `list.filter.all` (customers); `list.clearFilters` (organizations); `carts.clearFilters` and `carts.filter.all` (carts). The admin-kit README documents how the two compose.

- 204b98c: The organization detail screen is one card with tabs instead of sixteen stacked cards and five more from other modules (issue #1515, UX audit 2026-11-17 SALES-02).

  - **Overview**: moderation, registered address, hierarchy, custom fields. **Members & roles**: the members and the roles. **Commerce**: sales channels, order-confirmation e-mails, restrictions, fulfilment, the price books that apply, and every `organization.detail.after` panel. **Tax**: the tax ID and VAT status with _Change tax ID…_, _Change VAT status…_ or _Convert to company…_, then VAT validation. **Sales**: the sales representatives, offered only with `organizations:assign-sales-rep`. `?tab=` opens a tab. A tab holding unsaved changes says so, and switching tabs keeps them.
  - Every panel is a section of the tab's card, not a card of its own; `organization.detail.after` is mounted in the Commerce tab without `chrome="card"`, so its contributions render as sections. The related-payers panel is an `EditorSection` now, like the other contributions.
  - The header holds _Back_ and the page Save, the one primary. The tax corrections moved to the Tax tab, and their result is said beside them.
  - Moderation offers only the transitions the status allows (issue #1541, SALES-15): Approve and Reject while pending, Block while active, Unblock while blocked, none once rejected. The registry-divergence notice's link opens the Tax tab at the VAT validation.
  - The sales-representative remove button has an accessible name, and its result is said beside _Assign_ instead of an info banner.

- a02b5e6: The Organization detail screen's members are one _Members_ section (issue #1516).

  - `@endora-commerce/mod-organizations`: the _Invite member_ and _Direct add member_ cards are gone. The _Members_ section lists each member as a row with the member's role as a badge, and offers one **Add member** button. It opens a dialog that asks whether to send an invitation or create the account now. Only the second asks for the names, a temporary password and the member's `customer` custom fields. The form is checked when it is submitted, and each problem is shown at its field.
  - The bordered edit box above the members table is replaced by an **Edit** dialog. It holds the e-mail, the names and the role, and saves them together. The row no longer holds a role select that saved as soon as an option was picked. If the member was changed elsewhere, the dialog reloads the current values and says so.
  - **Remove** asks for confirmation first, and a refused removal is shown in that dialog. The last administrator can be neither removed nor demoted, and the reason is shown. Without `customers:manage` the list is read-only. A personal Organization offers no **Add member**.
  - The routes, their bodies, their permissions and their audit entries are unchanged. The new strings ship in the module's bundle under `members.*` (en, pl).
  - `@endora-commerce/mod-i18n` drops ten `organizations.detail.*` strings that nothing reads any more: `inviteCard`, `directAddCard`, `nameCol`, `actions`, `roleForLabel`, `twoFactor`, `twoFactorOn`, `verified`, `lastLogin` and `error.versionConflictMember`.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- b2c1723: The transactional e-mails list is easier to scan (issue #1536). Each e-mail is switched on and off with a switch instead of a filled "Switch on" button, and the switch says when the change is still being saved. The Module column shows the module's name in the admin's language instead of its id, and the list can be filtered by module. The "Content" column says whether an e-mail uses the default content or is customized for all channels or per channel. While loading, the list shows a placeholder, and a failed load can be retried. In the e-mail editor, the header says where the content comes from in words, the scope list and the e-mail branding page name sales channels by their names, and the Save button reads "Saving…" while a save runs. Every module that sends a transactional e-mail now ships its name in English and Polish.
- ab0ad24: **Credit limits on the Organization screen** (UX audit SALES-19, issue #1544). `credit_limits` contributes a read-only _Credit limit_ summary to `organization.detail.after`, the Organization screen's Commerce tab: the granted, reserved and available amounts and the number of active reservations, or a note that no limit is granted. When reservations exceed the limit it says by how much. Its one link, _Adjust limit_ or _Grant credit limit_, opens the Credit limits screen with that organization's dialog already open (`/credit-limits?organizationId=<id>`); closing the dialog drops the parameter. The panel needs `credit_limits:manage` and is absent while the module is off. `organizations` only updates a comment that lists the zone's contributors.
- 306a659: The back link above an admin page title now names the screen it leads to, in the words that screen uses for its own title — _Organizations_, _Price books_, _CMS pages_ — instead of _Back to organizations_, _All warehouses_, _Back to list_ or a bare _Back_ (follow-up of issue #1549). A generic _Back_ remains only where a screen was opened from somewhere else and leads back there. The rule is described under `PageHeader` in the admin-kit README.

  The back-only translation keys these screens no longer read are removed: `categoryEditor.backToTree` and `postEditor.backToList` (blog), `bulkOperations.detail.back` and `categoryContent.action.back` (catalog), `common.back` (cms, megamenu), `detail.backToList` (comparisons), `entry.back` (forms), `priceBooks.common.backToList` (price lists), `detail.back` (returns), and `inventory.import.back`, `warehouses.editor.backToList`, `organizations.detail.back` and `rfqCreate.back` (core bundle). A deployment that overrides one of them overrides the destination screen's title key instead. `taxIdScope.back` (organizations) and `productContent.action.back` (catalog, now the fallback while the product name loads) keep their keys with new text; `runs.detail.feedFallback` (product feeds) is new.

- 7ea72af: The way back from a detail, create or settings screen is now always the page header's back link above the title (issue #1549). Organization, New organization, Tax ID scope, Change tax ID, Convert to company, Order statuses, Return, Form entry, Category content, Product content and Comparison drew it as an outline Back button among the header actions, an arrow link above the header, or a button at the bottom of the page. Order statuses now goes back to "Orders" rather than a bare "Back". A form entry that is missing or cannot be loaded shows a "Form entry" heading with the same back link. The admin-kit README names `PageHeader` `back` as the one pattern.
- bfc21d3: Shorter admin copy on the order, quote-request, organization, promotion, invoice and return screens (UX audit text-to-cut pass, issue #1567):

  - Removed lines that repeated what the screen already shows: the description on the invoices list, the line under the customer's price-negotiation override, the line above the default payment / delivery / address fields, and the description of the organization's Roles section.
  - Shortened to one line: the read-only note on price negotiation, the warehouse-precedence hint, the order-confirmation e-mails hint, the parent-organization hint, the empty sales-reps note, the sales-channel hints on order and quote-request creation, the saved-rule copy hint on promotions, and the pending-effects notice on an order.
  - Shortened notices: the "carrier not contacted" shipment notice and the "different refund method" warning on a return.

  Removed translation keys (EN and PL): `invoices.description`, `defaultPreferences.description` (core bundle), `negotiation.customer.description` (quote requests), `roles.tab.description` (organizations). A theme or overlay that overrode them can drop the override.

- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- 79d15cf: The Admin UI has one, light theme (issue #1810). `@endora-commerce/admin-kit/theme.css` no longer declares the `.dark { --background: … }` token block: nothing applied it, and applied by hand it was incomplete, with a light page under dark cards and unreadable outline buttons. An instance that set `.dark` on an element by itself now gets the light tokens; to restyle the admin, redeclare the `:root` tokens instead.

  The `dark:` utilities are gone too: `Badge`'s `success` and `warning` variants, the `ScopedField` "unsaved" badge, the shell's not-found notice, and the amber and emerald notices and icons in the admin screens of admin users, catalog bulk operations, the page-builder translate action and header actions, CRM propagation outcomes, custom-field carry drift, document-template item tables, tax-ID scope, product feeds and settings. Without a `dark` variant definition, Tailwind 4 compiles `dark:` to `@media (prefers-color-scheme: dark)`, so on an operating system set to dark these elements turned dark on a light page. They now render the same on every system.

- b3d4843: The buyer's session replies are described by their contract (issue #599, section 1):

  - `@endora-commerce/contracts` publishes `customerMeResponseSchema` / `CustomerMeResponse` for `GET /api/v1/me`: `data.customerAccount` (the account with its `preferredLanguage`), `data.organization` (`null` without one) and `data.impersonation` (`{ impersonatorAdminUserId }` while an administrator impersonates the buyer, else `null`). Its Organization, `customerMeOrganizationSchema`, declares the four keys the reply has always carried and `organizationSchema` does not: `legalName`, `version`, `canTransact` and `moderationMessage`.
  - `@endora-commerce/contracts` publishes `customerSignInResponseSchema` / `CustomerSignInResponse` for `POST /api/v1/auth/customer/login`: a `data` union on `status`, where `authenticated` carries the whole `customerAccount` and, when a guest basket was merged, `cartMerge`; `mfaRequired` carries `challengeId` and `mfaSetupRequired` carries `setupTicket`.
  - `customerLoginResponseSchema` / `CustomerLoginResponse` are deprecated: they declare no `status` and refuse the two second-step answers. Parse with `customerSignInResponseSchema` instead. They stay exported until the next breaking-change release.
  - `mod-organizations` builds both replies as the contract's types. Nothing on the wire changes.

- f74fe34: `carts`' `Migration20260611T140352CartsConsolidation` no longer adds or drops
  `organizations.requires_cart_approval` (issue #611). The column belongs to `organizations`, which
  already drops it in `Migration20261104T094535OrganizationsDropLegacyRoleColumns` and re-creates it
  in that migration's `down()`. The old migration keeps its class name, so a database that has
  already applied it does not change. A database migrated from empty now never has the column; its
  final schema is the same as before. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `carts`
  writing `organizations`.
- 0fbf186: `organizations` now creates `organizations.customer_group_id` and
  `organizations_customer_group_id_index` itself, in the new
  `Migration20261117T033143OrganizationsCustomerGroupColumn` (issue #611). Until now only
  `price_lists`' `Migration20260426T075235PriceListsPricingInit` created them, although the column
  belongs to `organizations`' `Organization` entity. That migration keeps its class name and no
  longer names `organizations` in `up()` or `down()`. The new migration uses `if not exists` with the
  same type and index name, so a database that has already applied the old migration does not change.
  `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `price_lists` writing `organizations`.
- 81fcc3f: `useConfirmDialog`'s `confirm` takes a new `returnFocusTo` option: an element, a ref, or a resolver that names where focus goes after a confirmed answer. A confirmed action that removes the control that asked it, such as a row's _Remove_, used to leave focus on `body` once the row was gone. The target is resolved once, when the dialog closes on a confirmed answer. On Cancel, or when it resolves to nothing, focus returns to the opener as before. The new `ConfirmFocusTarget` type is exported, and the controlled `ConfirmDialog` passes a `finalFocusRef` through to `ModalDialog`.

  Organization members: after a member is removed, focus moves to the next row's _Edit_, else to the previous row's, else to _Add member_.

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
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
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
- Updated dependencies [2d6d031]
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- 2ee4923: Publishes `organizationWritePort` (`OrganizationWritePort` in `@endora-commerce/contracts`), so another module can find Organizations by tax ID, create one and update its identity fields without calling the admin HTTP API. Resolve it with `lazyPort` and declare `organizations` in your manifest `dependencies`.

  - `create` runs the existing `organization.create` Command through the same wrapper as the admin create, so a tax ID the active scope refuses answers `409 ORGANIZATION_TAX_ID_EXISTS`. When a `legalName` is given, the Command stores it and its audit entry names `legalName` among `changedFields`. The admin create (`POST /api/v1/admin/organizations`) does not send one, and its behaviour and audit entry are unchanged.
  - `update` runs the new `organization.update` Command. Its audit entry records the VAT status before and after and the sorted names of the changed fields, never their values. An update that changes nothing writes nothing, records nothing and does not move the version. `PATCH /api/v1/admin/organizations/:id` is unchanged.

- 3254098: **Correct a company organization's tax ID.** An operator can now fix a mistyped tax ID, or give a branch that was wrongly given its head office's tax ID one of its own, without deleting the organization: its id, members, roles and orders stay.

  - **Command** `organization.tax_id.change` — one transaction. Only a live company organization: a personal one is refused `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED` `not_company`, a soft-deleted one `deleted` (new in `ERROR_CODES`). The value is normalised and checked against the active tax-ID scope exactly as creation checks it (soft-deleted holders count), and a database refusal at the statement or at commit answers the same `409 ORGANIZATION_TAX_ID_EXISTS`. The VAT validation summary (`vatValidatedAt`, `vatValidationProvider`, `vatValidationOutcome`) is reset to never-validated; `vatStatus` is kept. The same value after normalisation changes nothing and records no audit entry. The audit records names only: `changedFields: ['taxId']`, `vatStatusReset`, the scope. Orders, invoices and quote documents already issued keep the tax ID they were issued with.
  - **Admin API** `POST /api/v1/admin/organizations/:id/change-tax-id` (`adminOrganizationChangeTaxIdBodySchema`) under the new permission `organizations:change-tax-id`, answering `{ data, changed, vatValidation }`. With `validateTaxId: true` (which also needs `customers:manage`) a VAT validation runs after the change commits; its failure does not undo the change.
  - **Port** `OrganizationCommandPort.changeTaxId(organizationId, { taxId })` for admin routes and server code, never for a customer-facing route. It runs with the ambient actor and runs no VAT validation.
  - **Event** `organization.tax_id_changed.v1` `{ eventId, occurredAt, organizationId, changedAt }` (`OrganizationTaxIdChangedEvent`), dispatched once on commit; it carries neither the old nor the new tax ID.
  - **Admin UI** — _Change tax ID_ on a company organization's page (a dialog starting on the stored tax ID, the conflict shown on the field), and _Change an organization's tax ID_ in the command palette (`/organizations/change-tax-id`: pick a company organization, then correct its tax ID). The tax-ID scope screen's warning and refusal now point to this action as the way back to _Global_ for a tax ID shared by mistake.

- 7616ef1: `organization.convert_to_company` and `organization.tax_id.change` are hookable (issue #1057): the manifest lists both refs, and both Commands supply `hookData` and `outboxData` and accept `extensions`. A hook on either is handed ids, codes and field names only, never the tax ID.

  - A tax-ID correction to the same value still runs its hooks, with `changedFields: []`. It records no audit entry unless a hook noted a write; then it records one, `stateBefore: null` and `stateAfter: { extensions }`, naming only the hook's fields.
  - `organizationCommandPort.convertToCompany(id, input, { extensions })` and `changeTaxId(id, input, { extensions })` forward extension input; a key no present hook module claims answers `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. No HTTP body carries it.

- f39d37f: Custom-field values at registration and on the admin creates (`specs/175-buyer-input-custom-fields/`).

  - `POST /api/v1/organizations/register` passes the request's language to the value port, so each refusal's `message` is worded for the buyer in it (the code stays on the wire beside it).
  - `POST /api/v1/organizations/register` accepts `organization.customFieldValues` (stored on the Organization) and `firstUser.customFieldValues` (stored on the first account). Both groups are validated on the `organization.register` surface through custom_fields' `validateForCustomerInput` **before the first write**; every refusal of both is answered in one `422 CUSTOM_FIELD_VALUE_INVALID` whose `details` entries carry `field` (prefixed `organization.` / `firstUser.`; the group alone for `too_many_keys`), `code` and `message`, plus `path` / `issue` repeating them. Without a composed value port every supplied key is refused `not_open_for_input`; a registration that sends no values behaves as before. The `organization.register` audit entry gains `changedCustomFields`: the supplied keys, prefixed `organization.` / `firstUser.` and sorted — never values (`specs/conventions/audit-state.md`).
  - `POST /api/v1/admin/organizations` validates `customFieldValues` with the administrator's rules inside the `organization.create` Command (a refusal creates nothing; the audit after-state names the stored keys as `changedCustomFields`, never their values), and `POST /api/v1/admin/organizations/:id/members` validates the member's `customFieldValues` before the account is written and names their keys as `changedCustomFields` in the `customer_account.admin_create` audit row. Both now enforce `required` definitions at creation.
  - _New organization_ and the member direct-create form embed the custom-field panel (shown with `custom_fields:read`), send its bag as `customFieldValues` and show a refusal at the field it names.
  - The manifest exports `customFieldWrites`: the Organization create and update, the member direct-create, the member profile update (`PATCH /api/v1/admin/organizations/:id/members/:customerAccountId`, a customer update whose values are `customers`' values patch), the invitation exemption and the two buyer-input entries of `organization.register`.
  - The create screens read a refusal through `@endora-commerce/admin-kit`'s `customFieldErrorsOf` instead of a copy of their own.

- 3f95d1c: **Four Organization writes are hookable** (`specs/176-command-hooks-outbox/` FR-024): `organization.create`, `organization.register`, `organization.admin_patch` and `organization.set_custom_field_values`, both phases, listed in the manifest's `hookableActions` from `ORGANIZATION_HOOKABLE_ACTIONS`. Each Command supplies `hookData` (the uncommitted `OrganizationRecord` plus the channels, the first account, or the names of what changed — never the registration's verification token) and list-1 `outboxData`, and accepts `extensions` from a server-side caller; `organizationCustomFieldWritePort.setCustomFieldValues` forwards `{ extensions }` (an unclaimed key answers `422 COMMAND_EXTENSION_UNCLAIMED`). No HTTP body carries `extensions` yet. A hook's noted changes appear in the Organization's audit entry as names under `extensions.<moduleId>.changedFields`; `ORGANIZATION_AUDIT_KEYS` lists `extensions`. With no hook module installed nothing changes.
- f5caa4e: **Convert to company in the Admin UI.** A personal organization's page offers _Convert to company_ to holders of `organizations:convert-to-company`. A dialog asks for the company name, an optional legal name, the tax ID (spaces and dashes removed as you leave the field), the registered address, the VAT status and whether to validate the tax ID afterwards. It reports the validation's outcome; the organization page then shows its members and roles. _Convert personal organization_ (`/organizations/convert-to-company`, also from ⌘K and from the Organizations list's header menu) does the same in two steps, starting from a picker of personal organizations. `GET /api/v1/admin/organizations` accepts `filter[isPersonal]=true|false` with `includePersonal=true`.

  - **admin-kit:** `OrganizationPicker` takes an optional `kind` — `'company'` (default, unchanged), `'personal'` or `'any'`; `useOrganizationsQuery` takes the same option, and `OrganizationPickerKind` is exported.

- d14a4fd: **Personal → company conversion.** An operator can turn a personal (B2C) organization into a company in place: same id, orders, carts, addresses and channels, now with a company name, legal name, tax ID, registered address and VAT status.

  - **Command** `organization.convert_to_company` — one transaction. The tax ID is normalised and checked against the active tax-ID scope. The organization keeps its status; it is stamped approved by the operator when it never was. Its member stays its Administrator, and the conversion is refused when that is not so. `personalAccountId` is cleared and `convertedToCompanyAt` set. The audit records only which fields changed (`changedFields`), whether the approval was stamped, and the scope. Refusals: `409 ORGANIZATION_CONVERSION_REFUSED` (`not_personal`, `deleted`, `owner_not_administrator`; new in `ERROR_CODES`) and `409 ORGANIZATION_TAX_ID_EXISTS`. There is no reverse.
  - **Admin API** `POST /api/v1/admin/organizations/:id/convert-to-company` (`adminOrganizationConvertToCompanyBodySchema`) under the new permission `organizations:convert-to-company`. With `validateTaxId: true` — which also needs `customers:manage`, the VAT validation's own permission — a VAT validation runs **after** the conversion commits; its outcome is returned as `vatValidation`, and a failing provider does not undo the conversion. The admin conversion form offers _Validate the tax ID after converting_ (ticked by default) only to an operator holding `customers:manage` and sends `validateTaxId: false` otherwise, so the default form is never refused `403`.
  - **Port** `organizationCommandPort` (`OrganizationCommandPort.convertToCompany`) for admin routes and server code, never for a customer-facing route. **It checks no permission**: the caller is the gate. It runs with the ambient actor and runs no VAT validation.
  - **Event** `organization.converted_to_company.v1` `{ eventId, occurredAt, organizationId, convertedAt }`, dispatched once on commit (`OrganizationConvertedToCompanyEvent`).
  - **Returns** — a return of an order placed while the organization was personal is still a consumer withdrawal after a later conversion (`organizationWasConsumerAt`). The `isPersonalOrganization` dependency of the returns services takes the order's placement time as an optional second argument.
  - To move the converted company's only member out, give a second member the Administrator role first, as for any company.

- 86a92af: **Breaking: an organization's `taxId` is `string | null`.** A personal (B2C) organization has no tax ID; it used to carry a 32-character placeholder derived from its account id. `organizationSchema.taxId` is `z.string().nullable()` and `OrganizationRecord.taxId` is `string | null`. Was `organization.taxId.trim()`; now `organization.taxId?.trim() ?? ''`, or better `organizationCompanyTaxId(organization)`, which already answered `null` for a personal organization and now also accepts a `null` tax ID. Orders, invoices, quote documents and audit entries written before the upgrade are not rewritten.

  - **Minimum version to upgrade from: 0.100.0.** The migration below refuses to run, and changes nothing, on a database that has not applied `customer_accounts`' `Migration20260825T141659CustomerAccountsOrganizationRequired` (first shipped in 0.100.0) while it holds organizations or a customer account with no organization. Upgrade such an installation to a 0.100.x–0.110.x release first, run `migrate`, then upgrade to this release. A fresh database is not affected.
  - **Upgrade.** The migration `Migration20261110T135922OrganizationsPersonalTaxIdRemoval` clears the tax ID of every personal organization and records the customer account it was provisioned for in a new column, `organizations.personal_account_id` (taken from the old placeholder). A check, `organizations_tax_id_presence`, now refuses a personal organization with a tax ID and a company organization without one. A personal organization whose stored tax ID was not the placeholder (hand-made data) is cleared too and left without the link; the migration reports how many as a notice. Code that inserts personal organizations with a tax ID — fixtures, seeds, overlay modules — must write `null`.
  - **Provisioning** is idempotent by that link instead of the tax ID (`PersonalOrganizationProvisionApi.provisionFor`, `PersonalOrganizationPort.provisionPersonalOrganization`); the unassign destination is still the account's own personal organization.
  - **Tax-ID scope foundation.** `Migration20261110T135941OrganizationsTaxIdScope` adds a stored generated column `organizations.root_id` (the tree's root, from `path`) and the single-row table `organization_tax_id_policy`, seeded `global` — today's rule, unchanged. Adding the stored column rewrites `organizations` under an exclusive lock while it runs. The scope is switched only by the `organization.tax_id_scope.set` Command (see the tax-ID scope changeset).
  - **Lookups.** `OrganizationDetailsPort` gains `findByTaxId(taxId, { includeDeleted? })` — every organization holding the tax ID, the tree's root first — and `resolveByTaxId(taxId)` → `{ kind: 'none' | 'one' | 'ambiguous' }`. Both normalise the input with the new `normalizeTaxId` (whitespace and dashes stripped, upper-cased). An implementation or test double of `OrganizationDetailsPort` must add both methods.
  - **New contract shapes** for the coming tax-ID scope screen and personal → company conversion: `TaxIdScope` / `taxIdScopeSchema`, `adminTaxIdScopeSetBodySchema`, `adminTaxIdScopeResponseSchema`, `TaxIdResolution`, `adminOrganizationConvertToCompanyBodySchema` / `OrganizationConvertToCompanyInput`, `OrganizationConvertedToCompanyEvent`, `OrganizationRecord.convertedToCompanyAt`, and `AdminOrganizationCreateBodySchema.parentId` (optional). The conversion shapes are served by no route yet.
  - **Returns.** `OrderReturnContext` gains a required `placedAt: Date` — an implementation of `OrderReturnContextPort` must fill it.
  - **VAT validation** of an organization with no tax ID is refused `422 VALIDATION_FAILED` before any provider is called.

  An operator who wants to review orders placed by personal organizations before the placeholder was hidden can find them with `select id from orders where billing_address->>'taxId' ~ '^[0-9a-f]{32}$'`.

- 990e457: **Tax-ID scope screen.** _Organizations → Tax-ID scope_ (`/organizations/tax-id-scope`, also from ⌘K, _Tax-ID scope_) shows the scope in force, what each scope means, and how many tax IDs are shared, and switches it after a confirmation. If the switch to Global is refused, the screen lists the shared tax IDs with links to their organizations; if the database does not enforce the scope in force, it offers to apply it again. It is shown to holders of `organizations:manage-tax-id-scope` and reached from the Organizations list's header menu. _New organization_ gains an optional parent organization for unscoped administrators, so a branch can be created under its head office.
- ee2a111: **Tax-ID scope.** An installation chooses whether a tax ID belongs to one organization (`global`, the default and today's rule) or may be shared inside one organization tree (`per-tree-root`, so a head office and its branches carry the same tax ID). The database enforces both: `global` with the existing unique constraint `organizations_tax_id_unique`, `per-tree-root` with a deferred exclusion constraint `organizations_tax_id_one_tree` over the tree's root.

  - **Command** `organization.tax_id_scope.set` (audit: `{ scope }` before and after) swaps the constraint and the policy row in one transaction. It briefly blocks writes to `organizations` while the new constraint is built. Setting the scope already in force records nothing and re-creates a missing constraint. Switching to `global` is refused `409 ORGANIZATION_TAX_ID_SCOPE_DUPLICATES` (`details: { code: 'shared_tax_ids', sharedTaxIdCount, examples }`, at most 20 examples) while any tax ID is on more than one organization, soft-deleted ones included. A tax ID cannot be changed from the admin, so once one is shared the way back to `global` is not available from the admin; the confirmation of a switch to `per-tree-root` says so.
  - **Admin API** `GET` / `PUT /api/v1/admin/organizations/tax-id-scope` (`adminTaxIdScopeResponseSchema`, `adminTaxIdScopeSetBodySchema`), under the new permission `organizations:manage-tax-id-scope` and for an unscoped administrator only.
  - **Admin create** `POST /api/v1/admin/organizations` accepts `parentId` and creates the organization as a branch in the same Command (unscoped administrators only, `403` otherwise; `404` for an unknown parent; the depth bound applies). In `per-tree-root` a branch may carry a tax ID its tree already holds. A tax ID the scope forbids is `409 ORGANIZATION_TAX_ID_EXISTS`, also when two creations race.
  - **Moves** in `per-tree-root` that would put a shared tax ID into a second tree are refused `409 ORGANIZATION_TREE_INVALID` with `details.code = 'tax_id_shared_across_trees'` and `details.taxIds`.
  - **Registration** refuses a tax ID that already resolves to an organization in both scopes, a branch's included, and answers a database refusal from either constraint with `409 ORGANIZATION_TAX_ID_EXISTS`.
  - **Migration** `Migration20261110T173752OrganizationsTaxIdWriteLock` adds the row trigger `organizations_tax_id_write_lock` (on inserts and on updates of `tax_id` or `path`): two transactions writing the same tax ID take turns, so the second meets the first's committed row and is refused with a 409 rather than deadlocking against the organization reach rebuild. The lock is keyed by one of 256 buckets of the tax ID, so a transaction holds at most 256 such locks however many rows it writes; moves lock their subtree's buckets in ascending order first.
  - **Tax IDs are stored normalised** — whitespace and dashes removed, upper-cased (`normalizeTaxId`). Registration and admin create store, check and answer the normalised form. `Migration20261110T183238OrganizationsTaxIdNormalise` rewrites existing rows and adds the check `organizations_tax_id_normalised`, which refuses any other form from any writer (fixtures, seeds and overlay code inserting organizations must write the normalised form). **It refuses to run, and changes nothing, when two organizations would hold one tax ID once normalised** where the scope forbids it (anywhere in `global`); its message lists up to 50 such groups. Find them before upgrading with:

    ```sql
    select upper(regexp_replace(tax_id, '[[:space:]-]', '', 'g')) as normalised,
           array_agg(id order by id) as organizations
      from organizations where tax_id is not null
     group by 1 having count(*) > 1;
    ```

    and give each organization its own tax ID first.

  - **Contention.** The scope change takes the table's `access exclusive` lock up front, waiting at most 5 seconds. A write of organizations that loses a lock to a concurrent one — the scope change, or a racing writer (`40P01`, `55P03`) — answers `409 ORGANIZATION_WRITE_CONTENDED` (new in `ERROR_CODES`); retrying succeeds.
  - **Tax IDs are validated after normalisation** where they enter: `registerOrganizationRequestSchema` (and so `AdminOrganizationCreateBodySchema`) now normalises the tax ID first and then requires 8 to 32 characters, so `--------` is refused with `400` and an over-long value is a `400`, not a `500`. The admin organization update accepts no tax ID; a tax ID cannot be changed after creation.
  - **Search.** The admin organizations list's `q` and the global search match the tax ID in its normalised form, so `pl 526-025` finds `PL526025…`.
  - **Boot** logs one error when the stored scope and the constraint present disagree; re-applying the scope repairs it.
  - `ERROR_CODES.ORGANIZATION_TAX_ID_SCOPE_DUPLICATES` is new.

- bfa1ac4: `organizations` is an extensible host for declared extension columns (`specs/178-extensible-columns/` FR-051, FR-052). `GET /api/v1/admin/organizations/:id` and `GET /api/v1/admin/organizations` accept `?extensions=<moduleId>[,<moduleId>…]` (at most eight, `ExtensionsQuerySchema`) and then return `extensions` on every record: per named module that declares columns on `organizations` with `adminReads: true` and is present, its declared keys and values. A module that is switched off, not installed or not exposing the host is omitted without an error; a malformed parameter answers 400. Without the parameter both responses are byte-identical to before. `@endora-commerce/contracts` publishes the record shape as `adminOrganizationSchema` (`organizationSchema` plus optional `extensions`, `AdminOrganization`).
- 75027ef: The organization detail screen now has one Save for the whole page (issue #407, `specs/180-one-save-zone-editors/` WP-7).

  **mod-organizations:**
  - The screen runs a save session, one per organization, and passes it to `organization.detail.after`. The Save button sits in the page header (a sticky bar at the bottom on narrow screens). It reads "Save" or "Save n changes" and does nothing while there is nothing to save.
  - Status, VAT status, order-confirmation e-mails, fulfilment strategy, restrictions and custom fields no longer save on change, on blur or through their own Save buttons. They are staged and written by the page's Save: first one `PATCH /api/v1/admin/organizations/:id` with `expectedUpdatedAt`, carrying only the fields that changed, then, if the allow-lists changed, the `PUT …/restrictions` with the version the `PATCH` returned. After that come the panels, in zone order.
  - If either write answers `VERSION_CONFLICT`, no panel is written. The organization is reloaded, every unsaved change on the page (the screen's and every panel's) is discarded, and the screen says so. If a panel fails after the organization saved, a summary reports what was saved and what was not, and the next Save writes only what is left.
  - Members (invite, direct add, role, edit, remove), hierarchy, moderation, VAT validation, sales channels, roles and sales representatives still apply immediately. Each of these sections now carries an "Applies immediately" badge.
  - Leaving the page with unsaved changes asks first.
  - An operator without `customers:manage` sees status, VAT status, e-mails, fulfilment strategy, restrictions and custom fields read-only. The page's Save would never write them for that operator.
  - New strings in English and Polish: `detail.save.hostPartLabel` and `detail.save.conflict`. The badge is `@endora-commerce/admin-kit`'s `ImmediateBadge`.

  **mod-price-lists:**
  - The organization detail's display-mode panel passes that screen's session, so the display mode is saved by the page's Save instead of on change. No host is left without a session, so `DisplayModeOverrideRow` now requires `saveSession`, and its save-on-change branch and its "saved" suffix are gone.

- 20cda0c: Issue #461 — the Projects `@` list (`GET /api/v1/admin/projects/lookups/mentionable`) judges who may see the Project for every candidate administrator at once, instead of several reads per person.

  - **`@endora-commerce/contracts`** adds `PermissionReadPort.resolveRoles(adminUserIds)` — a `Map` holding, for every id asked, what `resolveRole` answers — and `AdminTenantScopePort.resolveForAdmins(adminUserIds)` — a `Map` holding, for every id asked, the scope `resolveForAdmin` answers. Every implementation of these ports must provide the new method; consumers are unaffected.
  - **`@endora-commerce/mod-admin-roles`** implements `resolveRoles` in two statements whatever the number of ids, and adds `holdersOf(adminUserIds, permission)` beside `hasPermission` on the `permissionService` container entry: the ids `hasPermission` answers yes for, refusing with `ADMIN_ROLE_REQUIRED` as `hasPermission` does when an active administrator asked holds no role.
  - **`@endora-commerce/mod-organizations`** implements `resolveForAdmins` with the same rule as `resolveForAdmin` — one batched role read, and the roll-up question asked once for the sales representatives only. A failure of that question leaves every representative asked unresolved, holding no organization, as one call at a time would. `SalesRepAssignmentService` gains `hasRollupCapabilities(adminUserIds)`.
  - **`@endora-commerce/mod-projects`** adds `ProjectAccess.canSeeAsMany(adminUserIds, projectId)`: the accounts, their roles and their reach each read once, and both visibility rules evaluated for everybody in one statement. `canSeeAs` is now that check for one person. The mentionable lookup asks it once; the people it offers, their order and the limit of 20 are unchanged.

- d1cbf57: Issue #470 (D-288, owner ruling O-2) — the `organization.admin_patch` audit entry (`PATCH /api/v1/admin/organizations/:id`) holds field names, not values. The Organization is the tenant, and its name, tax ID, reasons and custom field values are that tenant's values; the platform audit log is read under `audit_log:read` without Organization reach.

  - The entry no longer records the Organization's snapshot (name, legal name, tax ID, registered address, order-confirmation e-mails, block and rejection reasons, custom field values).
  - `stateBefore` holds the `status`, `vatStatus` and `fulfilmentStrategy` codes. `stateAfter` holds the same codes after the write, `changedFields` (the sorted names of the changed columns) and `changedCustomFields` (the sorted keys of the changed custom fields).
  - The request, the response, the `409 VERSION_CONFLICT` and the `422 CUSTOM_FIELD_VALUE_INVALID` envelope are unchanged. There is still one entry per PATCH.
  - Audit entries written before the upgrade are not rewritten (owner ruling O-4).

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new `organization.admin_patch` entries show no Organization values. See _An Organization edit's values leave the platform audit log_ in the upgrade guide.

- 1774bf5: Issue #470 (D-288, owner rulings O-1 and O-2) — every remaining `organizations` audit entry holds names and structure, not values. The platform audit log is read under `audit_log:read` without Organization reach, so an Organization's name, tax ID, address and reasons, a member's or invitee's e-mail and names, and a custom role's name and description stay out of it.

  - `organization.create` and `organization.register` no longer record the name, tax ID or registered address; `changedFields` names the fields the Organization was created with. The status, VAT status (create), sales channels and parent stay, and so do `changedCustomFields` and `registryLookup`.
  - `organization.delete` records `status`, `vatStatus`, `isPersonal`, `parentId` and `version` instead of the full Organization.
  - `organization.approved`, `.rejected`, `.blocked` and `.unblocked` record `hasBlockedReason` / `hasRejectedReason` instead of the reasons, and no longer repeat the Organization's id in their state.
  - `customer_account.admin_create`, `.admin_profile_update`, `.admin_rollup_change` and `.admin_remove` record the member's `organizationRoleId`, `subtreeRollupEnabled`, `emailVerified` and `twoFactorEnabled` and, after a change, `changedFields`. They no longer record the e-mail, names or the Organization's id.
  - `organization_invitation.create` and `.revoke` record `invitationId` and `role: { id, kind }`. They no longer record the invitee's e-mail or a custom role's name. `organization.invite_accept` no longer records the e-mail.
  - `organization_role.create`, `.update` and `.delete` record `role: { id, kind, permissions }`. An update adds `changedFields` (`name`, `description`, `permissions`). A custom role's name and description are no longer recorded.
  - Audit entries written before the upgrade are not rewritten (owner ruling O-4).

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new entries from these writes show no Organization, member, invitation or role values. See _Every other organizations entry leaves its values out of the audit log_ in the upgrade guide.

- d0c5dc8: Business registration (`POST /api/v1/organizations/register`) and invitation accept (`POST /api/v1/organizations/invitations/:token/accept`) record the request's language on the new account, resolved against the request's sales channel; an invitation records the invitee's language, not the inviter's. The customer sign-in (`POST /api/v1/auth/customer/login`) passes the request's language so that an account without one gets it (issue #652). `GET /api/v1/me` answers `customerAccount.preferredLanguage`. `RegistrationService.registerOrganization` accepts `context.preferredLanguage` and `InvitationService.acceptByToken` accepts `input.preferredLanguage`.
- 5f8eede: A sales representative's reach is read from a new table, `organization_reach_governor` (issue #955): for each organization, the nearest ancestor-or-self that carries a sales-representative assignment. Migration `20261109T144721_organizations_reach_governor` creates it, backfills it, and keeps it current through statement-level triggers on `organizations` and `organization_sales_rep_assignments`, inside the transaction of every write — the admin Commands, the assignment service, the demo reset and raw SQL alike — under one transaction-scoped advisory lock. It also adds `organizations_reach_excluded(admin_user_id, rollup)`, the one definition of a representative's excluded set: `SalesRepAssignmentService.reachOf` reads it, and `adminTenantScopePort` answers it as `excludedOrganizationsQuery`, which the tenant filter renders as a subquery. The rule is unchanged (`canSeeOrganization`), and nothing is cached.

  **Operations.** A data-only restore with `--disable-triggers` leaves the table stale; run `select organizations_reach_governor_rebuild(null);` afterwards. Every assignment write, organization insert and tree move now serialises on one advisory lock until its transaction commits.

- 49b43de: **Breaking (0.x, so `minor`):** a sales representative's reach is no longer computed on every admin request (issue #955, owner ruling of 2026-11-10). `@endora-commerce/platform/tenancy` removes `isOrgInScope(id, ctx?)` and `ruleVisibleForScope(ids, ctx?)` — use `await orgInScope(id, ctx?)` and `await ruleInScope(ids, ctx?)`, or `const inScope = await orgScopeTest(ctx?)` for a synchronous predicate over rows you already hold — and `assignedOrganizationIdsForRanking(ctx?)` now returns a promise. They were removed rather than retyped because `if (!isOrgInScope(x))` over a promise is always false.

  `AdminTenantScope`'s `excluding` member (`@endora-commerce/contracts`) replaces `excludedOrganizationIds` / `assignedOrganizationIds` with `loadReach(): Promise<{ excludedOrganizationIds, assignedOrganizationIds }>`, beside `excludedOrganizationsQuery`; the platform memoises it once per tenant context, and a failure rejects every helper that awaits it. `OrgConstraint`'s `excluded` arm and `AdminScopeInput` follow. `PreferenceActor`'s `salesperson.reaches(id)` returns `Promise<boolean>`, and `canManagePreference` (`quick_order`) is async. `adminTenantScopePort` (`organizations`) answers without calling `reachOf`. The listed modules move their call sites to the async helpers.

- 44529a4: Custom-field values from server-side code, and the admin Organization edit on the Command Bus.

  - Publishes `organizationCustomFieldWritePort` (`OrganizationCustomFieldWritePort` in `@endora-commerce/contracts`). Resolve it with `lazyPort` and declare `organizations` in your manifest `dependencies`. Each call runs one `organization.set_custom_field_values` Command, whose audit entry names the custom-field keys that changed (`changedCustomFields`) and carries none of their values. Writing `organizations.custom_field_values` directly is not a supported alternative.
  - `PATCH /api/v1/admin/organizations/:id` now runs as one `organization.admin_patch` Command. The `expectedUpdatedAt` check, the column changes and the custom-field merge share one transaction, and the audit entry is written in that same transaction rather than after the flush. The request, the response, the `409 VERSION_CONFLICT` and the `422 CUSTOM_FIELD_VALUE_INVALID` envelope are unchanged. A refused value still writes nothing, including the other columns in the same request. There is still one entry per PATCH, under the same action; its payload records the names of the changed fields only (see the #470 admin-patch changeset). That entry no longer carries the request's `X-Request-Id` (the Command Bus does not stamp one, as on every other Command).

- 42a9a4b: One sales-representative reach rule on every admin surface (issue #305, owner ruling 2026-11-07). A sales representative reaches every Organization not governed by another representative — the ones assigned to them (with `organizations:rollup`, their subtrees, the nearest assignment winning) and every Organization nobody is assigned to. `adminTenantScopePort` answers that reach as its complement, computed in one statement per request (`SalesRepAssignmentService.reachOf`), so the tenant-scoped reads and writes of every module, the Organizations list and its pickers, admin search and the Organization screens answer by the same rule. Every module that read the reach as a list of assigned ids now reads it through the platform's helpers.

  `mod-orders`: `resolveAdminOrdersScope` answers `{ allowAll: boolean }` (was `{ allowAll: false, allowedOrganizationIds }`); the list's reach is the ambient tenant context's. `mod-customers`: `ResolveModerationActor` answers `{ adminUserId, isPlatformAdmin }` (was with `allowedOrganizationIds`).

  **Behaviour change on upgrade.** Every sales representative gains the tenant data of every unassigned Organization — members, customers, orders, invoices, carts, returns, quote requests and customer-level settings — and, since no representative can be assigned to a personal Organization, of every B2C customer (confirmed by the owner on 2026-11-08). The Organizations list, its pickers and admin search stop showing Organizations assigned to other representatives. A sales representative with no assignment used to be treated as a platform administrator by the quick-order default-preference routes; they now manage only the Organizations they reach, and a write naming an Organization that does not exist answers `404 NOT_FOUND`. The read-only query in _Upgrading an instance_ ("One sales-representative reach rule on every surface") counts, per representative, what they gain and what leaves their lists.

### Patch Changes

- 0e16877: **The verification link a business registration e-mails follows the channel language `Accept-Language` asks for, read as a q-weighted list** (issue #1011). `POST /api/v1/organizations/register` put the link under the language prefix of the header's first tag alone, so `Accept-Language: en;q=0.2, pl-PL;q=0.9` linked to the English page and `de-DE, pl;q=0.5` to the channel default. The language is now resolved through `requestScopeLanguage` from `@endora-commerce/contracts`, as the catalogue does since #397: the tags in descending `q`, each matched against the channel's languages (exactly, then by base language), the first one the channel offers winning, else the channel's default. A request without the header, or outside a sales channel, behaves as before.
- f8382b4: `organizations` now creates its own `organization_sales_rep_assignments` table (issue #1033,
  `specs/178-extensible-columns/` D-291 R-A8). Until now only `quote_requests` created it, so a
  platform that composed `organizations` without `quote_requests` failed on
  `Migration20261109T144721OrganizationsReachGovernor`, whose triggers name the table. That
  migration's `up()` now begins with `create table if not exists` and `create index if not exists`
  for the table and its two indexes, with the same columns, constraint names and index names as
  before. The two indexes are now created only here. No new migration is added and no migration class is renamed. A database that has already
  applied the migration does not run it again and does not change.
- 8abfd03: `@endora-commerce/mod-organizations` now publishes a development-only `./test-support` subpath
  (issue #1056). It exports `volatileTables`, which lists `organization_sales_rep_assignments` and
  `organization_reach_governor`. A test harness that collects module test support with
  `@endora-commerce/test-kit/support`'s `collectVolatileTables` now empties both tables between
  test files. Before this change, sales-rep assignments written by one test file were still there
  in later files, so those files saw a different sales-rep reach. Runtime code, migrations and the
  other exports are unchanged.
- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- fc16db9: The organization-role cache no longer sends `SUBSCRIBE` while its ioredis subscriber connection is still in its handshake (issue #1147, a follow-up to #1096). `OrganizationRoleCache.start` now subscribes through `subscribeWhenReady` from `@endora-commerce/platform/kernel`, as the module-registry, sales-channel access, custom-field definition and pricing generation caches already do, so a role-change announcement published during boot is no longer lost to a forced reconnect. The structural type `OrganizationRoleSubscriber` now extends `HandshakeAwareSubscriber`, so it also requires `status`, `once` and `removeListener`; the composition's ioredis subscriber already has them.
- d2f179f: `customerSignInCompletionPort` honours the new optional `salesChannelId` of its input and hands it to the post-sign-in hook: the `onLogin` option's argument gains the optional `salesChannelId`, the channel whose signed-out basket a sign-in merges when its request carries none (issue #1188). A composition's `organizationsLoginHook` should merge on `salesChannelId ?? <request channel>`; one that ignores it keeps merging on the request's channel. The password sign-in is unchanged.
- ecbf12a: The sales-channels panel on the organization detail applies each change immediately (issue #1305). It used to hold the ticked channels as a draft behind its own **Save sales channels** button, a second Save beside the page's one Save (spec 180, SC-001), although the panel is an immediate action.

  - Ticking or unticking a channel writes the assignment at once, through the same `PUT /api/v1/admin/organizations/:id/sales-channels` and with the same audit rows; the panel has no Save button and adds nothing to the page Save's count.
  - While a write is in flight the channel being changed is marked busy, a status line announces it, and no further tick is taken until it finishes. A write that fails puts the checkbox back and names the channel and the reason.
  - Unticking the last channel is refused in the panel, with the existing _"An organization must be assigned at least one sales channel."_ message, and writes nothing.
  - The catalogue keys `salesChannels.save`, `salesChannels.saving`, `salesChannels.saved` and `salesChannels.saveError` are removed; `salesChannels.adding`, `salesChannels.removing`, `salesChannels.added`, `salesChannels.removed` and `salesChannels.toggleError` are added, in English and Polish.

- 695636f: Storefront self-registration (`POST /api/v1/organizations/register`) is now one transaction
  (`specs/176-command-hooks-outbox/` US1). It runs as the `organization.register` Command, and the
  first account is `customer_accounts`' `customer_account.create`, run as its child through
  `ctx.run`.

  What this writes now commits together or not at all: the Organization, its sales-channel binding,
  the first account, the registry-lookup validation row, the e-mail verification token, both audit
  entries and both events (`organization.registered.v1`, `customer_account.created.v1`). Before, the
  Organization committed on its own. A failure after that point, such as a racing e-mail address or
  a failing token insert, left an Organization with no administrator, and the same tax ID could not
  be registered again.

  The request, the response, the status codes and the error codes are unchanged. That includes
  `409 ORGANIZATION_TAX_ID_EXISTS` from either tax-ID scope's constraint, mapped around the Command
  Bus for `per-tree-root`'s deferred one.

  **Audit log, for upgraders.** The `organization.register` entry keeps its names-only state: the
  status, `changedFields`, `changedCustomFields` and the registry lookup's codes. It is now written
  by the Command Bus, so it carries the request id, IP address and user agent, the same request id
  as the account's `customer_account.create` entry. Entries written before the upgrade are not
  rewritten.

  **For code that builds `RegistrationService` by hand.** The constructor now takes one options
  object: `{ emFactory, commandBus, events, accounts: { read, commands }, dictionaryValidator?,
channelMembership?, registryLookup?, customFieldValues? }`. `accounts.commands` is the
  `customerAccountMemberCommandPort`. It no longer takes an audit port. The module's plugin option
  `customerAccountCommands` carries the port, and the module's own composition wires it.

- bf257b8: `organizations` publishes `customerSignInCompletionPort` (`CustomerSignInCompletionPort`), the post-sign-in step its password sign-in runs: the contributed `organizationsLoginHook` merges the signed-out basket and adopts the anonymous comparison. The password route now runs the same function, so its answer and its `b2b_cart_anon` handling are unchanged (issue #368).
- 5c148de: The product editor, the category editor, the sales-channel editor and the organization and customer detail screens now pass `saveSession: INERT_SAVE_SESSION` to their zones (issue #407). None of these editors runs a save session yet, so nothing changes for operators. The `core` catalogue adds the save-session notices and the "switched off" message in English and Polish (`saveSession.notice.moduleOff`, `saveSession.notice.crashed`, `saveSession.error.moduleOff`).
- 577e94c: The product editor, the customer and organization detail screens and the sales-channel editor's warehouse routing panel draw their "Applies immediately" badges with `@endora-commerce/admin-kit`'s `ImmediateBadge` instead of a local copy each (issue #407). The badge looks and reads the same. The module strings it replaces are removed in English and Polish: `productEditor.immediate.badge` (catalog), `detail.immediate.badge` (customers, organizations) and `warehouses.channel.immediateBadge` (inventory).
- 4d0a26d: Documentation only (issue #407). The shipped `docs/` pages, in English and Polish, now describe the one Save on every editor with zone panels. Each page says what Save covers, what is checked before anything is written, the order the parts are written in, what a partial save reports and that the next Save writes only the part that failed. It also says how the leave guard works and which sections carry the "Applies immediately" badge.

  - catalog: "Editing a product at a scope" covers the base prices and the Inventory tab's product settings under Save, plus the actions that apply immediately. A new "Editing a category" section on the module page covers the category editor's Save.
  - price_lists: the display-mode override saves with the organization and category editors. The base-price panel's **Discard changes** is described.
  - organizations, customers: a section on each screen's one Save and its immediate actions.
  - quick_order, quote_requests: their panels save with the host screen's Save.
  - sales_channels: the edit page's Save and its count. Deactivate and Re-activate keep unsaved edits, and warehouse routing applies immediately.

  No code, API or string changes.

- 2905024: Organization admin, member, invitation and registration replies are described by their contract (issue #599, section 1):

  - `adminOrganizationSchema` in `@endora-commerce/contracts` now declares the keys every admin organization reply has answered: `legalName`, `orderConfirmationEmails`, `version`, `blockedReason`, `blockedAt`, `rejectedReason`, `rejectedAt`, `approvedAt`, `approvedByAdminUserId`, `vatValidation` (`outcome`, `provider`, `validatedAt`) and `customFieldValues`. This applies to the list, the detail and the answer of each write. The Admin UI's organization page reads these keys. They are optional, so a client that does not read them is unaffected.
  - `@endora-commerce/contracts` publishes schemas for replies that had none: `adminOrganizationListResponseSchema` for `GET /api/v1/admin/organizations`; `adminOrganizationDetailSchema` for `GET /api/v1/admin/organizations/:id` (the Organization, its `members` and its `predefinedRoles`); `adminOrganizationMemberSchema` for the detail's member rows and the admin member writes; `organizationMemberSchema` and `organizationMemberListResponseSchema` for `GET /api/v1/organizations/mine/members` and the member role change; `organizationInvitationSchema` and `organizationInvitationListResponseSchema` for `GET /api/v1/organizations/mine/invitations`; `inviteMemberResponseSchema` for `POST /api/v1/organizations/mine/invitations`; and `acceptInvitationResponseSchema` for `POST /api/v1/organizations/invitations/:token/accept`. Each has its inferred type.
  - `mod-organizations` builds these replies, and the registration reply, as the contract's types instead of `Record<string, unknown>` or an undeclared shape. The handlers declare their reply types. The Admin UI's organization page uses `AdminOrganizationDetail` and `AdminOrganizationMember` instead of hand-written interfaces. Nothing on the wire changes.

- b064fec: Documentation only. The module page (English and Polish) lists the events the module actually emits, the admin delete, address, member-profile and member roll-up routes, which permissions the admin reads accept, the PATCH fields, the credit-inheritance setting and where the last-administrator guard and the verification e-mail live; the English page gets back its section on the organization screen's one Save. The hierarchy page names the delete route, its `ORGANIZATION_HAS_CHILDREN` refusal and the member roll-up route.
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

## 0.110.0

### Minor Changes

- 9cfb28b: Organization roles (`specs/170-organization-roles/`). Every organization now has an _Administrator_ and a _Member_ role — created with the organization, by a database trigger, whichever path creates it — and up to 50 custom roles, each a set of organization permissions declared by the modules in their manifests' `organizationPermissions`.

  - Migration `Migration20261103T173304OrganizationsOrganizationRoles` creates `organization_roles`, gives every existing organization its two predefined roles, withholds `carts.order_without_approval` and `quick_order.one_click` from _Member_ where the organization required cart approval, and adds `organization_invitations.organization_role_id` (backfilled from `role`, `not null`, a composite foreign key to the invitation's own organization's roles). The invitation service writes both `role` and the new column.
  - Storefront routes for an organization's administrator: `GET/POST /api/v1/organizations/mine/roles`, `GET/PATCH/DELETE /api/v1/organizations/mine/roles/:id`, `GET /api/v1/organizations/mine/permission-catalogue`; and `GET /api/v1/organizations/mine/role` for every member. A personal organization answers `404`.
  - Operator routes `GET/POST /api/v1/admin/organizations/:id/roles`, `PATCH/DELETE /api/v1/admin/organizations/:id/roles/:roleId` and `GET /api/v1/admin/organizations/:id/permission-catalogue`, gated by the new operator codes `organizations:read-roles` and `organizations:manage-roles` (which requires the first).
  - The role writes are the Commands `organization_role.create`, `organization_role.update` (emits `organization_role.permissions_changed.v1` with `added` / `removed`) and `organization_role.delete`, audited against the organization.
  - New ports `organizationPermissionPort` (`can`, `assert`, `isAdministrator`, `effective`, `rolesHolding`) and `organizationRoleReadPort` (`predefinedRoleId`), over a per-process role cache dropped on every role change and announced on `b2b:organization-roles:changed`.
  - Seven new error codes declared and translated (EN, PL): `ORGANIZATION_PERMISSION_REQUIRED`, `ORGANIZATION_ROLE_NAME_TAKEN`, `ORGANIZATION_ROLE_STALE`, `ORGANIZATION_ROLE_LIMIT_REACHED`, `ORGANIZATION_ROLE_PROTECTED`, `ORGANIZATION_ROLE_REPLACEMENT_REQUIRED`, `ORGANIZATION_PERMISSION_UNKNOWN`.

  Members are not yet assigned to roles individually: until they are, a member counts as _Administrator_ when they are the organization's administrator (or the member of a personal organization) and _Member_ otherwise, and a custom role somebody holds cannot be deleted.

- a206da9: Organization roles reach the members (`specs/170-organization-roles/`, WP-02b).

  - Deleting a custom role that members or invitations hold now takes `replacementRoleId` and moves every holder in the same transaction: one `customer_account.change_role` Command per account, each audited, then the invitations, then the role. A held role without a replacement is still refused `422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED`.
  - The permission port reads the member's own role (`organizationRoleId`) instead of deriving it from the legacy `role`, and the role list's member counts come from the assignment.
  - `organizationRoleReadPort.findRole(organizationId, roleId)`.
  - The personal-organization provisioning answers carry `administratorRoleId` (`PersonalOrganizationProvisionApi.provisionFor` from `@endora-commerce/mod-organizations/ports` answers `PersonalOrganizationProvisioned` — `{ id, administratorRoleId }` where it answered `{ id }`); self-registration of a company, an operator's direct member creation and invitation acceptance create the account with its role.

- 34485ae: Members, invitations, session views and addresses by organization role (`specs/170-organization-roles/`, WP-03). Breaking for an HTTP client:

  - Requests name a role by id, and every body is strict — a body that still sends `role` is `400 VALIDATION_FAILED`: `PATCH /api/v1/organizations/mine/members/:id/role` takes `{ roleId }` (was `{ role }`); `POST /api/v1/organizations/mine/invitations` and `POST /api/v1/admin/organizations/:id/members/invite` take `{ email, roleId? }` (was `{ email, role? }`; default: the organization's _Member_ role); `POST /api/v1/admin/organizations/:id/members` takes `roleId?` (was `role?`); `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/role` takes `{ roleId, expectedUpdatedAt? }` (was `{ role, expectedUpdatedAt? }`). A role of another organization is `404`.
  - Responses drop `role` (`organization_admin` / `regular_user`) and carry `organizationRole: { id, name, kind }`: the login answer, `GET /api/v1/me` and the invitation accept (each with `permissions: string[]`), the members and invitations lists, the operator's member roster and member answers. `GET /api/v1/admin/organizations/:id` also answers `predefinedRoles` (the organization's _Administrator_ and _Member_ role references), for a role select an operator without `organizations:read-roles` can fill.
  - Managing members and invitations is reserved to the _Administrator_ role (`403 FORBIDDEN` otherwise, whatever the role's permissions); a personal organization's member is its administrator, and inviting there is `422 VALIDATION_FAILED`.
  - `GET /api/v1/organizations/mine/invitations` no longer lists expired invitations, and an expired administrator invitation no longer counts as the way back in for `409 CANNOT_REVOKE_LAST_ADMIN_INVITE`, nor does a blocked administrator count as an active one.
  - Creating, editing and deleting an organization address needs the `addresses.manage` permission (`403 ORGANIZATION_PERMISSION_REQUIRED`).
  - Invitations are created and revoked by the audited Commands `organization_invitation.create` / `organization_invitation.revoke`; the operator's role change and _recover administrator access_ run `customer_account.change_role`. The hand-written audit actions `organization.invite`, `organization.invite_sent`, `organization.invite_revoke`, `customer_account.admin_role_change` and `organization.break_glass_admin_promoted` are no longer recorded.
  - The invitation e-mail shows the role's own label in the e-mail's language (#667).
  - A login whose guest-basket merge was skipped for permission answers `cartMerge.outcome = 'noop'` and keeps the `b2b_cart_anon` cookie.
  - `InvitationService` takes one `InvitationServiceDeps` object (was positional arguments) and `invite(actor, { email, roleId? })` (was `{ email, role? }`); `buildInvitationEmail` takes `roleLabel` and `organizationRoleId` (was `role`). `organizationsModule` requires `commandBus`, `organizationRoles`, `customerAccountRoles` and `resolveEmailLanguage`. `OrganizationContextService.loadCartApprovalPolicy` is removed.

- 4b7543c: Admin UI for organization roles (`specs/170-organization-roles/`, US 7). The Organization screen (`/organizations/:id`) gains a **Roles** tab for a company Organization, shown to an operator holding `organizations:read-roles` (read-only) or `organizations:manage-roles` (create, edit, delete — a held role is deleted only with a replacement role), with the permission editor grouped by module and a _History_ link to the Organization's audit log. The members table's role select and the invite and direct-create forms now offer the Organization's roles and send `roleId` instead of `role`; they read each member's `organizationRole` instead of `role`, and last-administrator protection keys off `organizationRole.kind`. The admin layer therefore needs the backend's `roleId` member endpoints of the same release.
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

- 16f85f4: Company registry lookup at storefront registration (`specs/173-registration-registry-lookup/`). A business registering on the storefront can fetch its legal name, address and VAT status from the public registry by tax ID, and the registration persists what the registry answered for moderation. **Off by default.**

  - New anonymous endpoints `GET /api/v1/organizations/registration-options` and `POST /api/v1/organizations/registry-lookup` (10 lookups per 10 minutes per client address; answers as an unknown route while the switch is off). Polish NIPs go to GUS REGON (BIR1.1) and/or the Ministry of Finance VAT White List, other EU VAT numbers to VIES; answers are cached in Redis and every registry has a platform-wide budget.
  - Three settings: `organizations.registration.registry_lookup_enabled` (default `false`), `organizations.registration.registry_lookup_pl_sources` (`gus_mf` — default — `gus` or `mf`) and `organizations.registration.gus_credentials`; a palette action opens them, and the Settings screen warns while `gus` is chosen with no GUS credential.
  - A new credential type, `organizations_gus_bir` (user key, secret; environment `production` / `test`), contributed to `credentials`' registry. `credentials` stays switchable: without it Polish lookups use the White List alone.
  - `POST /api/v1/organizations/register` accepts an optional top-level `registryLookupId`; with the switch on and a matching reference it writes one `organization_tax_id_validations` row with `origin: 'registration'` and stamps the organization's last-validation summary. Registration never fails or waits on the lookup.
  - Migration `Migration20261105T121034OrganizationsRegistryLookupProvenance` adds `origin` (default `'admin'`), `registry_details` and `submitted_values` to `organization_tax_id_validations` and admits the `gus_pl` provider.
  - The admin VAT validation history answers the new fields and a computed `divergence`; the panel shows the registry data at registration beside what was submitted, and a pending organization's moderation actions show how many fields differ.
  - `MinisterstwoFinansowClient` gains `search(nip)` and `ViesClient` gains `check(country, number)`, which their `validate()` now runs over. Two answers change for "Validate now": the White List's daily-limit (`WL-1919`) and maintenance (`WL-1188`) refusals are `deferred` (`rate_limited`, `provider_maintenance`) rather than `failed`, and a VIES answer naming a member-state outage (`userError` `MS_UNAVAILABLE`, `TIMEOUT`, …) is `deferred` rather than `failed` / `not_found`.

- 6f19230: **BREAKING — `POST /api/v1/admin/orders` and `POST /api/v1/admin/orders/preview` for a sales channel that is not one of the customer's Organization's active assigned channels now answer `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`: a channel the Organization is not assigned to, or an inactive one, where they answered `201` / `200`, and a channel id that does not exist, where they answered `404 NOT_FOUND`. `GET` and `PUT /api/v1/admin/organizations/:id/sales-channels` for an Organization outside a sales representative's reach now answer `404 NOT_FOUND` where they answered `200`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range (issue #515).

  An order an operator creates on a customer's behalf is placed only on one of the customer's Organization's active assigned channels — the rule a quote request created on a customer's behalf has followed since the product data scopes release. The refusal comes before anything is written: no working basket, no inline address, no order. The order's `salesChannelId` stays required, so there is no defaulted channel to check; a request without it is still `400 VALIDATION_FAILED`.

  - `@endora-commerce/contracts`: `ERROR_CODES.ORDER_SALES_CHANNEL_NOT_ALLOWED`, declared by `orders` with an English and a Polish sentence.
  - `@endora-commerce/mod-orders`: `OrderCreationAdminService` takes the Organization channel read (`SalesChannelMembershipPort.listChannelsForEntity`) as a new sixth constructor argument, before `mailer`; composed without it, `create` fails closed with `500 INTERNAL`, as the preview already did. The _Create order_ screen offers the customer's Organization's active channels, read from `GET /api/v1/admin/organizations/:id/sales-channels` — the only one preselected, else a choice; a `salesChannelId` in the link kept only when it is one of them; a notice and a retry when the Organization has none or they cannot be read — instead of every active channel.
  - `@endora-commerce/mod-organizations`: the Organization sales-channel read and replace apply the request's tenant scope. A platform administrator reaches every Organization, as before; a sales representative only the ones assigned to them. The response shape is unchanged.
  - `@endora-commerce/mod-i18n`: the _Create order_ screen's channel notices (`orderCreate.channelsLoadError`, `orderCreate.noChannelWarning`, `orderCreate.hint.salesChannel`), in English and Polish.

  An instance whose operators create orders on channels their customers' Organizations are not assigned to will see those requests refused once it upgrades: assign the Organization to the channel first (the Organization's _Sales channels_ panel), or create the order on one of its channels.

- 8ad737c: `GET /api/v1/admin/organizations/:id/restrictions` and `POST /api/v1/admin/organizations/:id/vat-validations` answer `404 NOT_FOUND` for an Organization that does not exist, is soft-deleted, or whose id is not a UUID, as every other Organization route does. They answered `500` before (issue #793).
- 5af8c25: The customer anonymization sweep now finishes every subject an earlier scrub rule left incomplete (issue #923), not only the accounts never anonymized. Until now it picked its work by account, so a personal organization anonymized before the scrub covered its legal name, order-confirmation e-mails, custom field values or block and rejection reasons kept them for good once its account was done.

  `PersonalOrganizationPort` gains `listIncompletelyScrubbed(): Promise<string[]>`: the ids of the personal organizations that carry the scrub's name but not all of the current scrub. It reads only the `organizations` table, ignores the retention cutoff, and agrees field by field with the check `anonymizeIfOrphaned` makes before it writes. An implementation or a test fake of the port must add the method.

  `PersonalOrganizationPort` also gains `hasIncompletelyScrubbed(): Promise<boolean>`, the same rows as a yes-or-no question. The sweep's scheduled tick asks it, outside any tenant scope, when no account is due, so a tick with only organization-side work left is not skipped as idle. If that question fails, the tick runs anyway. An implementation or a test fake of the port must add it too.

  Each sweep run now works through the accounts due for anonymization, then the anonymized member of every organization that method lists, each subject once, through the unchanged cascade. Finishing a subject writes one audit entry for each record it changes, keeps the account's `anonymizedAt` and the organization's `deletedAt`, and announces nothing: no second `customer_account.anonymized.v1`, so Forms does not erase the customer's entries a second time. The next run then finds nothing to do. The count `AnonymizationSweepWorker.sweep()` returns is now the number of subjects processed, finished ones included.

  The `customers` module page now describes this.

### Patch Changes

- 18cce2e: The customer login response reports the new internal cart-merge outcome `skipped_permission` as `cartMerge.outcome: 'noop'`. Nothing produces that outcome yet.
- ca52dff: `MinisterstwoFinansowClient` calls the White List at its new host, `wykazpodatnikowvat.mf.gov.pl`, by default (`specs/173-registration-registry-lookup/`, research R-6). The Ministry of Finance moved the service there on 2026-10-15 and serves the old `wl-api.mf.gov.pl` only until 2026-12-01, after which the admin "Validate now" for Polish NIPs would have answered `deferred` / `network_error` on every attempt. Paths and response bodies are unchanged; a `baseUrl` passed to the constructor still wins.
- 3890037: The admin Organization `/:id` routes now apply the sales-representative visibility rule (issue #698). `Organization` is a global entity, so no tenant filter narrowed these routes, and a sales representative could open, edit, block, restrict and delete an Organization assigned to another representative. Every `/api/v1/admin/organizations/:id` route — reads and writes, the nested ones included (addresses, restrictions, applicable price lists, VAT validations, subtree, ancestors, sales channels, moderation, members, recover administrator access, delete) — now answers a sales representative only for an Organization assigned to them (expanded to the subtree under `organizations:rollup`), or one no representative is assigned to, such as a registration awaiting approval. Any other Organization answers `404 NOT_FOUND`, the same answer an unknown Organization gets; every admin now gets that `404` for an unknown id on `/addresses`, `/applicable-price-lists` and `/vat-validations`, which answered `200` before. `GET /api/v1/admin/organizations` is unchanged, and a platform administrator is unaffected.
- 2056a2e: The module page's _Roles on the storefront_ section now says that a personal (B2C) Organization's member is offered neither _Organization_ nor _Org addresses_ in the storefront account: `/organization` redirects to `/account`, `/organization/addresses` to `/addresses`, the profile shows no _Organization_ row, and the checkout's billing tax-id field starts empty instead of with the synthetic tax id. Documentation only; no code in the package changed.
- d591bbe: A personal (B2C) Organization is labelled for what it is rather than by its placeholder tax id (issue #767, owner ruling of 2026-11-05). The admin Organizations list and the Organization detail header show "Personal account" ("Konto osobiste") in place of the tax id. The admin order and quote request screens' _Organization_ panel show "Individual customer" ("Klient indywidualny") where the tax-id line was. The three strings are new core keys: `organizations.personalAccount`, `orderDetail.org.individualCustomer` and `rfq.detail.org.individualCustomer`.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- a9398c8: The customer anonymization sweep is restartable (issue #800). It now scrubs a personal organization, then its saved addresses, and anonymizes the account last, so an account whose cascade was interrupted stays due and the next run completes it. Each account runs on its own: one that fails no longer stops the run, which anonymizes the others and then throws once, naming the failed account ids. A `ModuleDisabledError` still aborts the run.

  `PersonalOrganizationPort.anonymizeIfOrphaned` is convergent. It writes only the part of the scrub that is still missing, keeps an existing `deletedAt` (an operator's soft-delete), and records `organization.anonymized` in the same transaction as the scrub, only when something changed. It answers the organization on a repeat call too, and answers `null` only for an org-less account, a non-personal organization, or one that still has a live member.

  `POST /api/v1/admin/customers/:id/restore` answers `409 CUSTOMER_RESTORE_WINDOW_ELAPSED` once `customers.deletion_retention_days` has elapsed since the deletion, even before the sweep has anonymized the account. It used to succeed in that case. `CustomerDeletionService` takes the retention-days resolver as a new constructor argument. `CUSTOMER_RESTORE_WINDOW_ELAPSED` now has a sentence in English and Polish in `customer_accounts`' bundle, so both raise sites answer in the reader's language.

- 90a4a76: Documentation only: the storefront account page now shows the member's role in the profile summary, with _What your role allows_ opening the role's permissions in a dialog instead of a section in the page body (issue #801).
- 0b56038: The customer anonymization sweep now clears every field that can hold the person's data (issue #802). On a personal organization, `PersonalOrganizationPort.anonymizeIfOrphaned` also sets `legalName` to `null`, empties `orderConfirmationEmails` (so `orders` stops mailing those addresses) and clears all custom field values. A personal organization scrubbed by an earlier release is finished on the next sweep run. On the account, `CustomerAccountLifecycleWritePort.anonymize` also clears all custom field values.

  `CustomerAccountLifecycleWritePort.anonymize` now writes the scrub and its `customer_account.anonymized` audit entry in one transaction, and announces `customer_account.anonymized.v1` only after that commit. Before, the audit entry was written after the scrub had committed, so a crash between the two left an anonymized account with no audit entry.

  The two audit entries no longer store the data they erase. `customer_account.anonymized` no longer has `stateBefore.email`; its `stateBefore` is `{ anonymizedAt: null, customFieldKeys }`, the sorted keys that held a value. `organization.anonymized` no longer has `stateBefore.name`; its `stateBefore` records `wasDeleted`, `hadLegalName`, `orderConfirmationEmailCount` and `customFieldKeys` (the sorted keys that held a value).

- 57145f7: The customer anonymization sweep now erases the reasons operators wrote about the customer (issue #843). `PersonalOrganizationPort.anonymizeIfOrphaned` sets a personal organization's `blockedReason` and `rejectedReason` to `null`; `CustomerAccountLifecycleWritePort.anonymize` sets the account's `blockReason` to `null`. The block or rejection itself is kept: the status, `blockedAt`, `rejectedAt`, `blockSource` and who applied the block. A company organization keeps its reasons.

  The audit entries record only whether a reason existed: `organization.anonymized` gains `stateBefore.hadBlockedReason` and `stateBefore.hadRejectedReason`, and `customer_account.anonymized` gains `stateBefore.hadBlockReason`. None of them stores the reason text.

  A subject anonymized by an earlier release is finished on the next sweep run. `CustomerAccountLifecycleWritePort.listDueForAnonymization` now also lists an anonymized account that still has a block reason or custom field values (left by a scrub before #802), whatever the retention cutoff, so raising `customers.deletion_retention_days` cannot strand it. For such an account, `anonymize` clears what is left and writes one more `customer_account.anonymized` entry. That entry's `stateBefore.anonymizedAt` is the original anonymization time, where the first scrub's is `null`; `hadBlockReason` and `customFieldKeys` say what was left. It keeps `anonymizedAt` and does not announce `customer_account.anonymized.v1` again. A personal organization with a reason left is finished whenever the sweep reaches its account.

  The `customers` module page now describes this, and says that audit entries written earlier keep the reason they recorded until #844 ships.

- 289fc12: `GET /api/v1/admin/organizations/:organizationId/sales-reps` now answers by the same organization reach as every other `/api/v1/admin/organizations/:id` route (issue #856, following #698). A sales representative gets the list for an organization assigned to them (with `organizations:rollup`, for one whose nearest assigned ancestor is theirs) or for one no representative is assigned to. An organization assigned to another representative answers `404 NOT_FOUND`, like an unknown id, so its representatives' names and e-mail addresses are no longer readable. The route also answers `404` for a deleted organization, as the other `/:id` routes do. A platform administrator is not affected.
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
  - @endora-commerce/admin-kit@0.110.0
  - @endora-commerce/email-components@0.110.0

## 0.109.0

### Minor Changes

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

### Patch Changes

- c73366c: The command-palette actions of `credentials`, `orders`, `organizations`, `quick_order` and `returns` keep only English `keywords` in their manifests; their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #560). A Polish operator finds the same screens by the same words. The template-variable samples `order.shippingAddressText` (`order_confirmation`) and `statusLabel` (`new_org_registration`) are English in the manifest and carry their Polish form under a `sampleValueKey`.
- 0f5bcde: The new-organization notification is no longer Polish on every installation.

  - `@endora-commerce/contracts` exports `supportedLanguageOf(tag)`: the shipped language
    (`'en'` or `'pl'`) a BCP-47 tag such as a sales channel's `defaultLanguage` is written in,
    `LANGUAGE_FALLBACK` for any other.
  - `mod-organizations`: the admin bell entry recorded when an organization registers carries an
    English `title`/`body` and a `titleMessage`/`bodyMessage` key, so each administrator reads it
    in their own language (a Polish administrator sees the same text as before). The fallback
    e-mail sent when no `new_org_registration` template is defined, and the `statusLabel`
    variable passed to that template, are written in the system-default sales channel's
    language from the module's bundle, English when the bundle cannot answer. On a channel whose
    default language is Polish the e-mail is unchanged. New bundle keys:
    `notifications.newRegistration.*`. `OrgRegistrationNotifier` takes two optional
    dependencies, `translate` and `resolveLanguage`.

- 04fa275: The customer-safe moderation sentences are answered in the request's language.
  `GET /api/v1/me`'s `organization.moderationMessage` and the 423 `reason` of
  `POST /api/v1/storefront/checkout/preflight` were Polish whatever the request; they are now
  written in the language the response is answered in (`request.responseLanguage()`: the
  `Accept-Language` the storefront sends, else the sales channel's default language) from the
  module's bundle, English when the bundle cannot answer. A Polish request receives the same
  sentences as before. New bundle keys: `moderation.account.*`, `moderation.checkout.*`.
  `organizationsModule()` takes an optional `translate`.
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
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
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
  - @endora-commerce/email-components@0.109.0

## 0.108.0

### Minor Changes

- 14bcf1d: Every consumer prices on price books (feature 160, D-287 P1), through the one batched resolution chain.

  - **carts** — `cart_items.price_source` (migration `…_carts_cart_items_price_source`) records which tier priced a line (`agreed | base | catalogue | buyer | sale`). `CartLinePricing.orderablePrices` drops the product's own price step, passes the variant, and stores the source.
  - **orders** — `order_items.price_source` (migration `…_orders_order_items_price_source`) is copied from the cart line at placement. The admin order preview and the external order intake price through `resolveLinePrices` instead of one `resolveLinePrice` per line; a line no price book prices is refused, with no `defaultPrice` fallback.
  - **organizations** — the effective price lists of an organization are its effective **price books**: `PriceListReadPort.listForOrganization({ organizationChain, customerGroupId })` answers the books whose audience holds the organization, an ancestor or its group, each with `reason` and `depth`. Old: `listActive()` plus `evaluateApplicationRule` per list. New: one `listForOrganization` call.
  - **product_feeds** — a feed pinned to a price book publishes that book's rows over the channel's catalogue price (`namedListPrices` takes the feed's `salesChannelId`); a product the book does not price is absent.
  - **search** — hits and suggestions price through the batched listing resolution; suggestions pass the request currency.
  - **quote_requests** — reference prices are resolved in the request's currency; the RFQ create prefill and the reference probe call `POST /api/v1/admin/price-books/resolve` instead of `GET /api/v1/admin/products/:id/resolved-price`.

### Patch Changes

- 8d62ff8: Documentation only (feature 160, FR-048): the module pages describe how prices are determined with price books.

  - `price_lists` ships three pages instead of one: _Price books_ (what a book is, base prices, the four resolution steps, the default precedence, variants, where prices appear, the demo's worked examples, permissions, known limitations and a migration note), _The price-book editor_ (every admin screen) and _Pricing for developers_ (data model, resolver, the batched read path, caching, the price surface, the admin and storefront API, the ports and the conversion from the old model).
  - The pages of `catalog`, `carts`, `orders`, `organizations`, `product_feeds`, `quick_order`, `quote_requests` and `search` describe their prices as resolved from price books, with no product-owned price and no fallback. No code changes.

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
  - @endora-commerce/email-components@0.108.0

## 0.107.0

### Minor Changes

- bf9881f: Each module contributes its record type to admin global search (`@endora-commerce/mod-admin-search`).

  | Package              | Record type                           | Fields offered (default in bold)                                                 | Permission                             |
  | -------------------- | ------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
  | `mod-orders`         | `orders.order`                        | **number**, **organizationName**, **customer**, billingCompanyName, billingTaxId | `orders:read`                          |
  | `mod-quote-requests` | `quote_requests.quote_request`        | **number**, **organizationName**, **customer**, customerNote                     | `rfqs:handle`                          |
  | `mod-crm`            | `crm.opportunity`                     | **number**, **title**, **organizationName**, description                         | `crm:read`                             |
  | `mod-organizations`  | `organizations.organization`          | **name**, **taxId**, legalName                                                   | `customers:read` or `customers:manage` |
  | `mod-customers`      | `customers.customer`                  | **email**, **name**                                                              | `customers:read`                       |
  | `mod-catalog`        | `catalog.product`, `catalog.category` | **sku**, **name**, slug, quickSearchAttributes; **name**, **slug**               | `catalog:read`                         |

  Every provider applies its own admin list's visibility: sales representatives see only their
  organizations' orders, quote requests, opportunities and customers; organizations follow the
  Organizations list, with a representative's assigned organizations ranked first. Each module declares
  a `contributes-to` edge on `adminSearchProviderRegistry`, so none of them depends on global search and
  none loses its switch. `mod-quote-requests`, `mod-organizations`, `mod-customers` and `mod-catalog`
  now declare `_i18n` in `dependencies` (status labels in the admin's language), and each module's
  bundle gains `adminSearch.*` keys in English and Polish.

- ac24f80: A new Organization gets the sales channel of the store it was created on. A business registered
  through `POST /api/v1/organizations/register` is assigned exactly the request's resolved channel,
  also on a channel closed to anonymous visitors; without a request channel it gets the system
  default. A personal Organization provisioned for an individual registration is assigned the
  channel passed in `PersonalOrganizationProvisionInput.salesChannelId` (the system default when it
  is `null`), in the caller's transaction. Accepting an invitation leaves the Organization's
  channels unchanged.

  `PersonalOrganizationProvisionInput` (`@endora-commerce/mod-organizations/ports`) gains a
  required `salesChannelId: string | null`. A caller of `provisionFor` passes the channel of the
  store the account registers on, or `null`:

  ```ts
  // before
  await provision.provisionFor(em, { customerAccountId, email });
  // after
  await provision.provisionFor(em, { customerAccountId, email, salesChannelId: null });
  ```

- 248a9df: Every Organization is assigned the sales channels its members may use. A data migration assigns
  each existing Organization the system-default channel plus every channel it has orders on
  (`Migration20261018T104644OrganizationsChannelAccessBackfill`, idempotent, keeps earlier
  assignments). A registered business and a personal Organization are bound to the system-default channel
  when they are created. Customer sign-in and sign-out, password
  reset, e-mail verification, business registration and invitation acceptance are declared
  reachable whatever the sales-channel access rule decides.
- afaa86a: Operators manage which sales channels an Organization's members may use.

  - `GET`/`PUT /api/v1/admin/organizations/:id/sales-channels` (read with `customers:read` or
    `customers:manage`, write with `customers:manage`) answer the assignment with every channel option
    and replace the whole set through the kernel membership writer: one audit row per channel added or
    removed, the access cache dropped, the same set again a no-op. An id naming no channel is refused
    with 422 `VALIDATION_FAILED` on `salesChannelIds.<i>`.
  - `POST /api/v1/admin/organizations` (`customers:manage`) creates an Organization through the
    Command `organization.create` and assigns its channels in the same transaction; a duplicate tax id
    is refused with 409 `ORGANIZATION_TAX_ID_EXISTS`, as in registration.
    `GET /api/v1/admin/organizations/sales-channel-options` lists what the form chooses from.
  - Admin: a _Sales channels_ panel on the Organization page (read-only without `customers:manage`),
    a _New organization_ screen at `/organizations/new` with a button on the roster, and the palette
    action `new-organization`.
  - `OrganizationsModuleOptions.salesChannelMembership` now also takes `replaceChannelsForEntity` and
    `listChannelsForEntity`.

### Patch Changes

- 649fe8d: Documentation for sales-channel access (`specs/154-sales-channel-access/`), shipped in each
  package's `docs/` directory, English and Polish.

  - `@endora-commerce/mod-sales-channels`: the access rule (anonymous visitors only on channels open
    to them, customers only on channels assigned to their Organization), the _Open to anonymous
    visitors_ option, `GET /api/v1/storefront/sales-channel/access`, and a corrected multi-storefront
    section. The developer guide tells module authors to declare
    `config: { salesChannelAccess: 'open' }` on every provider callback their module receives
    (payment gateway notifications, carrier webhooks, provider return URLs) — such requests arrive
    without a session and are refused on a store closed to anonymous visitors otherwise — and
    describes `SalesChannelAccessPort`.
  - `@endora-commerce/mod-organizations`: the _Sales channels_ panel, the _New organization_ screen,
    which channel a new Organization gets, and that invitations change no channel.
  - `@endora-commerce/mod-carts`: one basket per store, and the `ORDER_SALES_CHANNEL_MISMATCH`
    refusal at order placement.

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
  - @endora-commerce/email-components@0.107.0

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

- bdb823b: `demo reset` withdraws a demo that has been used, in one transaction, and refuses to delete
  financial records unless it is told to.

  **What was wrong.** `demo reset` exited 1 as soon as the demo buyer had placed one order on credit
  (`credit_limit_reservations_credit_limit_fk`) or saved one address (`addresses_organization_fk`).
  The refusal came after the demo payment methods, the delivery methods and the buyer were already
  gone, so checkout was left broken. A reset that did go through left the demo organisation's
  orders, carts and quote requests naming an organisation that no longer existed.

  **A reset is now one transaction** (`@endora-commerce/platform`). The dispatcher opens it, builds
  the composition over it and hands it to every module's demo body as that body's own
  `EntityManager`. A refusal anywhere in the run — the composition's withdrawal, a module's, a
  foreign key from a table of your own — changes nothing. `demo seed` is unchanged.

  - **Breaking for a module's `demo.reset` body and for a composition's `withdraw`**: write through
    the `EntityManager` you are handed (`em.nativeDelete`, `em.execute`), not through
    `em.getConnection().execute(…)`. The bare connection carries no transaction: the statement runs
    on a second connection, cannot see what the reset has already deleted, and waits on rows the
    reset has locked. `@endora-commerce/mod-catalog`'s reset and every statement of
    `@endora-commerce/demo-composition` were moved accordingly.
  - **Breaking for a demo composition**: declare `withdrawsInsideTransaction: true` on the object
    `createDemoComposition` returns. A reset over a composition that does not is refused before it
    starts — which is what happens to `@endora-commerce/demo-composition` 0.104 under this platform;
    the two are released in lockstep and the composition's peer range is the exact platform version.
  - The transaction is `REPEATABLE READ`, so what the reset counts and what it deletes are one
    snapshot; `lock_timeout` (60 s) and `idle_in_transaction_session_timeout` (120 s) are set on it;
    and while it runs, anything in its async context that asks the pool for a second connection is
    refused immediately with "a reset body wrote outside the reset transaction". A body that brings a
    database client of its own is ended by the idle bound instead of hanging.
  - Every refusal — the composition's, a module's, the database's (an integrity constraint, a
    snapshot conflict, a lock wait) — is printed as a message saying what refused and that nothing
    has been changed, without a stack. An unanticipated failure keeps its stack and says the same.
  - `DemoRunFailedError` says "nothing was changed" for such a run instead of telling the operator
    to clear half-written rows away.

  **What using the demo left behind is withdrawn first** (`@endora-commerce/demo-composition`):
  orders with their shipments, stock allocations (the stock they held is released) and credit
  reservations, return cases, carts, quote requests, shopping lists, comparisons, addresses, API
  keys, webhooks, sessions, two-factor enrolments, newsletter and push subscriptions, analytics
  events, price-list assignments, promotion uses (the usage counters they spent are given back),
  promotions restricted to that organisation, Sales Opportunities opened for it, and the accounts
  that joined it. **These rows are deleted, not re-pointed.** Only rows of the demo organisation
  are matched — it is found by the tax id the demo gives it — so another organisation on the same
  instance loses nothing, and neither does a row with no organisation, such as a guest's cart. The
  audit trail, the e-mail delivery log and administrators' notification history are kept.

  A module that is **switched off** does not exempt its rows: they are withdrawn when the module's
  tables exist, whether or not it is active. A reset with CRM off used to stop at `organizations`;
  it now completes, and leaves only CRM's three demo tags, which a reset with CRM on removes.

  **Breaking: the reset refuses when the demo organisation holds financial records.** It exits 1
  before deleting anything and prints how many of each it found. What counts:

  - a payment whose status is `paid`, `refunded` or `partially_refunded`;
  - an invoice of kind `invoice` or `correction`, or of any kind that carries a KSeF reference
    number or an external document reference, or that has an accounting-system row;
  - any row of `invoice_ledger_deliveries`, `invoice_ledger_document_maps` or
    `invoice_ledger_client_maps`;
  - a refund, and a refund settled against the credit limit (`credit_limit_return_topups`).

  A payment still `awaiting_payment`, `deferred` or `failed`, and a pro-forma invoice or delivery
  note with no external reference, do not count: they are what an order placement opens and are
  withdrawn with the order, so a demo on which orders were placed and nothing was paid resets
  without the flag. To delete the financial records with the rest:

  ```
  pnpm run cli demo reset --force-delete-financial-records
  ```

  The flag is read from that command line only — no environment variable, no setting — and forces
  nothing else: the production guard and every foreign key apply as before. An automated job that
  resets a used demo needs the flag on its command line.

  The reset also stops before touching anything when another organisation has been filed under the
  demo one — detach or delete the sub-organisation and run it again.

  New exports of `@endora-commerce/platform/demo`: `DemoResetRefusedError` (thrown by a composition
  to decline a reset; printed as its message, without a stack) and
  `DEMO_FORCE_DELETE_FINANCIAL_RECORDS_FLAG`. `DemoCompositionInput` gains the optional
  `deleteFinancialRecords`.

  `organizations`' own demo withdrawal now removes the invitations sent from the demo organisation
  and the sales representatives assigned to it before removing the organisation, and reports both
  counts beside `Organization`.

  Promotion counters: a redemption made before its promotion had a global limit bumped no counter,
  and nothing records that, so it is subtracted like the others; a real promotion's counter can end
  up lower than the real uses made since, never below zero.

  `@endora-commerce/cli`: the install and `new instance` closing messages mention the refusal and
  the flag beside `demo reset`.

  The getting-started, upgrade and CRM documentation pages say what the reset now does.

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
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/platform@0.104.0
  - @endora-commerce/email-components@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/email-components@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Minor Changes

- 08192f0: **An administrator always holds a role, and one without a role is refused.** An administrator's
  permissions and the organizations they reach are both read off the role the account holds. An
  account with no role used to be treated as reaching every organization; it now reaches none and is
  refused by name.

  **After upgrading, an administrator account that has no role is refused until it is given one.**
  Accounts are deliberately not given a role by the upgrade — any default would grant access nobody
  chose. The instance logs a warning at every boot naming how many accounts are affected. To repair
  one:
  - from the Admin UI, on the Users screen, choose a role for the account; or
  - from the command line, which is the way when no administrator can sign in:
    `pnpm run admin:create -- --email=<their e-mail> --password-stdin --first-name=<f> --last-name=<l> [--role=<code>]`.
    The command updates the existing account, sets the password it is given and assigns
    `platform_admin` unless `--role` names another role.

  What an operator sees for such an account: every permission-gated admin route answers 403
  `ADMIN_ROLE_REQUIRED`, and so does the first read of organization data on any other route. The
  account can still sign in, read `GET /api/v1/admin/me` (which answers `role: null`) and sign out.

  **Every instance has the platform-administrator role.** `platform_admin` — shown as _Platform
  administrator_ / _Administrator platformy_ — holds every permission. Installing
  `@endora-commerce/mod-admin-roles` creates it and every boot ensures it exists with full access, on
  an instance with or without demo data. It cannot be deleted (409 `ADMIN_ROLE_PROTECTED`), whether
  or not anybody holds it, and withdrawing the demo data no longer removes it. The role code is
  unchanged; an operator's own rename of the role is kept.

  **The admin surface no longer produces an account without a role.**
  - `POST /api/v1/admin/admin-users` requires `adminRoleId`; without one it answers 400
    `ADMIN_USER_ROLE_REQUIRED`. A client that created accounts and assigned the role afterwards must
    send the role with the create.
  - `PATCH /api/v1/admin/admin-users/:id` with `adminRoleId: null` answers 400
    `ADMIN_USER_ROLE_REQUIRED`. A role is changed for another, never cleared.
  - The Users screen requires a role when creating an account and offers no "unassigned" choice for
    an account that has one.

  For code that consumes the packages:
  - `ERROR_CODES` gains `ADMIN_ROLE_REQUIRED` (declared by `admin_roles`) and
    `ADMIN_USER_ROLE_REQUIRED` (declared by `admin_users`), each with an `en` and a `pl` sentence.
  - `PermissionReadPort` (container name `permissionService`) gains
    `resolveRole(adminUserId): Promise<AdminRoleResolution>`, which answers `{ role }` or
    `{ refusal }`. An implementation of the port must add it.
  - `hasPermission` on that service **throws** the 403 `ADMIN_ROLE_REQUIRED` refusal for an active
    administrator with no role, where it used to answer `false`. An unknown or inactive
    administrator is still `false`.
  - `AdminTenantScope`'s confined member gains an optional `unresolved: Error`.
    `adminTenantScopePort.resolveForAdmin` no longer answers `{ allowAll: true }` for an id that
    names no live administrator or for an administrator with no role: it answers
    `{ allowAll: false, allowedOrganizationIds: [], unresolved }`, and the platform's tenant guard
    raises `unresolved` on the first tenant-scoped read.
  - `@endora-commerce/mod-admin-roles` exports an `installHook`.

### Patch Changes

- f052b7f: **Tenant isolation fix for scaffolded instances — upgrade.** Every instance scaffolded from the
  published packages up to and including 0.102.0 is affected. In such an instance requests were not
  confined to the organization of the customer or API key making them, and an admin's scope was not
  resolved from the admin's role: every request ran in the platform's system tenant scope, and
  audit entries written through the Command Bus did not record the acting admin. The fix is to
  upgrade; nothing in the instance has to be edited.

  **Upgrade all `@endora-commerce/*` packages together.** The platform reads the admin's scope
  from a port `@endora-commerce/mod-organizations` registers from this version on. With the
  platform upgraded and that package left behind, every admin — a platform administrator included —
  is confined to no organization and organization-scoped screens are empty; the platform logs a
  warning at boot naming `adminTenantScopePort` when that is the case.

  `composeApp` used to leave the actor → tenant-context mapping to its caller and fall back to a
  system context when none was supplied, which is what an instance's entry point does. The mapping
  is the platform's own now and every composition gets it:
  - a customer is confined to its organization, widened to that organization's subtree only for an
    account with roll-up enabled;
  - an admin gets the scope its role resolves to — every organization, or the organizations
    assigned to a sales representative;
  - an API key bound to an organization is confined to that organization and its service account;
  - system scope remains for a request that identifies nobody (anonymous traffic, an unbound API
    key) and for work with no request at all.

  It fails closed. A composition that does not register the ports the mapping reads confines
  rather than widens: a customer stays on its own organization and an admin reaches no
  organization. The same holds for an admin while `organizations`, `admin_users` or `admin_roles`
  is absent: the admin holds no organization, routes over global data keep answering, and a route
  that reads organization data answers 503 `MODULE_DISABLED` naming the absent module.

  A browser may hold an admin session and a customer session at once — an operator who is also
  signed in to the storefront, and every request made while impersonating a customer. The route
  decides which of the two a request runs as: an admin route runs in the admin's scope and a
  storefront route in the customer's, whichever cookies are present. Admin screens are therefore
  unaffected by a customer session in the same browser.

  For a host that composes the platform itself:
  - `ComposeAppOptions.buildTenantContext` is still accepted and should normally be omitted. A
    supplied mapping is now refused, and the request fails, when it answers a customer or an API
    key bound to an organization with a `system` or `all` context, or an admin with a `system`
    context.
  - `@endora-commerce/mod-organizations` registers a new port, `adminTenantScopePort`
    (`AdminTenantScopePort` and `AdminTenantScope` in `@endora-commerce/contracts`):
    `resolveForAdmin(adminUserId)` answers `{ allowAll: true }` or
    `{ allowAll: false, allowedOrganizationIds }`. The platform reads it by container name; a
    composition that replaces `organizations` should register its own.

- f2a2dca: A newly created organization is stored with the tree path of a root, `/<id>/`, and the tree
  service no longer trusts a stored path it cannot read.

  **Who is affected.** Any instance holding organizations that were created by company registration,
  as the personal organization of a B2C account, or by the demo seed, and never re-parented since.
  Those rows were stored with an empty `organizations.path`.

  **What was wrong for such an organization.**
  - Its subtree was read too wide. That affects `GET /api/v1/admin/organizations/:id/subtree`,
    sales-rep subtree assignment, and the scope of a customer account with `subtreeRollupEnabled`.
  - `POST /api/v1/admin/organizations/:id/parent` refused every move with
    `422 ORGANIZATION_TREE_INVALID` (`cycle`).

  **What changes.**
  - The `Organization` entity assigns the root path on create.
  - A new migration, `Migration20261003T184802OrganizationsRepairEmptyPaths`, runs on the next
    `endora upgrade` or `pnpm run setup`. It rewrites `path` from the `parent_id` chain for every row
    where the two disagree and bumps that row's `version`; a row that was already right is not
    written.
  - `OrganizationTreeService` judges a stored path before using it (`isReadableTreePath`, exported).
    For an organization whose path is empty or malformed, `subtreeIds` and `subtreeNodes` answer
    that organization alone, `ancestorIds` answers none, and a re-parent involving it is refused with
    `409 ORGANIZATION_TREE_INVALID` and the new token `path_unreadable`, whose `details` name the
    organization. The token has its sentence in English and Polish.

  **If any customer account on your instance has `subtreeRollupEnabled` set, apply this release.**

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
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- 489a0b6: Documentation: migrations are now named by the file that actually ships. The pages cited
  migrations by a retired numbering (`024_settings_init.ts`, "migration 102", `080_returns_init.ts`
  and others), which matches no file in any package. Each reference now gives the real
  timestamped filename, such as `20260611T140346_catalog_product_value_overrides_init.ts`, and
  says which module owns it where that is a different module. The organizations page also no
  longer claims that the `suspended` → `blocked` migration writes an audit-log entry: it writes
  an explanatory `blocked_reason` on each remapped row.
- 489a0b6: Documentation: two pages said their wiring was done in `composition.ts`. The megamenu module
  registers its CMS and asset reference scanners in its own boot hook, and the promotions gate on
  organization status is a required `PromotionService` argument that the `promotions` module wires
  to `organizationReadPort.loadEffectiveOrganization`, not a raw SQL lookup.
- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [255b60b]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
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

## 0.100.2

### Patch Changes

- 54c7417: Documentation comments only: the demo-data notes in these modules now point at `@endora-commerce/demo-composition`, where the cross-module demo wiring they describe lives, instead of a file path in the platform repository's host. No behaviour or export changes.
- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2
  - @endora-commerce/email-components@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1
  - @endora-commerce/email-components@0.100.1

## 0.11.4

### Patch Changes

- 4b1844c: Reword a manifest comment: `delivery_methods` and `payment_methods` are
  described as optional modules. No behaviour change.
- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.11.3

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
  - @endora-commerce/platform@0.13.3

## 0.11.2

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.11.1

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
  - @endora-commerce/platform@0.13.1

## 0.11.0

### Minor Changes

- b8ad861: Sales-rep assignment and organization parentage are platform-admin writes — a scoped admin now gets `403`

  **If your operator has a scoped admin role that assigns sales representatives or moves
  organizations in the tree, this release makes those calls fail with `403 FORBIDDEN`.**
  Three route handlers changed; no entity, service, DTO or migration did.
  - `POST /api/v1/admin/organizations/:organizationId/sales-reps`
  - `DELETE /api/v1/admin/organizations/:organizationId/sales-reps/:adminUserId`
  - `POST /api/v1/admin/organizations/:id/parent`

  All three were gated on a `requireAdmin(...)` permission code alone, and a permission code is
  not a tenancy boundary. `OrganizationSalesRepAssignment` is the table that _defines_ an
  `allowed-set` actor's `allowedOrganizationIds`, and `Organization.parentId` is what the
  roll-up capability expands over, so an actor resolving to `allowed-set` could widen **its own
  authority**: measured at `[orgA] → [orgA, orgB]` by one self-assignment (answered `201`) and
  again by one re-parent (answered `200`). Both entities are `@GlobalEntity` and correctly so —
  the assignment table cannot be `@OrgScoped` without circularity — so no classification and no
  column filter could reach either write.

  What changes for a consumer, in the order you will meet it:
  - **The three routes require `mode: 'all'`.** A platform admin and a `system` caller are
    unaffected and keep writing across organizations exactly as before. An `allowed-set` or
    `single-org` actor is refused `403 FORBIDDEN` with a message naming no organization.
  - **The refusal is categorical, including for the actor's own organization.** Assigning a
    second representative to an organization you already hold still edits the graph that decides
    who holds what. The graph is the boundary, not an operation inside it.
  - **The gate answers before the existence lookup**, so the refusal does not depend on the
    organization or the admin user being there, and the response is the same either way.
  - **Only the routes moved.** `SalesRepAssignmentPort.assign` / `.unassign` are unchanged, so an
    ERP import or an install hook calling the exported service — `comarch_xl`'s contractor apply
    is one — keeps working under its own `system` scope.

  `minor` rather than `major` because no package in this repository leaves `0.x` yet; in a `0.x`
  series a minor already takes every caret dependent out of range, which is the consumer-facing
  meaning of the break.

  Implements D-260's rule that a write which changes the acting principal's own authority cannot
  be authorised by that authority. The idiom is this module's own credit-inheritance-mode
  handler, which already required `mode: 'all'` on the weaker argument of a money-behaviour
  switch.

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

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2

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

## 0.9.1

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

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

## 0.8.0

### Minor Changes

- 72013ed: Published `OrganizationTaxProfilePort`, and moved the error envelope's assembly into the
  platform.

  **`@endora-commerce/contracts` gains `OrganizationTaxProfilePort`.** It described the
  `organizationTaxProfilePort` container name and was declared by
  `@endora-commerce/mod-organizations/backend`, so a consumer resolving that port had to name
  the provider's own package to spell the type — which is the reach a port exists to remove,
  and which `@endora-commerce/platform` may not write at all. The declaration is unchanged
  member for member.

  ```diff
  -import type { OrganizationTaxProfilePort } from '@endora-commerce/mod-organizations/backend';
  +import type { OrganizationTaxProfilePort } from '@endora-commerce/contracts';

   const taxProfile = lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort');
  ```

  **`@endora-commerce/mod-organizations/backend` no longer exports it**, and that is the
  breaking half. A re-export was written and withdrawn: a barrel re-exporting a name whose
  source is another package makes _"does this barrel carry an entity class by name"_ unknown
  rather than false, which D-168 may not be wrong about, and two spellings for one type is the
  shape this repository removes rather than adds. Change the specifier; the type is
  unchanged.

  **`@endora-commerce/platform/composition` gains `composeErrorEnvelopeOptions` and loses
  `createRequestLanguageResolver`.** The two callbacks a composition root passes to
  `registerErrorEnvelope` — the language ladder and the translation lookup — were assembled
  by each root itself, identically, in twenty lines apiece. They are one function now, and
  what a root supplies is only what a root knows: its own resolved error-code routing table
  and the two container names the callbacks read.

  ```diff
  -errorEnvelope: {
  -  errorTranslationTargets: routing.targets,
  -  resolvePreferredLanguage: createRequestLanguageResolver({
  -    adminPreferredLanguage: async (id) =>
  -      (await adminUserReadPort().findById(id))?.preferredLanguage ?? null,
  -  }),
  -  translateErrorMessage: async ({ moduleId, key, language, originalMessage, params }) => {
  -    const t = await i18n().translate(moduleId, key, language, params);
  -    return t === `${moduleId}.${key}` ? originalMessage : t;
  -  },
  -},
  +errorEnvelope: composeErrorEnvelopeOptions({
  +  errorTranslationTargets: routing.targets,
  +  adminUserReadPort: () => identityPorts().adminUserReadPort,
  +  translate: () => cradle().adminI18nService,
  +}),
  ```

  `createRequestLanguageResolver` is off the barrel because no composition root constructs it
  any more; the ladder it builds is unchanged and is now built inside the assembly. If you
  called it directly, call `composeErrorEnvelopeOptions` instead. Both are on `./composition`,
  which is host-internal — no module may name it — so this affects a host and never a module.

- 6e037cd: The module declares its demo data: `manifest.demo` creates the buying organisation the demo shop
  trades with, and withdraws it again.

  `endora demo seed` now reports `organizations` by name with what it created, and `endora demo
reset` removes it. Both bodies are reached by a relative `await import()` from the manifest, so
  nothing is loaded by the processes that merely compose the platform, and the module gained no
  `exports` subpath, no `files` entry and no manifest `dependencies` entry.

  **The withdrawal changed, and on this table it is the sharpest repair in the batch.** The host's
  demo reset cleared `organizations` with a `truncate … cascade`, and an organisation is the tenant
  every buyer, address, cart, quote request and order hangs off — so one word took a developer's
  entire test tenancy with it, silently, on every seed. The reset now deletes only the tax id
  `seed` assigns.

  **The demo buyer and the demo credit limit are not this module's demo data.** Each is another
  module's row against this one's, so each stays with the instance composition.

  Seeding twice creates nothing the second time and reports the same count.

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

## 0.7.0

### Minor Changes

- f11ccdb: `customers`, `organizations` and `sales_channels` ship their admin screens, and two icon names
  join the allowlist.

  **Three packages' `./admin` subpath gains `routes` and `nav`, and two of them gain the subpath
  itself.** `@endora-commerce/mod-sales-channels/admin` already exported `contributions` with a
  `zones` array and nothing else; it now declares its screens there too. `@endora-commerce/mod-customers`
  and `@endora-commerce/mod-organizations` had no `./admin` subpath at all and now declare one.
  Eight routes and six sidebar entries between them, at the paths and codes the hand-written host
  registrations carried. The exported symbol is the same one every other module package uses —
  `contributions`, an `AdminContributions` object, and nothing else — so a consumer already
  reading `sales_channels`' zones needs no edit.
  - `@endora-commerce/mod-customers` — **new `./admin` subpath**, exporting `contributions`.
    `/customers` (the landing route), `/customers/online` and `/customers/:id`, all on
    `customers:read`, which is the code every `GET` behind them enforces; the detail screen keeps
    gating its block, unblock, impersonate, delete and restore controls on `customers:manage`
    inside itself. Two sidebar rows, in the `customers` section at weights 100 and 200. The detail
    screen is reached from the roster and has no row of its own. `CustomerDetail` renders the
    `customer.detail.after` zone, which is unchanged.
  - `@endora-commerce/mod-organizations` — **new `./admin` subpath**, exporting `contributions`.
    `/organizations` and `/organizations/:id`, both on the **any-of pair**
    `['customers:read', 'customers:manage']`, which is what
    `requireAdminAny(['customers:read', 'customers:manage'])` enforces on every organization
    endpoint. `AdminNavDeclaration.requiredPermission` and `AdminRouteDeclaration.requiredPermission`
    both take a `PermissionRequirement`, so the pair is declared rather than collapsed: naming only
    the read code hides the screen from a role holding just `customers:manage`. One sidebar row, in
    the `customers` section at weight 300. `OrganizationDetail` renders the
    `organization.detail.after` zone — four modules contribute there — and that is unchanged.
  - `@endora-commerce/mod-sales-channels` — `/sales-channels` and `/sales-channels/:code` on
    `sales_channels:read`, and `/sales-channels/new` on `sales_channels:write`. **That last one is a
    behaviour change for a consumer rendering these routes**: the create form is a screen whose only
    purpose is a write, `POST /api/v1/admin/sales-channels` enforces `sales_channels:write`, and the
    module's own `new-sales-channel` palette action already advertised that code. It was ungated
    while the route was the admin application's, so an operator holding only `sales_channels:read`
    could open a form whose save then refused; the roster's _+ New channel_ button is gated on the
    same code in this release, so the dead end is closed at both ends. `credentials` ships the
    identical split for `/credentials/new`. One sidebar row, in the `channels` section at weight 100.
    `SalesChannelEditPage` renders the `sales_channel.editor.after` zone, which is unchanged.

  **`@endora-commerce/contracts` — two members join `KnownIconNameSchema`: `Building2` and
  `Store`.** They are the glyphs the admin application drew for `/organizations` and
  `/sales-channels` by hand. A contribution names its icon rather than importing it, so a name that
  is not on the allowlist degrades to the fallback; adding them is what keeps the two rows looking
  as they did. Widening an enum is additive for a consumer validating against it and breaking for
  one exhaustively switching over `KnownIconName` — there is no such consumer in this repository.

  **`@endora-commerce/admin-kit` — `resolveIcon` answers for both new names.** `ICON_MAP` gains
  `Building2` and `Store`; the function's signature is unchanged and every existing name resolves
  exactly as before.

  **`@endora-commerce/mod-customers`, `@endora-commerce/mod-organizations` and
  `@endora-commerce/mod-sales-channels` ship new i18n keys, and `@endora-commerce/mod-i18n` loses
  six.** `nav.customers.label`, `nav.customersOnline.label`, `nav.organizations.label`,
  `nav.salesChannels.label` and the two new actions' `label`/`description` pairs are in the three
  modules' own `i18n/{en,pl}.json`; `appShell.nav.customers`, `appShell.nav.customersOnline`,
  `appShell.nav.organizations`, `appShell.nav.salesChannels`,
  `appShell.palette.sub.customerAccounts` and `appShell.palette.sub.storefrontChannels` are removed
  from the shared bundle in both shipped languages, nothing rendering them any more. **A consumer
  resolving one of those six keys out of the `core` namespace will get a raw key**; each has a
  module-namespaced replacement above.

  **`organizations` and `sales_channels` declare a new palette action each.**
  `open-organizations` (`/organizations`, `customers:read`) and `open-sales-channels`
  (`/sales-channels`, `sales_channels:read`) replace hand-written rows in the admin's own palette
  table — copies the server was never asked about, which went on advertising the screens whatever
  the effective enabled-set said. One narrowing comes with `open-organizations`:
  `ModuleActionSchema.requiredPermission` is a single string, so it names `customers:read` and a
  role holding only `customers:manage` loses the palette entry while keeping the sidebar one.

- 94e8f3f: Publish `OrganizationTreeService`, `TargetValidatorDeps` and `StorefrontDeps`
  from each package's `./backend` subpath.

  The composition root contributes these shapes and must name their types. It
  reached the source files by relative path, which is `TS6059` under the
  backend's build `rootDir` — even for an `import type`, since a type-only
  import still joins the program — so `pnpm --filter backend run build` was red
  and the production image could not be built.

- cf97e05: The organization approval and rejection e-mails are sent in the recipient's language.

  Both were composed as hard-coded Polish sentences inside
  `OrganizationModerationService` and handed straight to `EmailMailerPort.send` with no
  code, no template and no language, so a buyer on an English sales channel received
  Polish unconditionally.

  The module now declares two transactional e-mails, `organization_approved` and
  `organization_rejected`, ships `en-US` and `pl-PL` content for both, and routes the two
  messages through `templateEmailPort`, which resolves the language from the
  system-default sales channel and falls back to `en-US`. English is the primary copy and
  the fallback tier; the Polish is the copy these messages already shipped.

  `OrganizationModerationService`'s constructor takes an eighth argument, the
  `TemplateEmailPort` adapter. It is optional and defaults to the no-op, so an existing
  caller keeps compiling and keeps sending — through the English in-code builders, which
  remain as the tier reached when the platform holds no definition for a code.

- efa4111: Six more modules become workspace packages (feature 080, T040b batch five):
  `admin_actions`, `admin_roles`, `admin_users`, `megamenu`, `organizations` and
  `price_lists`. Each ships `dist` and resolves through its own `exports` map — the
  root for its manifest, `./backend` for `registerModule` plus the `entities`
  array, `./migrations` for its migration classes where it owns any — exactly as
  the fifty-three packages before them.

  **`@endora-commerce/mod-organizations` publishes a `./ports` subpath.** It is
  type-only: `tsc` emits `export {};`, and it is where a consumer names
  `PersonalOrganizationProvisionApi` and `PersonalOrganizationProvisionInput`
  instead of reaching into the owner's directory.

  ```ts
  import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
  ```

  The implementation stays behind the container name
  `personalOrganizationProvisionPort`, resolved with `lazyPort`, so the gate that
  answers 503 `MODULE_DISABLED` when `organizations` is switched off is still the
  registration and not a call anyone has to remember to write.

  **Three packages publish a runtime binding by name, beside the `entities`
  array.** D-168 keeps entity classes off `./backend`; these are not entities, and
  each is exported because a host program must hold the _same_ copy the platform
  composed rather than a second one evaluated from source (D-160.6.1):
  - `@endora-commerce/mod-admin-roles/backend` — `PermissionCatalogueService`,
    `listAssignablePermissionCodes`, and the inventory scanner
    (`ConstantResolver`, `defaultScanRoots`, `scanEnforcedPermissionCodes`,
    `scanEnforcedPermissionGates`). The acceptance instance probe and
    `check:action-route-permissions` read them.
  - `@endora-commerce/mod-price-lists/backend` — `DefaultPriceListMigrator`,
    `DEFAULT_PRICE_LIST_ID` and `PriceListService`. The development catalog seed
    runs the migrator; a second copy would `em.create` a `PriceList` class the ORM
    never registered, which fails at the first insert rather than at load.

  **Nothing about a module's behaviour changed.** No manifest `dependencies` array
  moved, so the migration order is the same function of the same inputs: the
  committed registry's `(moduleId, className)` declaration sequence and its
  computed execution sequence are byte-identical to the merge base over all 164
  entries.

### Patch Changes

- d7dca40: Error-code ownership: `organizations` declares the eight codes it owns and ships its first i18n
  bundle.

  `CANNOT_REVOKE_LAST_ADMIN_INVITE`, `EMAIL_ALREADY_IN_ORGANIZATION`,
  `EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION`, `ORGANIZATION_HAS_CHILDREN`, `ORGANIZATION_SUSPENDED`,
  `ORGANIZATION_TAX_ID_EXISTS`, `ORGANIZATION_TREE_INVALID` and `ORG_OWNER_DEPLETION` move from
  `@endora-commerce/mod-i18n`'s manifest to `@endora-commerce/mod-organizations`'. For a consumer the
  observable difference is **which bundle answers for them**: the sentences are no longer served from
  the platform bundle and are now in this module's own `i18n/{en,pl}.json`, so a deployment that
  ships `@endora-commerce/mod-organizations` gets them and one that does not gets the raising code's
  own English. Two of the eight are raised by another module — `ORG_OWNER_DEPLETION` by
  `@endora-commerce/mod-customers` and `ORGANIZATION_SUSPENDED` by `@endora-commerce/mod-orders` — so
  for those two the sentence and the raise now ship in different packages.

  Five of the eight arrive with prose written for the first time; they carried a machine-shaped
  restatement of their own code (`"Organization Suspended."`), which is deleted rather than moved.
  `ORG_OWNER_DEPLETION` had no sentence in either language and now has one.

  **Three token sub-keys are new and are the ones the error envelope actually reads.** Every raise of
  `ORGANIZATION_HAS_CHILDREN` and `ORGANIZATION_TREE_INVALID` carries a `details.code`, so the
  envelope looks up `errors.<CODE>.<token>`: `errors.ORGANIZATION_HAS_CHILDREN.has_children`,
  `errors.ORGANIZATION_TREE_INVALID.cycle` and `errors.ORGANIZATION_TREE_INVALID.max_depth_exceeded`.
  Until now only the base keys existed and neither code rendered a translated sentence at all.

  **The 422 `ORGANIZATION_TREE_INVALID` depth response now carries `details.maxDepth`** beside its
  `code`, a number. It carried the token alone before, while the English message named the bound —
  so a translated sentence had no way to say how deep is too deep. This is additive; the member is
  `maxDepth` and never a second `code`, which is the refusal token.

  **`cycleRefusal()`, `maxDepthRefusal(maxDepth?)` and `hasChildrenRefusal()` are new exports** of
  `@endora-commerce/mod-organizations/backend`'s `services/organization-tree-service.js`. They are the
  refusals the tree rules and the admin delete route already threw, extracted as pure functions for
  the reason `@endora-commerce/mod-admin-roles`' `roleInUseRefusal` was: only a test that renders a
  real refusal against the bundle can see that the token, the key and the placeholder agree.

- 73da94f: Each of these packages now carries the unit tests that cover its own sources,
  and a `vitest` configuration and `test` script to run them.

  For a consumer the manifest is what changed: `vitest` joins `peerDependencies`
  and `devDependencies`, and `scripts.test` is `vitest run`. Both are rendered by
  `manifests:generate` from the package's own layer inventory, so they follow the
  test files rather than being declared by hand. Nothing exported moves: the test
  files are excluded from `tsconfig.build.json`'s emit and from the `files` list,
  so the published tarball is byte-identical apart from the manifest.

  Running them needs nothing but the package — that is the property that decided
  which files moved. A test that composes a backend server, reads a live Postgres
  or Redis, or names anything under `backend/` stayed where it was.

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
- Updated dependencies [4db867c]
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
  - @endora-commerce/email-components@0.7.0
  - @endora-commerce/platform@0.7.0

# @endora-commerce/platform

## 0.118.1

### Patch Changes

- @endora-commerce/contracts@0.118.1

## 0.118.0

### Minor Changes

- a7a9bd6: New `readRecordHistory` and `withoutCustomFields` on `@endora-commerce/platform/kernel`: one record's history from the audit log, with the values its module's own store kept for each entry (#1031, `specs/conventions/audit-state.md` §3). Nothing existing changes.
- bf8f9f4: **Breaking.** A merge of two organizations or two projects is refused with `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE` ("nothing says what a merge does with …") while a module that is on holds an undeclared reference in a table of an overlay module, or in a side table (`extends`) on the merged record whose key has another name than `organizationId` or `projectId`. Both were left out before, and their rows stayed on the archived record without a word. The refusal's `details.references` names the module, the entity and the property of each (#1984).

  Declare the table in `merge.participates` of the module's `manifest.ts`. For a table of an organization:

  ```ts
  merge: {
    participates: [
      { host: 'organization', key: 'my-notes', references: [{ entity: 'MyNote', property: 'organizationId', disposition: 'kept' }] },
    ],
  },
  ```

  For a table of a project:

  ```ts
  merge: {
    participates: [
      { host: 'project', key: 'my-project-notes', references: [{ entity: 'MyProjectNote', property: 'projectId', disposition: 'kept' }] },
    ],
  },
  ```

  `kept` leaves the rows on the archived record, as before. A disposition that moves them also needs a `phase` and a participant registered with `ctx.merge.participate`.

- 16ce667: `request.responseMessage()` answers a sentence of a module's bundle for a successful response, in the language the response is answered in: by key and parameters, or by a refusal code. It answers `null` when there is no such sentence, never a key (#2143).
- ec5cb3b: **Breaking.** The checker that decides a field's `writePermission` and a module's `readPermission` is now a required input of a composition. Without it a composition used to look the checker up in the current scope, found none inside a request, and refused every administrator as if they lacked the permission. An instance that composes through `composeApp` changes nothing. Code that builds these itself passes `permissionChecker: containerPermissionChecker(container)`, from `@endora-commerce/platform/composition`:

  - `new FormRegistry({ permissionChecker })` and `createSchemaExtensionReads({ permissionChecker, … })` throw when they are built without it;
  - a `FieldRuleCheckSource` of your own must carry `permissionChecker`;
  - registering a `fieldSlotHook` with `writePermissions` in a composition that mounts no form registry throws while the module registers, and a Command Bus that runs such a hook without a checker answers an error that names the hook's module, not `403 FIELD_WRITE_FORBIDDEN`.

  A checker that answers `undefined` because `admin_roles` is off still refuses a guarded write and leaves out a guarded read (#2202).

  `composeModuleForTest` asks the test's own container, so a test that supplies `permissionService` in `values` gets its answer.

- 4263807: An `afterCommit` handler is no longer told about a write that did not happen (issue #2252). When a Command changes nothing, for example an edit that sets the values already stored, the Command Bus writes no outbox row for it. Until now it wrote one with an empty `changedFields`. The `beforeCommit` hooks still run, and when one of them notes a write of its own (`noteAuditChanges`), the handlers are told as before.

  **If a deployment has its own `afterCommit` handlers:** one that relied on being called for an edit without changes is not called any more. This includes `product.update`, whose documentation promised such a call. A `beforeCommit` hook on the same action still sees every such edit. No handler that ships with the platform relied on it, and rows already waiting are delivered.

- e3f494c: A form layout text needs English only; any other translation language is optional, and each is held to its length (#2599). Layouts already stored stay valid.
- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- a5afebc: `demo reset` removes the files of the demo organization's return-case attachments and unclaimed uploads from object storage, after its transaction has committed. The report says how many files were removed and names each one it could not remove, with the reason. A demo composition may return `storedFiles` in its result, naming the module and the port that remove them; `@endora-commerce/mod-returns` publishes `returnStoredFilePort` for this.
- 7cb6474: `readRecordHistory` serves each entry's `callerSource`, the code the caller of the write named itself with. An entry recorded before 0.116.0 carries it as `stateAfter.source`; it is served from there, and the same value is not listed again as a changed field (#2720).
- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 5ca35c2: New `sendOfficeEmailCopies` in `@endora-commerce/platform/kernel`: sends the addresses of a `string_list` setting their copies of an e-mail to a customer.
- 40c6236: `createStorefrontAddressResolver(readSetting, storefrontBaseUrl)` and `storefrontAddressFor(readSetting, salesChannelId)` on `./kernel`: one rule for the address of a channel's shop, `sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`. A setting that is not a usable `http(s)` address is passed over and logged once per channel; an unusable `STOREFRONT_BASE_URL` is logged once too and never put into a link.
- 26ac744: **Breaking.** `salesChannelMembershipPort.addToChannel` can leave a product off a sales channel: it answers `{ changed: false, admissionRefusals: [...] }` when another product of that channel has its URL key. `changed: false` alone still means that the product was a member already, so a module or connector that adds products to channels has to read `admissionRefusals`, or pass `onAdmissionRefused: 'refuse'` to get `409 URL_KEY_TAKEN` instead. `addManyToChannel` and `copyMemberships` answer the same field. `replaceChannelsForEntity` can now throw `409 URL_KEY_TAKEN`, and then changes nothing.

  The owner of an entity type can refuse single entities that would join a sales channel: a module registers a check on `salesChannelMembershipAdmissionChecks` from a boot hook. `salesChannelMembershipPort` has a new method `admissionRefusals` that asks without writing, and `listChannelsForEntity` takes `{ em }` to read in the caller's transaction. A move to the default channel is refused with `409` when that channel does not accept the entity.

- A membership admission check can have a `prepare` method. The kernel calls it once, before `refusals`, when one transaction adds entities to several sales channels, so that the check takes the locks of all of them in one order.
- 20afdcc: New `runAsAnonymous` in `@endora-commerce/platform/kernel`: the `preHandler` of a route that serves whoever a token, a password or a new account names, not whoever is signed in where the request is made (#3397). It drops the request's actor and derives the tenant context again. Declare it on such a route of your own module.
- 8440cff: The API description (`GET /api/v1/_openapi.json`) lists the parameters and the request body of a route, taken from the Zod schemas the route checks the request with (#3432). It used to list the address and the method alone. Path parameters are listed for every route. Default values and examples are never written out. A route the document cannot describe in full is marked `x-request-described: false`: it may accept more than it lists.

  New for the author of a module: the route option `config: { request: { body, query, params } }` names the schemas a handler parses by itself, so that the document can publish them. Nothing is validated with it, and a route without it works as before.

- 32ea4ec: `AuditRedactionPort.redact` takes two optional inputs, `subjectPersonalOrganizationId` and `networkDetailsOutsideTargets: 'subject-caused'` (#3585). With them, the IP address and the user agent are erased on every audit row the subject caused, on whatever record the row sits, by one rule: no administrator named as the actor, and the subject as the acting customer, as the impersonated customer, or as the customer actor of a `tenant.escape_hatch` row; or, on a row naming nobody, the subject's account or its personal organization. Rows beyond the named targets are found by equality on the subject's id, and on them only `ip_address` and `user_agent` are rewritten; their state, action, object and time stay byte-identical. This covers `tenant.escape_hatch` rows recorded from 0.102.0 until 0.116.0, rows a customer's own Commands recorded from 0.111.0 until 0.116.0, and rows written before 0.110.0, which name no acting customer. Either input is refused unless `subjectActorAccountId` is the subject; the personal organization must be one of the `organization` target's ids. Without them, `redact` behaves as before. `AuditRedactionResult` is unchanged, and `rowsChanged` counts both selections; the `audit.redacted` row gains `outsideTargets: { rowsInScope, rowsChanged }`. The redaction writes `audit_log_entries` only.

  A new core migration adds the partial index `audit_log_entries_customer_network_idx`. It holds a `share` lock on `audit_log_entries` while it builds, so writes to that table wait; stop every API and worker process first. On a large table, build it beforehand under the same name, and the migration takes it over:

  ```sql
  create index concurrently if not exists "audit_log_entries_customer_network_idx" on "audit_log_entries" ((coalesce(
    "actor_customer_account_id"::text, "impersonated_customer_account_id"::text,
    case when "action" = 'tenant.escape_hatch' and "state_after"->'actor'->>'kind' = 'customer' then "state_after"->'actor'->>'id' end)))
  where "actor_admin_user_id" is null
    and ("actor_customer_account_id" is not null or "impersonated_customer_account_id" is not null or "action" = 'tenant.escape_hatch')
    and (("ip_address" is not null and "ip_address" <> '[erased]') or ("user_agent" is not null and "user_agent" <> '[erased]'));
  ```

  A concurrent build that fails leaves an invalid index under that name: drop it and build it again.

- f9916d1: New `changedRecordValues` and `recordedNamesOnly` on `@endora-commerce/platform/kernel`: what a module needs to keep the values of a change in a table of its own and to serve only names from the audit entry (#3627, `specs/conventions/audit-state.md` §3). Nothing existing changes.
- 88e2273: `readRecordHistory` serves every record history in the platform's own modules, so it takes three things more, all optional: `shows` (entries a reader is not shown at all, left out before paging), `nameAdmins` (what the administrators who acted are called) and `RecordValueChange.holdsEveryName` (a store row that holds a value for every name of its entry). A stored side without values no longer turns an absent state into an empty one (#3628).
- 470fd2f: On `/platform/modules` a module that others need, or that needs one that is off, has a disabled switch with the reason beside it, instead of a confirmation that always ended in `409` (#3838). `ModulePresence` gains the optional `activationBlockedBy`: the modules a flip would be refused for, by the rule the refusal uses.
- 7c930a2: _Settings → Groups_ lists the groups by the names the Settings page uses, and a rename of a module's group shows on both pages and stays after a restart (#3869). The operator's name is kept in the new column `setting_groups.custom_name`; `name` stays the declared one. The setting group answers of the admin API carry the name in force in `name` and, only while a module's group is renamed, the module's own name in the new optional field `declaredName`. An empty `name` in the update of a module's group gives the module's names back.
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- ef8991f: **Breaking.** The personal address book of `customers` is removed (release 2 of 2, issue #762). Every customer has one address book, their Organization's, served by `organizations` at `/api/v1/organizations/mine/addresses`.

  - `@endora-commerce/contracts`: `customerAddressSchema`, the type `CustomerAddress`, `CUSTOMER_ADDRESS_AUDIT_KEEP_KEYS` and the error code `CUSTOMER_ADDRESS_BOOK_RETIRED` are removed. `customerAddressBookSchema` is `{ organization }`: the `personal` key is gone. `updateCustomerDefaultsRequestSchema` is strict and holds only `paymentMethodId` and `deliveryMethodId`, so a body with `billingAddressId`, `shippingAddressId` or any other key fails to parse.
  - `@endora-commerce/mod-customers`: the migration `20261227T163343_customers_drop_customer_addresses` drops `customer_addresses`. It refuses while any live row is left, a row the release-1 job refused included, names both counts and the 0.118.0 upgrade note, and changes nothing. An instance older than 0.110.0 must first run one of 0.110.0 to 0.117.0 with `customers` switched on until the job has finished. The former `/api/v1/me/customer/addresses` routes and `POST /api/v1/admin/customers/:id/addresses` answer `404`. `GET /api/v1/admin/customers/:id/addresses` answers `{ organization }`. `PUT /api/v1/me/customer/defaults` with an address field answers `400 VALIDATION_FAILED`. The entity `CustomerAddress` is gone and `entities` is empty. At boot, a process that runs workers removes the `customers.address-book-retirement` queue from Redis. Audit entries about the removed rows stay readable.
  - `@endora-commerce/mod-orders` and `@endora-commerce/mod-quick-order`: the admin order-create page and the default-preferences panel read the customer's Organization book only.
  - `@endora-commerce/demo-composition`: the demo reset no longer deletes from `customer_addresses`.
  - `@endora-commerce/platform`: a comment only.

- f98209f: The wait for a database connection has a limit: 20 seconds. A request that reaches it is answered with the new `503 DATABASE_BUSY` and `Retry-After: 10`; a buyer reads that the shop is very busy and can try again. A background job that reaches it fails and is tried again as its queue says. Connecting to a database that does not answer ends after the same time.
- b5bf885: The number of database connections one backend process may open is a setting of the deployment: `DATABASE_POOL_MAX`, 10 when it is empty, as before. Multiply it by the number of backend processes and keep the result below `max_connections` of PostgreSQL. A `compose.prod.yml` made before 0.118.0 has to pass the variable to the backend container: add `DATABASE_POOL_MAX: ${DATABASE_POOL_MAX:-}` beside `BACKEND_RATE_LIMIT_MAX`.
- 2c5e076: `GET /api/v1/admin/modules` now says for each module whether its manifest declares `activation.keepsPersonalDataWhileOff` (`keepsPersonalDataWhileOff`, `false` when it does not).
- 8b10357: New `EventBus.waitFor(work, { eventName, subscriber })`: an event handler that leaves work running after it returns hands it to the bus, and `composition.dispose()` waits for that work as it waits for a running handler, for at most 10 seconds. A handler that leaves no work behind changes nothing.

### Patch Changes

- 611d440: `migrate` says which deployment's extension columns it is about to mark orphaned. A run without `DEPLOYMENT`, or under another one, does not see the overlay modules of the deployment the database belongs to, and marks the `x_*` columns they declared as orphaned. It now prints a notice before it does: the deployment, its modules and how many columns and indexes each has. What the run does is unchanged: it drops nothing, and a `migrate` under that deployment attaches the columns again.
- dfb73a8: A record merge's answer holds every field its contract names: `source` and `lastErrorCode` of a merge, and `deferredReason` and `lastErrorCode` of a step, are `null` when empty instead of missing.
- a786e58: `StorefrontRevalidator`: a storefront that does not answer a revalidation call in time is paused for 30 seconds (`pauseMs`), so the calls that follow return at once instead of each waiting out its own timeout. Pauses are kept per storefront base URL. The pause holds the tags of the timed-out call and of the calls it skipped, once each and up to 2,000, and sends them in one call when it ends. If that call times out too, a new pause keeps those tags for one more send; after that, and beyond 2,000 tags, they refresh at their own cache time. A pause logs one warning when it starts and, if it skipped or dropped anything, a second when it ends with the counts. Every revalidation warning now carries the tag count and at most five example tags instead of every tag (#3014).
- 384e954: `sendOfficeEmailCopies` sends the office's copies without the customer's `listUnsubscribe` address, so a copy never offers a button that would withdraw the customer's consent (#3029).
- 3bd8666: Removing an entity from its last sales channel with `fallbackToDefault` moves it to the default channel, and `sales_channels.membership_changed` is now emitted for the default channel (`add`) as well as for the channel it left. Search, menus, sitemaps and redirects of the default channel no longer wait for their next periodic pass.

  In the redirect tester, a hop through a former product or blog address names the row of the redirect list whatever the letter case or percent-encoding of the tested address.

- b51913d: The server's CORS configuration exposes `Retry-After`, so a browser client on another origin, such as the admin, can read the pause a `429` or a `503 MODULE_DISABLED` asks for (issue #3742). Before, the browser hid it, and a client that retried had to guess. The rate limit itself is unchanged.
- aaabbde: Organization ids in requests are compared in one spelling.
- f166b11: The production dependencies moved to newer patch and minor versions. `@endora-commerce/platform` now depends on `@fastify/cookie` ^11.1.6, `@fastify/helmet` ^13.2.1, `argon2` ^0.45.3 and `@asteasolutions/zod-to-openapi` ^9.3.0; `@endora-commerce/page-builder-core` bundles `postcss` ^8.5.35; `@endora-commerce/cms-components` depends on `lucide-react` ^1.95.0. The module packages' development ranges follow the applications: Fastify ^5.12.10, MikroORM ^7.2.16, `@fastify/multipart` ^10.1.10, `pdfmake` ^0.3.16, `file-type` ^22.4.0, the AWS S3 client ^3.1195.0, `react-router-dom` ^7.18.8 and `lucide-react` ^1.95.0. Their peer ranges are unchanged. Tiptap and Meilisearch stay where they were.

  **A malformed `Content-Type` is refused.** From Fastify 5.12.10, a request whose `Content-Type` header carries a parameter outside the HTTP grammar is answered `415 Unsupported Media Type` instead of being read as if the parameter were absent. `application/json; charset=utf-8` and `application/json;charset=UTF-8` are accepted as before; `application/json; charset = utf-8` (spaces around `=`), `application/json; charset` (a parameter with no value) and `application/json; charset=utf-8, text/plain` are refused. An ERP, PIM or API-key client that sends such a header has to correct it.

  **PDF layout, in one case.** `pdfmake` 0.3.16 no longer lets long text in a cell that spans the whole row widen the automatic columns of a table that also has a fill column. Invoices are unaffected: their tables have no such row, and an invoice renders identically. A quote whose items table has spare width, such as one with no discounts, now gives that width to the product column, a few points wider, instead of spreading it over the other columns; wrapping, page breaks and figures are unchanged. A quote whose columns already fill the page, such as one with discount columns, renders identically. The update also moves line breaking to Unicode 18 and corrects breaking across differently styled runs of text, so a long line can wrap at a different word.

  **Narrower ones.** Uploads to the assets library are typed by `file-type` 22.4.0, which recognises `newc` and `crc` cpio archives and no longer reports an IFF `FORM` file other than AIFF or AIFC as `audio/aiff`; such a file is stored with the type its upload declared. A cookie given a fractional `maxAge` is rounded down to whole seconds by `@fastify/cookie` 11.1.6 rather than refused.

  No other change a shop or an operator would notice was found: cookie parsing, the response headers `@fastify/helmet` sends, multipart size limits and password hashing are unchanged, the OpenAPI document is byte-for-byte the same, no `lucide-react` icon the packages import was removed or renamed, and none of the MikroORM 7.2.14–7.2.16 corrections touches a query shape the platform was found to use.

- dd8467c: A blog address, a tag, a content block or a content hook looked up with a control character in it is
  answered as not found. Any other request with a character the database does not store is answered
  with `400 VALIDATION_FAILED` and logged as a warning.
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [bf8f9f4]
- Updated dependencies [16ce667]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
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
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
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
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [fa139d3]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [7c930a2]
- Updated dependencies [88be8e6]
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
- Updated dependencies [94684fb]
- Updated dependencies [760094a]
- Updated dependencies [343da23]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [c7bf6fa]
- Updated dependencies [2c5e076]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [c99c368]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [b6755ca]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [38a4e8b]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/contracts@0.118.0

## 0.117.0

### Minor Changes

- 334a426: `SettingsReadPort.getMany` takes an optional third argument, `options?: SettingsReadOptions` (exported from `@endora-commerce/platform/kernel`). With `options.em`, a MikroORM `EntityManager` such as the caller's write transaction, the read is made on that entity manager, past the settings cache, and nothing it reads is cached. `settings` drops its cache only after a write commits, so a caller that has waited for that write under a lock reads the committed value this way rather than the value the cache may still hold.

  Additive: without the argument `getMany` reads through the cache as before, and an implementation of the port that ignores it still type-checks.

- f4367cd: `BACKEND_RATE_LIMIT_MAX` and `BACKEND_RATE_LIMIT_DISABLED` now work on every instance. They were documented, but an instance made with `endora new instance` did not read them, so its limit was always 1000 requests a minute from one client address.

  - `@endora-commerce/platform`: `buildServer` reads both variables itself when its caller passes neither `rateLimitMax` nor `disableRateLimit`; a passed option still wins. An instance needs no change in its own code. An unset or empty limit stays 1000. A limit that is not a positive whole number is reported by a warning at start, and 1000 applies. `true` and `1` switch the limiter off, as before; any other value except `false` and `0` is reported and leaves it on.
  - `@endora-commerce/cli`: the `compose.prod.yml` and `.env.prod.example` of a new instance carry `BACKEND_RATE_LIMIT_MAX`.

  An instance that already sets one of the variables gets it applied from this release on: check the value before the upgrade. All pages the storefront renders count as one client, so a shop with much traffic sets a higher limit; the deployment checklist says how to pick it.

- 8febbec: Postgres deadlock (`40P01`) and serialization failure (`40001`) map to a
  retryable `409 TRANSACTION_CONFLICT` at the HTTP error boundary, with EN/PL
  sentences, logged once at `warn` instead of as an unhandled error. Lock order
  stays the primary fix; the Command Bus does not retry.

### Patch Changes

- d7985b1: Issue #2741 — `buildServer` now passes a named path parameter of up to 320 characters to its route,
  measured after percent-decoding, instead of Fastify's default of 100. A route parameter longer than
  100 characters used to be answered `414 FST_ERR_MAX_PARAM_LENGTH` before any hook or handler ran, so
  `GET /api/v1/catalog/products/resolve/:key` could not resolve a product URL key of 101–160 characters.
  A 160-character key now reaches the route in any script, and the length of its percent-encoded form
  does not count. A parameter longer than 320 characters is still refused with `414`.
- 394b053: `module:status` and the other `module:*` commands of an instance print the refusal of a malformed overlay migration as one message and exit 1, as the API and `migrate` do. They used to print the error with its stack trace.
- ecd6d55: `endora new module`, run inside an instance, lists `pnpm -C backend run build` before `pnpm run module:install`. Every `module:*` command refuses an overlay module that was never compiled, so the first command the scaffold used to print always stopped with exit code 65. The step that translates `i18n/pl.json` now comes before the build too, because the build is what copies the translations to where the installation reads them. That refusal now names the same command, in place of `pnpm run build`: the root build goes on to the admin and stops there while `divergence.ts` has no reason for the port or the screen a new module adds.
- 7978be2: The server and the worker can be started at the same moment on the first start after an upgrade. Both register the modules the release adds, and before this the slower one could stop with a duplicate key on `module_registrations_pkey`. The slower one now leaves the row it finds as it is and reads its state. The seed of the system CMS hooks is fixed the same way.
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
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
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
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [1a96c2f]
  - @endora-commerce/contracts@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: `effectiveState.onPresenceInstalled(listener)` (`specs/202-product-visibility-rules/`): a module may be told of every presence install in its process — the refresh on a `b2b:module:state-changed` message, the degraded-mode timer, a test seam — and read its own presence there. Level-triggered and synchronous, like the registry cache's own listeners it forwards to; answers the unsubscribe. For a module that must remember it was off in a process, because its gated subscribers dropped work meanwhile.
- f3c2d7c: An error envelope's detail entry may carry its `path` alone: `issue` is optional in `errorDetailSchema` (`@endora-commerce/contracts`) and in `HttpError`'s `details` array arm (`@endora-commerce/platform`). A refusal that must name only where a line is — `PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (`specs/202-product-visibility-rules/`) — no longer needs a cast to leave the explanation out. Every envelope valid before is valid after; a reader of `details[i].issue` now sees `string | undefined`. The storefront's refusal hint names a path-only entry by its path alone.
- f3c2d7c: Channel-membership governors (`specs/202-product-visibility-rules/` research R-10). A module may contribute a governor for the channels whose membership it decides — it resolves `salesChannelMembershipGovernors` from a boot hook and calls `register({ moduleId, entityTypes, governs(em, channelId) })`, which returns an opaque write token; the registry is sealed after boot, one governor per module id, and a governor of a switched-off module governs nothing. `SalesChannelMembershipPort` mutations gain the optional `onGoverned: 'skip' | 'refuse'` (default `skip`), `governorToken` and `source` options and report `skippedGovernedChannelIds`: a pair on a governed channel is skipped, refused with the new `409 CHANNEL_MEMBERSHIP_GOVERNED` (declared by `sales_channels`, translated, naming the rule), or written only with the governing token, which alone also records `source` in the membership audit row. The at-least-one-channel floor is waived only for a token write and for a request that named a governed channel which was skipped; a fallback onto a governed default is no fallback. With no governor registered every mutation behaves as before. Both composition roots compose and seal the registry, and contribute only a frozen register-only facade, so `seal`, `tokenModule` and `governing` are not reachable from the container.
- f3c2d7c: `SalesChannelMembershipPort.isGoverned(entityType, channelId, { em? })` (`specs/202-product-visibility-rules/` FR-059): whether a channel's membership of an entity type is decided by a governor, and the rule's label — `null` when not governed or the governing module is off; a governor that throws propagates. `sales_channels` asks it before a channel delete with `fallbackToDefault=true` rebinds product orphans to the system default: when the default is governed, the delete is refused with `422 ENTITY_WOULD_HAVE_ZERO_CHANNELS` before any write, naming the rule but never counting the products (the count would include products the caller may not see); a composition without the membership port refuses the rebind rather than skip the check. The refusal without `fallbackToDefault` lists the orphaned entity types instead of their ids: a count for each type except products, which are only named (`issue: 'orphaned'`), since a count would include products the caller may not see.
- f3c2d7c: `SalesChannelMembershipPort` gains `addManyToChannel` and `removeManyFromChannel`: the set-based form of `addToChannel` / `removeFromChannel` for many entities of one type on one channel (`specs/202-product-visibility-rules/` R-11). Per entity the outcome is the single call's — one governor decision for the channel, the same bridge rows, one audit row and one `sales_channels.membership_changed` event per changed entity, the at-least-one-channel floor and its fallback — and the result lists the changed ids (`MembershipBatchResult`, exported from `@endora-commerce/platform/kernel`). A floor refusal is decided before any row is deleted, so a refused batch writes nothing. A batch is all or nothing: enlisted in the caller's open transaction when `options.em` has one, otherwise in a transaction of its own, after whose commit the cache drops run and the events are emitted. Ids are compared case-insensitively — lower-cased and deduplicated up front, so `changedIds` holds each entity once, in lower case. The single-entity methods are unchanged; an implementation of the port outside the platform must add the two methods.
- 7f945fa: A `core` migration adds the nullable `settings.reference_source` and `settings.reference_filter` columns. The `Setting` entity carries `referenceSource` and `referenceFilter`, and the manifest reconciler inserts them and keeps them in sync with the manifest on every boot. Rolling the migration back requires rolling the code back too, because the entity and the reconciler name both columns.
- cf6a91c: `_lifecycle` registers `surfaceFlagsReadPort`, the reader the module-presence payload's
  `surfaceFlags` are built from, so a server-side consumer (the command palette) judges
  `whenSetting` against the same values (`specs/209-quote-led-crm/` T057).
- 30c1a96: `GET /api/v1/admin/module-presence` carries `surfaceFlags`: the global value of every boolean
  setting a present module declares `surfaceFlag: true` (`specs/209-quote-led-crm/` R-11). A flag
  whose read fails is logged with the full error and left out, and is then judged by its declared
  default, `false`; the route never fails on it.
- f722f67: `composeModules` refuses a composition that is given a `commandHookRegistry` with a `fieldSlotHook` declaring `projects`, but no `formRegistry`. It throws before the boot phase, naming each module and hook. Before, such a composition sealed without error and never applied the projection: the slot value was stored, but the core field it replaces was never derived from it. A root that passes a form registry, as every production root does, is unaffected. A root that now refuses either passes a `formRegistry` or drops `projects` from the `fieldSlotHook`.
- 2c3993f: `@endora-commerce/platform/kernel` exports `messageLanguageOf(tag)`, the language a message composed
  outside a request is worded in: the tag's primary language when it is an enabled translation
  language, English otherwise. It reads the enabled set on every call, so a deactivated language's
  overrides are never applied.
- ae19cc9: **Breaking change.** The composition no longer registers `inventoryAdminAuditContext`, and nothing replaces it. It resolved the acting administrator of an `inventory` admin request for that module's hand-written audit-log entries; every one of those writes is now a Command (issue #2474), and the Command Bus resolves the actor, the IP address and the user agent from the request itself. A module or overlay that resolved `inventoryAdminAuditContext` from the container now fails to resolve it: run its write as a Command through `commandBus.run(...)` instead, or read the acting administrator from the request's actor.
- dac0dc1: `composition.dispose()` now waits for the event handlers that are already running before it disposes the container. Before, a handler still running at shutdown failed on its first resolution of a port or `em` (awilix 14 refuses uncached resolutions while a container disposes), and its write, notification or enqueued job was lost without redelivery.

  - `EventBus.drain({ timeoutMs })` is new. From the call on, the bus starts no dispatch: an event emitted afterwards, including one a running handler emits, is logged and not delivered. A dispatch already started runs its remaining handlers, and the drain waits for it, bounded by `timeoutMs` (10 seconds by default). When the bound is hit, the handlers still running are logged and returned by event name and subscriber, and an unfinished dispatch skips the handlers it has not reached. The bus does not reopen.
  - `EventBus.on(eventName, handler, { subscriber })` takes an optional third argument that names the subscription in those log lines. `ctx.subscribe` passes the module id. Without it, the handler's function name is used.
  - `composition.dispose()` now runs in this order: drain the workers, drain the event bus, drop the modules' subscriptions, dispose the container, close Redis and the ORM. `app.close()` does not drain the bus, because HTTP requests still in flight there emit events that are still delivered.

  For module authors: a handler must not count on a follow-up event it emits during shutdown. See the kernel page's _Shutdown order_.

- 3a61e36: An audit-log entry caused by a customer no longer records the IP address or the user agent; every entry written in a request records its `requestId`.

  - `CommandBus.run` leaves `ipAddress` and `userAgent` null when the resolved actor is a customer acting for themselves, and when the actor is the system — a Command run under `withSystemScope` or `withOrgScope` — inside a request made in a customer's session. An admin user, also while impersonating a customer, and an API key keep both, and so does a system actor inside their requests or outside any request. `requestId` is recorded as before.
  - `recordAuditFromContext` follows the same rule, a write with no ambient context counting as the system: for a customer-caused entry it drops an `ipAddress` the caller passes. `AuditFromContextInput` gains an optional `requestId`, which defaults to the id of the request in flight.
  - `AuditPort.record` and `recordWithin` (`AuditLogService`) fill `requestId` from the request in flight when the call names none, and keep a value the call passes, `null` included. They never fill `ipAddress` or `userAgent`.
  - `AttemptThrottleProfile` gains an optional `auditAddress`. The throttle's `…authentication_throttled` entry records the address the attempt came from only when it is `true`; the default is `false`. The log line keeps the address either way. The administrator profile in `@endora-commerce/mod-admin-users` sets it to `true`; the customer profile in `@endora-commerce/mod-customer-accounts` sets it to `false`, so `customer_account.authentication_throttled` records no address.
  - The `@endora-commerce/mod-audit-logs` module page describes which columns an entry records.

  To find the network details of a customer-caused entry, join its `requestId` to the request log. Entries recorded before the upgrade are unchanged; no migration, no setting.

- 2858fe7: An audit-log entry written while handling a request that identifies nobody — no session and no API key — no longer records the IP address or the user agent, unless its object type is one a composed module declares to keep them.

  - `CommandBus.run` leaves `ipAddress` and `userAgent` null on an entry with no actor written in such a request, or outside any request, unless the entry's `objectType` is in the composed manifests' `keepNetworkDetailsObjectTypes`. The anonymous storefront flows are covered: `organization.register` and the entries written with it, `organization.email_verified` with the `customer_account.email_verified` it runs, and the other public ones. A request made with a session or an API key, an unbound one included, behaves as before. `requestId` is recorded as before.
  - `recordAuditFromContext` follows the same rule and reads no manifest, so in such a request it leaves both null for every object type, an `ipAddress` the caller passes included.
  - `ModuleManifest` (`@endora-commerce/contracts`) gains an optional `keepNetworkDetailsObjectTypes`, a list of audit object types. `@endora-commerce/mod-admin-users` lists `admin_user`. List only the object type of a platform-global principal, never a customer account, an Organization or a tenant's record.
  - `composeTestServer` (`@endora-commerce/test-kit`) composes its Command Bus with the list, as `composeApp` does.
  - The `@endora-commerce/mod-audit-logs` module page describes the rule.

  Entries recorded before the upgrade are unchanged; no migration, no setting. To find the address of such an entry, join its `requestId` to the request log.

- c17c7fb: `@endora-commerce/platform/kernel` exports `enabledTranslationLanguages()`, the enabled translation languages as a sorted list: English and Polish always, plus every language active on the Languages screen (the set `_i18n` registers through `registerTranslationLanguageProvider`). It reads that set on every call. Use it where every enabled language must be covered; to judge one code, `isEnabledTranslationLanguage(code)` is unchanged.
- bd05b02: Issue #2672, issue #1961 — the code an aggregate-port caller names itself with (`options.source`) is recorded in its own audit-log column instead of the after-state, where it replaced a record field named `source`.

  - New `Command.callerSource?: string`. The Command Bus records it as the entry's `callerSource` on every entry the Command writes (including one that holds only hook notes), refuses a value that does not match `aggregateCommandSourceSchema` with `422 VALIDATION_FAILED` before the Command runs, and does not hand it to child Commands. `RecordAuditInput.callerSource` and `AuditLogEntry.callerSource` carry it.
  - New migration `Migration20261217T194428CoreAuditCallerSource` adds the nullable `audit_log_entries.caller_source varchar(64)` column. Existing entries are not rewritten.
  - `withCallerOptions`, `assertCallerSource` and the `CallerOptions` type are exported from `@endora-commerce/platform/commands`. `withCallerOptions(command, { source, extensions })` returns the Command with `callerSource` and `extensions` set; it no longer wraps `run`, so a removal's `null` after-state stays `null`.
  - `AuditLogService.record` and `recordWithin` refuse a `RecordAuditInput.callerSource` that does not match `aggregateCommandSourceSchema` with the same `422 VALIDATION_FAILED`, before anything is created or persisted; `null` and an absent value are recorded as before.

- 1ac806e: `awilix` moves from 13 to 14. awilix 14 refuses every resolution of something not already built while a container is disposing, and rejects a second `dispose()` while the first runs. The composition's shutdown is reordered around that:

  - `app.close()` now drains every worker a module attached through `ctx.worker`, including those attached inside a `ctx.routes` body, in a `preClose` hook — before the modules' `onClose` hooks close their producer queues, and while the container still resolves. An in-flight job (a webhook delivery recording itself, for one) finishes instead of failing and being retried.
  - `composition.dispose()` drains the workers again, drops the modules' event-bus subscriptions, disposes the container and then closes Redis and the ORM. It is idempotent: a second call while the first runs waits for the same shutdown.
  - `ComposedModules.workers()` is new: the composition's live list of workers attached through `ctx.worker`. `sink.workers` stays the registration-pass copy.

  For module authors: a registration's `.disposer(...)` should close only what that registration owns. Once the container is disposing it no longer builds anything new, so a disposer that resolves a service or a port through the container gets an `AwilixResolutionError`. The `webhooks` worker keeps its disposer as a backstop. See the kernel page's _Shutdown order_ and the 0.116.0 upgrade notes.

- db66572: An organization merge preview counts only the products the requesting administrator sees.

  - `MergePreviewInput` gains an optional `viewer: MergeViewer` (`{ adminUserId }`), and `MergeParticipantPreview` and the preview's participants (`recordMergePreviewSchema`) an optional `narrowed: true`. A participant may narrow `counts` and `deletedCounts` to what the viewer sees; its refusals, conflicts and warnings are never narrowed. A participant that ignores the viewer is unaffected.
  - `RecordMergeService.preview(hostType, survivorId, loserId, options?)` takes an optional `{ viewer }`, passed to the participants only, never to the host. The runner's re-count and `organizationDetailsPort.previewMerge` pass none and keep totals.
  - The `catalog` participant counts, for a viewer whose product visibility scope narrows, only the product audience lists of products they see, and answers `narrowed: true`; without a viewer, or for an unrestricted one, its statements and counts are unchanged. Its merge batches still move every row.
  - `POST /api/v1/admin/organizations/:id/merge-preview` and the merge start count for the requesting administrator. The `organization.merge.start` audit entry records the counts that administrator was shown in `participantCounts`, and adds `participantCountsNarrowed`, the sorted module ids that narrowed, only when one did.

- db66572: A merge record read by an administrator whose product visibility is restricted names the `catalog` step without its moved count.

  - New `recordMergeStepViewSchema` and `recordMergeRecordViewSchema` (types `RecordMergeStepView`, `RecordMergeRecordView`): a merge record as an admin route answers it, where a step may leave out `movedCount` and carry `narrowed: true`. `organizationMergeViewSchema` (`OrganizationMergeView`) now extends `recordMergeRecordViewSchema`, so code that reads its steps' `movedCount` as a `number` must allow for its absence. `recordMergeStepSchema`, `RecordMergeRecord` and every port that returns a merge record keep the count.
  - `MergeParticipant` gains the optional `countsNarrowedFor(viewer)`, and `RecordMergeService` gains `narrowForViewer(records, viewer)`: a step whose present participant answers `true` is answered without `movedCount` and with `narrowed: true`. The stored record keeps the full count.
  - `GET /api/v1/admin/organization-merges/:mergeId`, the merge list and the start, resume and cancel answers apply it for the requesting administrator. Unrestricted administrators, and everyone while `product_visibility_rules` is off, get the records as before. The organization merge screen shows such a step without a count.

### Patch Changes

- e511c7a: Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
- ef7551b: New module `@endora-commerce/mod-staff-announcements` (`staff_announcements`): announcements written
  in the admin panel to all staff or to chosen roles, delivered to the notification bell, with an
  optional acknowledgement ("I have read it") and a read report. It ships switched off
  (`staff_announcements.enabled`), so installing it changes nothing until an operator turns it on.

  `@endora-commerce/contracts` exports the module's schemas from `staff-announcements.ts` (the
  audience union, the create / update / publish bodies, the detail, list, report and
  _My announcements_ shapes, `STAFF_ANNOUNCEMENTS_PERMISSIONS`, `STAFF_ANNOUNCEMENTS_SETTING_CODES`,
  `STAFF_ANNOUNCEMENT_ERROR_CODES`) and six error codes in `ERROR_CODES`:
  `STAFF_ANNOUNCEMENT_INCOMPLETE`, `STAFF_ANNOUNCEMENT_NOT_DRAFT`, `STAFF_ANNOUNCEMENT_NOT_PUBLISHED`,
  `STAFF_ANNOUNCEMENT_VERSION_CONFLICT`, `STAFF_ANNOUNCEMENT_WITHDRAWN`,
  `STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`. `Megaphone` joins the icons an admin action or a
  sidebar entry may name, and `@endora-commerce/admin-kit` draws it.

  `@endora-commerce/contracts` also carries the bell's port additions: `RecordAdminNotificationInput`
  and `AdminNotificationRecord` gain an optional `sourceModuleId`, and `AdminNotificationRecordPort`
  gains `removeBySubjectWithin(em, RemoveAdminNotificationsBySubjectInput)` and
  `markReadBySubjectWithin(em, MarkAdminNotificationsReadBySubjectInput)`, both new exported input
  types. An implementation of that port outside this repository must add the two methods.

  `@endora-commerce/mod-admin-notifications`: a bell entry may name the module that wrote it
  (`sourceModuleId` on `RecordAdminNotificationInput` and `AdminNotificationRecord`, column
  `admin_notifications.source_module_id`). Such an entry is listed, counted and marked read — one or
  all — only while that module is switched on; it comes back unread when the module does. Entries
  without one behave as before, and no existing writer sets it. The record port gains two methods on
  the caller's transaction, both scoped to the calling module's own entries by a required
  `sourceModuleId`: `removeBySubjectWithin` (the personal entries about a subject — every
  recipient's, one person's, or both — with their read cursors, broadcasts too only with
  `includeBroadcasts: true`; refuses an input naming neither) and `markReadBySubjectWithin` (one
  person's entries about one subject). The optional
  `adminNotificationsModule()` composition now takes `presentModuleIds`.

  `@endora-commerce/platform`: the generated first-party module list names
  `staff_announcements` (`@endora-commerce/mod-staff-announcements`).

- a0b13b8: The record merge's coverage now names three more references, each `kept`, so a merge leaves them as they are and reports them as declared:

  - `@endora-commerce/platform`: `KERNEL_MERGE_PARTICIPATIONS` adds the command outbox's object column (`CommandOutboxEntry.objectId`, `objectType = 'organization'`) to the Organization logs, and a new Project entry keeps the audit log's and the outbox's object columns (`objectType = 'project'`).
  - `@endora-commerce/mod-admin-notifications`: an admin notification whose subject is an Organization or a Project (`AdminNotification.subjectId`) stays on the merged-away record, which leads to the survivor.
  - `@endora-commerce/mod-email`: a delivery record naming a Project (`EmailDelivery.documentId`, `documentType = 'project'`) stays as sent.

  A `kept` participation writes nothing: no rows move during a merge.

- bddf732: Add optional `labelKey` to `FieldDeclaration` and `AdminFormSection`. `FormLayoutDetail` now serves that host label as `fields[].core.label` and `sections[].label` (`EffectiveText` with `source: 'code'`). The label is not copied onto `EffectiveField.label` or into a code override layer.

  `ORGANIZATION_FIELD_SET` and `ORGANIZATION_FORMS` name the keys the Organization screens already show. The form layout screen translates them for section titles, core field labels, the preview, and position choices. Option values stay the field and section keys.

- f580898: `ModuleLifecycleOrchestrator` writes the `module.dependency_blocked` audit entry of a refused install, uninstall or disable through one private recorder. The entry, its `stateAfter`, its place before the `LifecycleError` and the error itself are unchanged.
- fa9fe18: Issue #2483 — `install` of a module that is already installed (the refresh `module:install --all` runs on `endora upgrade --finish`) now publishes the module state change after its settings and lifecycle participants are refreshed, as a first install does. Running backends drop every in-process cache registered for a module state change — the `_i18n` translation snapshots among them — and serve the rows the refresh wrote without a restart. The registration row is untouched and no audit-log entry is written; a refresh that fails publishes nothing.
- e2bde49: `module:install` on a module that is already installed now reconciles its settings and refreshes its lifecycle projections (translation bundles, command-palette actions) instead of returning before doing anything. In an instance every core module is an installed package, which the boot settings reconcile skips, so a setting a release added to an installed module's manifest was never written and the admin API answered `404 SETTING_NOT_REGISTERED` for it. `endora upgrade --finish` runs `module:install --all`, so an upgrade now registers those settings, and running it once on an instance already upgraded to 0.114.0 or 0.115.0 adds the ones it missed. Migrations and install hooks still run only on the first install, and the registration row is not changed. The command prints the settings it reconciled for such a module instead of "already installed (no-op)".
- 1488312: A `tenant.escape_hatch` audit-log row — the record of a `withSystemScope(...)`, `withOrgScope(...)` or `enterSystemScope(...)` widening, with the object type `organization` or `tenant_scope` — records the IP address and the user agent by the rule the Command Bus and `recordAuditFromContext` follow.

  - A widening made for a request that identifies nobody (no session and no API key), or for a request made in a customer's session, leaves `ipAddress` and `userAgent` null. `requestId` is recorded as before.
  - A widening made for an administrator's request, also while impersonating a customer, or for an API key's request, keeps both, as before.
  - The row reads no manifest's `keepNetworkDetailsObjectTypes`, as `recordAuditFromContext` does not: that list names object types of a platform-global principal, and an `organization` or `tenant_scope` row is never one.

  Rows recorded before the upgrade are unchanged; no migration, no setting. To find the address of such a row, join its `requestId` to the request log.

- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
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
- Updated dependencies [457f2e0]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [ef7551b]
- Updated dependencies [b36560d]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [2858fe7]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [18e5e64]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0

## 0.115.0

### Minor Changes

- 633dad8: `TenantScopeMode`, and the two new aliases `TenantActorKind` (the type of `TenantContext['actor']['kind']`)
  and `CommandActorKind` (the type of `CommandActor['kind']`, which a hook reads as `ctx.actor.kind`), are
  marked `@extensible`. Their members are unchanged. A later release adds a member to each for a request
  that identifies nobody (`specs/203-request-scope-anonymous/`), so a consumer that switches over one of
  them should keep a default branch now:

  - `TenantScopeMode` — _unknown values: treat it as a scope that reaches no organization._
  - `TenantActorKind`, `CommandActorKind` — _unknown values: treat it as an unidentified caller that holds
    no permission._

  Do not map an unknown value onto `system`: that grants it everything.

- 8fba6df: A request that identifies nobody — no session, or an API key bound to no organization — still runs in
  the unrestricted `system` tenant context, and every answer is unchanged. What is new is a log line
  when such a request reads or writes a tenant-scoped entity without opening a widening of its own:
  `{"level":"warn","msg":"tenancy.unscoped_anonymous_access","reason":"unauthenticated"|"unbound-api-key",
"route":"<METHOD> <route pattern>","entity":"<class>"|null,"site":"<where>"}` on stderr, at most once
  per reason, route, entity and site per process. The route is the pattern, never the URL. Reads inside
  `withSystemScope` are not reported. The lines are the list of places that will need an explicit
  `withSystemScope` once such a request gets a scope that matches nothing (`specs/203-request-scope-anonymous/`).

  `orgFilterCond` and `customerFilterCond` take an optional entity name, which the classification
  decorators pass. `@endora-commerce/platform/composition` exports `tenantContextMappingFor`, the
  actor-to-tenant-context mapping `composeApp` runs with, so a root composing through the test kit
  scopes requests exactly as `composeApp` does; it no longer exports `adminScopeOrUnresolved`, whose
  only consumer was a root that wrote its own mapping — call `tenantContextMappingFor(container)` instead.

- 02d7930: Operator-editable module translations, backend core (`specs/206-module-translation-overrides/`, WP-2).

  - `mod-i18n` stores translation overrides per instance and per sales channel in the new
    platform-global table `translation_overrides`, and resolves every key through the layers
    channel → instance → overlay → default, then the same chain in English. Lookups read
    per-process snapshots and channel deltas instead of the database; every process drops them on
    the Redis channel `b2b:_i18n:translations-changed`, with a 5-second rebuild while unsubscribed, and
    emits `i18n.translations.changed`. Each override carries a status (`current`, `base_changed`,
    `incompatible`, `orphaned`) re-derived after every bundle reconcile; only `current` and
    `base_changed` apply.
  - Translation languages are English, Polish and every language active on the Languages screen.
    `GET /api/v1/admin/i18n/bundles` and `PATCH /api/v1/admin/me/preferred-language` accept any
    enabled language code (a disabled one is refused: 400 on the bundle route, 422
    `TRANSLATION_LANGUAGE_DISABLED` on the preference), the bundle reply carries an `ETag` and answers
    304 to a matching `If-None-Match`, and `GET /api/v1/admin/i18n/languages` lists the enabled
    languages. A request's `Accept-Language` resolves to any enabled language for module wording and
    error replies; `request.responseLanguage()`, which modules use to pick labels from their own
    records, still answers English or Polish.
  - Overlay modules may declare `i18n.overridesDir` with `<namespace>.<language>.json` files laid over
    other modules' keys at instance scope; a core module or an installed package declaring it is
    refused at composition with `I18N_OVERRIDES_NOT_OFFERED`. An overlay that ships override files
    and no `<lang>.json` bundle of its own is counted as `skipped` in the
    `[i18n] reconcile complete` line.
  - `AdminI18nTranslatePort` (`contracts`): `language` widens to `TranslationLanguage`, `translate`
    takes an optional `options: { channel?: string | null }`, and the port gains `translatePlural` and
    `translateRich`. Existing calls compile unchanged; an implementation or test double of the port
    must declare the two new methods. `TranslateOptions` is new.
  - `platform`: `normalise` in the request-language resolver returns any enabled translation language,
    supplied by `registerTranslationLanguageProvider`; `currentRequestMeta` is exported for the
    channel rule; `assertTranslationOverridesOffered` refuses `overridesDir` outside overlays at
    composition.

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

- 28d99dc: `buildServer` refuses to start when a route under `/api/v1/admin/` carries no admin guard: registering it throws `AdminRouteWithoutGuardError` (exported from `@endora-commerce/platform/http`), naming the method and the path. A route is guarded when a hook it declares in its own options — `onRequest`, `preValidation` or `preHandler` — is a marked admin guard; a route whose handler authenticates the request itself declares `config: { adminGuard: 'none' }`.

  `@endora-commerce/platform/kernel` adds `markAdminGuard(guard)`, `isAdminGuard(value)`, and the forwarding factories `deferRequireAdmin(() => factory)` and `deferRequireAdminAny(() => factory)`. Replace a bare forwarding closure — `(p) => async (req, reply) => ctx.cradle().requireAdmin(p)(req, reply)` — with `deferRequireAdmin(() => ctx.cradle().requireAdmin)`; the closure is refused at registration.

- 3828263: Encrypted secret setting values open only where they are stored. A secret setting value is now written as a `v: 2` envelope (key id required) bound to its location — the setting's platform-wide value, its row for one sales channel, or its settings cache entry, into which every read secret is sealed afresh, an encrypted empty value included — so a value copied to another setting, tier or channel fails to decrypt the same way as a damaged one; `v: 1` envelopes written by earlier releases keep reading anywhere. `encryptSecretValue(plaintext, location, key)` and `decryptSecretValue(stored, location, key, previousKeys)` take the location (`SecretValueLocation`, newly published) as their second argument — callers of `encryptSecretValue(plaintext, key)` pass the location they store the value at — and the kernel barrel publishes `createSecretValueSealer(key)` with its `SecretValueSealer` type, which checks the key once and seals for several locations. `reencryptSecretSettings` also moves `v: 1` values under the current key to `v: 2` and counts them as re-encrypted; a second run reports none. A re-encrypted value is kept only if it opens at its location again; otherwise `reencryptSecretValue` reports it as unreadable and the stored value stays. `EncryptionKeyRing.encrypt(plaintext, aad?)` and `.decrypt({ …, aad? })` accept optional additional authenticated data, and the ring writes and accepts only a 16-byte GCM tag. A release before this one cannot read a `v: 2` value.
- 844253e: Encrypted values carry a key id, and the reader accepts previous keys. A secret setting envelope now records `kid`, the first 8 hex characters of the SHA-256 of the key it was written under; `decryptSecretValue` and `SettingsService` also read under the keys in `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` (comma-separated, a new optional environment input), and an envelope naming a key id no configured key has throws `EncryptionKeyUnknown`. An envelope written before key ids is read under the current key, then each previous key. The kernel barrel publishes `EncryptionKeyRing`, `EncryptionKeyUnknown`, `EncryptionKeyInvalid`, `parseEncryptionKeyList`, `unreadableReason`, `ENCRYPTION_KEY_ID_RE`, `reencryptInBatches`, `parseReencryptionArgs`, `formatReencryptionReport`, `reencryptionHelp` and `reencryptSecretSettings`, which re-encrypts every stored secret setting value under the current key.
- 6f75231: Under `NODE_ENV=production`, `composeApp()` refuses to boot, before the database is opened, while a key the instance signs or encrypts with starts with `change-me` or is shorter than 32 bytes, naming every such variable in one message: `SESSION_COOKIE_SECRET`, `NEWSLETTER_TOKEN_SECRET`, `REVALIDATE_SECRET`, `SETTINGS_SECRET_ENCRYPTION_KEY`, and every module input declared `secret` and `generable` (today `MFA_SECRET_ENCRYPTION_KEY` and `ASSETS_LIBRARY_HMAC_KEY`). `SESSION_COOKIE_SECRET` and `NEWSLETTER_TOKEN_SECRET` must be set; the others are checked when set. In production newsletter links are signed with `NEWSLETTER_TOKEN_SECRET` only — the fallback to the session key remains for development and test — and its declaration is now `requiredWhen` `NODE_ENV=production`. See the 0.115.0 upgrade notes.
- 6f75231: The request log masks a token a URL carries. Every request line replaces with `[REDACTED]` the value of a path or query parameter named `token`, anything ending in `token` or `secret`, `signature`, `sig`, `apikey`, `api_key` or `password` (`LOG_MASKED_PARAMETERS`), and a route adds names of its own with the new route option `config.logMaskedParameters`, carried by the `./http` subpath. A logged object's `token`, `apiKey`, `clientSecret` and password fields are now redacted one level deeper as well (`*.*.name`).
- 17bb992: **`@endora-commerce/platform/http` publishes one guard for operator-configured outbound destinations.** A webhook target, a feed delivery host, a relay address or any other address an operator configures and the server later sends to is held to one rule: an `http(s)` URL (or a scheme the caller names, such as `sftp:`) without credentials, whose host resolves only to public addresses. Loopback, private, link-local (`169.254.0.0/16`), carrier-grade NAT, IPv6 unique-local, multicast, unspecified and reserved addresses are refused, and so is an IPv6 address carrying one of them (IPv4-mapped, IPv4-compatible, NAT64, 6to4). Every resolved address must pass, not the first.

  - `checkOutboundDestination(url, options?)` — what a save runs: the shape, then the host resolved and every address checked. Answers `{ ok: true, url }` or `{ ok: false, reason, detail }`, `reason` one of `malformed`, `scheme`, `credentials`, `host`, `address`, `unresolved`.
  - `outboundFetch(url, init?, options?)` — a request answered as a `Response`. The addresses are checked inside the connection's own lookup and the socket connects to exactly the checked address, so a name cannot resolve to a different address between the check and the connection. `GET` and `HEAD` follow at most `OUTBOUND_LIMITS.maxRedirects` (3) redirects, each hop re-validated and a hop to another origin sent without the caller's headers; any other method returns the redirect as-is. The request is bounded by `OUTBOUND_LIMITS.timeoutMs` (10 s) and the answer by `OUTBOUND_LIMITS.maxResponseBytes` (1 MiB), both narrowable per call. Refusals throw `OutboundDestinationRefusedError` (with `reason`) before anything is sent; a timeout or an oversized answer throws `OutboundTransferError` (with `kind`).
  - `resolveOutboundHost(hostname, options?)` — the checked addresses of a host, for a connection that is not HTTP (FTP, SFTP): connect to one of them, never to the name.
  - `validateOutboundUrl`, `refuseForbiddenOutboundAddresses`, `classifyOutboundAddress`, `isOutboundAddressAllowed` — the pure parts, no resolver.

  A deployment that has to reach an internal network lists it in the new optional environment input **`OUTBOUND_ALLOWED_CIDRS`** — IP addresses or CIDR blocks separated by commas or whitespace (`127.0.0.1/32,10.20.0.0/16,fd00::/8`); `parseOutboundAllowList` and `outboundAllowListFromEnv` read it, and a malformed entry is refused by name. It is empty unless set.

- ecb5878: **`@endora-commerce/platform/http` gains the save-time and fetch-shaped halves of the outbound-destination guard.** `assertOutboundDestination(url, { field })` and `assertOutboundHost(host, { field })` are what a save of a destination URL or a bare host (FTP, SFTP, SMTP) runs: they refuse with `422 OUTBOUND_DESTINATION_NOT_ALLOWED`, `details.field` naming the field and `details.reason` the cause, and accept a name that does not resolve yet (a 3 s resolution bound). The message never names an address the host resolved to. `outboundDestinationSettingValidator({ contributorModuleId, codes })` is a setting write validator for settings that hold a destination URL; a blank value is accepted. `outboundFetchLike(options)` is `outboundFetch` in the shape of `fetch`, for a library that takes one. `outboundFetch` now also sends a stream body (a Node `Readable` or a web `ReadableStream`, chunked, never re-sent after a redirect) and honours `redirect: 'manual'`.
- 55de05f: `defineModuleWorker` (`ctx.worker`) accepts `logJobData?: boolean` beside `logger`. With `false`, the `queue job active` and `queue job failed` log lines leave out the job's `data` and name the job by id and name only; the default, `true`, keeps today's lines. For a queue whose jobs carry a personal detail such as an e-mail address.
- 120680d: `buildServer` now refuses a state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) that carries cookies and was sent from a page outside the deployment: it is answered `403 REQUEST_ORIGIN_NOT_ALLOWED` before any route, guard or body parser runs. Such a request is answered when the browser marks it `Sec-Fetch-Site: same-origin` or `none`, or when its `Origin` is one of the origins in `CORS_ALLOWED_ORIGINS` (compared by scheme, host and port; case and a trailing slash in the setting do not matter), or — from a browser that sends no `Sec-Fetch-Site` — names the API's own host. Not affected: requests with `Authorization: Bearer …` (API keys), requests without a `Cookie` header (webhooks and other server-to-server calls), requests that send neither `Origin` nor `Sec-Fetch-Site` (the storefront's server forwarding a buyer's session), and `GET`/`HEAD`/`OPTIONS`. A module needs no change: the check is installed on the root instance before any module's routes.

### Patch Changes

- c2fd547: The Form extensions screen says where a slot field anchored to a contributed record tab sits —
  "Start of tab …" or "End of tab …" (`specs/197-universal-record-tabs/` FR-050). The platform's
  lifecycle bundle gains `platform.formExtensions.anchor.tabStart` and `…tabEnd` in English and
  Polish.
- 6aae166: Sealing the command-middleware registry now applies the manifest rules to every composed module's `commandMiddleware` declarations, however the manifest was built: the declaration schema (kebab-case id, phase, action-filter grammar, positive `timeoutMs`, no unknown key) and `assertCommandMiddlewareRules` (one id per module, `timeoutMs` at most the phase maximum, no duplicate or covered filter entry). A manifest written as a plain object rather than with `defineModuleManifest` is refused at composition with a message naming the module and the middleware. See the 0.115.0 upgrade notes.
- 227b229: `command.observe.dropped` now flushes a pending drop count when the once-per-minute window opens after silence, and on `settled()`, so a burst of capped observes no longer loses its trailing count.
- 8e24692: `EventBus` now dispatches an event to the handlers that were subscribed when the dispatch began and are still subscribed when it reaches them, inside a `run` scope and outside one. A handler subscribed with `on` while an earlier handler is still awaited no longer receives the event in flight, and a handler unsubscribed before its turn is not called. Removing a handler during a dispatch, including a handler that removes itself, no longer makes the dispatch skip the next one. The function returned by `on` removes its own subscription only, so calling it again is a no-op.
- 898c25b: `lazyEntityExtensionReads` treats a container with nothing registered under `entityExtensionReads` as a composition with no loader: a read naming an `include` is refused `422 ENTITY_EXTENSION_UNCLAIMED` rather than failing with a container resolution error, in a composition root that builds neither `composeApp` nor `composeTestServer`. A registered service whose own dependencies fail to resolve, and any other error, still fail the read (issue #1992).
- 3cf4582: The Form extensions presence-unreadable warning and the Modules degraded note gain a Retry button that calls `useModulePresence().refresh()`, disabled while the refresh runs. `ModulePresenceProvider.refresh` collapses a double-click to one in-flight fetch. New `platform.formExtensions.retry` and `platform.modules.retry` strings ship in English and Polish; the Modules warning icon is `aria-hidden`.
- b7775f6: **The merge freeze also refuses moving a record out of the frozen loser** (issue #2294, `specs/192-organization-merge/` FR-004, `research-2294.md`). While an Organization or Project merge runs, an ORM update that changes a reference declared in `merge.participates` (not `kept`) **off** the loser — to the survivor, to any other record, or to `null` — is now refused `409 RECORD_MERGE_IN_PROGRESS` with `details.mergeId`, the same answer a write that names the loser already gets. Before, only the value a write set was checked, so a row moved off the loser mid-merge escaped its participant's disposition (role map, union, sum), its audit entry with the merge id and the finalize sweep; #2239 was one consequence.

  The merge's own steps (`record-merge:<mergeId>` scope) are unaffected. Not refused: a move off an **archived** loser after completion (a hand repair of a deferred step), a delete, a create or upsert, and an update of a loaded row whose declared reference does not change. The refusal reads the change set's pre-write snapshot, so it adds no query; with no merge running it costs one in-memory size check per update.

  The write paths in this repository that start answering `409 RECORD_MERGE_IN_PROGRESS`, **only while a merge of their Organization runs** and retryable once it completes:

  - `customer_accounts`: moving a customer account out of the loser — `customer_account.organization.change` in the modes `move` and `detach_to_personal` (#2239's path);
  - `customer_accounts`: the operator assign path of the customer-account ports, which moves an account to another Organization;
  - `quote_requests`: moving a quote request to another branch (the party command);
  - `invoices`: an ERP-imported invoice re-assigned to another Organization by its source system;
  - `pwa`: saving push-notification preferences, which re-binds them to the buyer's current Organization. **This is the one buyer-visible case:** a buyer whose account the merge has already moved to the survivor may get the 409 when saving them, until the merge reaches its records phase. It can be retried, and it happens only during a merge;
  - `webhooks`: changing a webhook's Organization.

  A move of a task, a project member or another declared reference off a Project that is being merged away is refused the same way.

  No signature, export or error code changes. A module or overlay that sets a declared reference in SQL or a native call should also ask `assertMergeWritable(host, currentIds)` about the value it replaces; no check enforces that.

- c06ba24: `CommandMiddlewareRegistry` takes an optional `maxObserveInFlight` constructor option and exposes
  it as a read-only `maxObserveInFlight` getter. It defaults to `COMMAND_OBSERVE_MAX_IN_FLIGHT`
  (1000), which both composition roots keep using, so runtime behaviour is unchanged; a value that is
  not a positive integer is refused at construction. The option lets unit tests prove the observe
  in-flight cap (FR-023) with a small cap instead of driving a thousand fake timers, which timed out
  on loaded runners (issue #2328).
- 3f63dbd: `buildServer` no longer passes Fastify's deprecated `disableRequestLogging` option, so building a server no longer emits the FSTDEP023 deprecation warning. The option only restated Fastify's default: request logging is unchanged.
- b49f22b: A session an administrator opened on a customer's behalf can no longer change how that customer signs in. Two-step verification setup, activation, disabling and new recovery codes, removing a linked Google or Microsoft identity, the organization's two-step requirement and `POST /api/v1/me/password` now answer `403 IMPERSONATION_NOT_PERMITTED` there, before anything is read or written; the customer's own session is served as before. The new code is in `ERROR_CODES`, with its sentence in English and Polish. `customerActorResolver` now carries `impersonatorAdminUserId` (`null` for the customer's own session), and `recordAuditFromContext` accepts an optional `ipAddress`. The history entries `mfa.enabled`, `mfa.disabled` and `mfa.recovery_codes_regenerated` now name the user who acted, as the other two-step verification entries already did.
- bfba6eb: Dependency updates. Runtime ranges a consumer installs:

  - `@endora-commerce/platform`: `@fastify/type-provider-zod` `^1.0.3` → `^1.0.4`.
  - `@endora-commerce/cms-components`: `lucide-react` `^1.82.0` → `^1.87.0`.
  - `@endora-commerce/page-builder-core`: bundled `postcss` `^8.5.33` → `^8.5.34`.

  Development-only ranges, with nothing a consumer installs changing: `@types/node` `^22.9.0` → `^22.20.7` across the workspace; `lucide-react` `^1.82.0` → `^1.87.0` and `@fastify/type-provider-zod` `^1.0.3` → `^1.0.4` in the module packages' devDependencies; `tailwind-merge` `^3.7.1` → `^3.7.3` in `@endora-commerce/admin-kit`; `nodemailer` `^10.6.1` → `^10.6.3` in `@endora-commerce/mod-email` and `@endora-commerce/mod-newsletter`; `sharp` `^0.35.2` → `^0.35.6` in `@endora-commerce/mod-pwa`; `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` `^3.1178.0` → `^3.1184.0` in `@endora-commerce/mod-assets-library`. No exported symbol changes.

- 8b26dd1: The platform's `@asteasolutions/zod-to-openapi` dependency moves from `^8.5.0` to `^9.1.0`. It is used only
  to generate the OpenAPI document from the route schemas, and the generated document does not change.
  Nothing a module or an overlay compiles against changes.
- c68fde0: The AES-256-GCM key ring behind the settings and credentials secret values, the TOTP secret and the feed-token copy states a 16-byte authentication tag when they encrypt and when they decrypt, so a shortened tag is refused rather than checked on its first bytes. Sixteen bytes is the cipher's default, so every value written before reads as it did.
- 9e7f36e: `buildServer` reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` itself when no `trustedProxy` option is passed, so every entry point that builds a server gets the deployment's setting — including the ones `endora new instance` rendered, which passed nothing and left the proxy as every request's client. An explicit `trustedProxy` still wins over the environment, and a value the parser refuses makes `buildServer` reject with `TrustedProxyConfigError`. An entry that already parsed the variables and passed the result behaves as before; the call can be removed.
- Updated dependencies [e8de3cb]
- Updated dependencies [c1d7c84]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [9aa4a71]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [b259bef]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [1c7c958]
- Updated dependencies [b7775f6]
- Updated dependencies [427d4e2]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0

## 0.114.0

### Minor Changes

- a73c1bc: **An undeclared side table is refused** (`specs/187-side-table-extensions/` FR-031, OR-8, T060; issue #1837; announced in 0.113.0).

  **Breaking change.** `ENTITY_EXTENSION_UNDECLARED_POLICY` (on `./db`) is now `'refuse'`; it was `'warn'` in 0.113.0. A table whose whole primary key is also a foreign key to a custom-field host (normally to its primary key `id`), with any on-delete action (`cascade`, `restrict`, `set null`…), mapped by an entity of a composed module whose manifest does not declare it, now fails `migrateUpVerified` (the run rolls back) and the boot (`composeApp` refuses to start) with `EntityExtensionDriftError`, rule `undeclared-entity-extension`. The finding names the module, the table and the entry to add. Declare it in the owning module's manifest before upgrading. A declared table must then have `on delete cascade` on that key, or it is refused as `foreign-key-not-cascade` (as in 0.113.0), so change a `restrict` or `set null` key in the same migration step:

  ```ts
  export const manifest = defineModuleManifest({
    id: 'acme_erp',
    // The host's module must be a dependency, directly or through another one (rule `host-not-a-dependency`).
    dependencies: ['organizations'],
    // New: one entry per side table, `<ownerModuleId>.<EntityClassName>` and the table name.
    extends: [{ entity: 'organizations.Organization', table: 'acme_erp_organization_keys' }],
    // …
  });
  ```

  Under 0.113.0 every such table was logged as an `undeclared-entity-extension` warning and listed with status `undeclared` by `module:schema-extensions list` (`pnpm run module:schema-extensions list` in an instance root, `pnpm --filter backend run module:schema-extensions list` in this repository), so you can find all of them before you upgrade. A table no composed module maps (`unowned-entity-extension`) is still only a warning. The `warn` value remains in `EntityExtensionUndeclaredPolicy` and stays injectable through the `policy` option of `inspectEntityExtensions`, `verifyEntityExtensions` and `migrateUpVerified` (`EntityExtensionMigrateOptions`). There is no environment variable or boot option to restore `warn` at boot, so an instance that cannot declare its tables yet stays on 0.113.x until it has. Under `refuse` the finding's text no longer ends in "— it is refused from the next release".

- 9ad3c39: Declared policy points (`specs/188-policy-points/` WP-A, #1839). `ModuleContext` gains
  `ctx.policyPoint(ref, { default, validate? })`, which returns the evaluator an owner calls, and
  `ctx.policyParticipants([{ id, point, decide }])`. Both are **required members** of the
  `ModuleContext` interface: code that builds its own `ModuleContext` (a hand-rolled test double, a
  custom composition root) must add them, or take the context from `composeModuleForTest`, which
  provides both. `./kernel` publishes their types
  (`PolicyPointOptions`, `PolicyParticipantEntry`, `PolicyParticipantContext`, `PolicyEvaluator`,
  `PolicyEvaluation`, `PolicyTraceEntry`), `currentPolicyParticipant`, `PolicyEvaluationError`
  (500 `POLICY_EVALUATION_FAILED`), `PolicyParticipantWriteError` and the composition errors, among
  them `PackagePolicyParticipantNotGrantedError` and `InvalidPolicyParticipantGrantError`.

  `composeModules` takes `policyRegistry` and `policies` and seals the registry after the form
  registry, before the boot phase, with the origin map and installed package names it resolves; it
  logs `kernel.policies` once. `CommandBus.run` and `EventBus.emit` now throw
  `PolicyParticipantWriteError` when called inside a policy participant. `./composition` gains
  `PolicyRegistry`, `policyPointsFrom` and `policyContributionsFrom`; `composeApp` takes
  `policyOrder` and `policyParticipantGrants` from the deployment's declaration. `_lifecycle` serves
  `GET /api/v1/admin/policy-points` behind `platform.modules.read`, adds the `open-policy-points`
  palette action, and `module:status <id>` prints the module's policy blocks.

- 2ba9886: `Command` (from `@endora-commerce/platform/commands`) gains an optional `hookAction` (issue #1887).
  It lets several Commands with different audit actions run as **one** hookable action: each sets
  `hookAction` to the action its owner declares hookable, and the hook data says which path it was.

  A Command's hook key is `hookAction ?? action`. `beforeCommit` hooks, `afterCommit` handlers, the
  `action` a hook and a handler are handed, the `command_outbox` row's `action`, the field-rule check,
  the slot projection, `extensions` claims, the buyer-self-service declaration and the hook-cycle
  bound all follow the hook key, and the `COMMAND_HOOK_DATA_MISSING`,
  `COMMAND_EXTENSION_UNCLAIMED` and `COMMAND_HOOK_CYCLE` messages name it. The audit entry, the
  domain event and command middleware — `admit`'s `meta.action` and `lineage.ancestors`, the
  `actions` filters, `ADMISSION_EXEMPT_ACTIONS` and `observe`'s entries — keep the audit `action`.

  The bus checks a `hookAction` before the Command is admitted or runs, and refuses it with
  `InvalidHookActionError` (a 500 defect, nothing written) unless it is hookable-action syntax
  (`hookableActionRe`), shares its audit action's namespace — the leading segment, `order` in
  `order.place_on_behalf` — and, on a bus with a hook registry, is declared hookable by a composed
  module, so a typo cannot silently run no hooks.

  A Command without `hookAction` behaves exactly as before; nothing to change.

- 8fa4c6c: **Overlay modules can no longer decorate the guard seams** (`specs/189-command-middleware/` FR-052, issue #1841; D-296, narrowing D-156.4; deprecated in 0.113.0).

  **Breaking change.** An overlay's `ctx.di.decorate('commandBus' | 'auditLogService' | 'eventBus' | 'emFactory', …)` now fails composition with `GuardSeamDecorationError`, raised before anything is wrapped, so the container keeps the root's own registration. The error names the overlay module, the guard seam and its replacement. Move each wrap before upgrading:

  - A wrap that measures or logs writes → an `observe` command middleware.
  - A wrap that refuses writes (rate limit, freeze, maintenance) → an `admit` command middleware.
  - A wrap that adds a write to one action → a `beforeCommit` command hook, if the owner declares the action hookable.
  - A wrap of `eventBus` → `ctx.subscribe`, or an `afterCommit` hook.
  - A wrap of `emFactory` → no replacement; ask the owning module for a port.

  Decorating another overlay module's registration, a workspace module's in this repository, or any other root-supplied registration (`redis`, `orm`, …) is unchanged. The 0.113.0 divergence report lists every affected decoration as a `deprecated-decoration` warning.

  - `@endora-commerce/platform`: the `kernel.decoration.deprecated` warning is gone with the path it described. `DecorationRecord.deprecated` and the `flags` parameter of the decoration `record()` are removed, so code that reads the field no longer compiles (TS2339): drop the read, since only the refused path ever set it. The `kernel.decorations` line no longer carries `deprecated: true`.
  - `@endora-commerce/cli`: the `deprecated-decoration` finding of `endora generate` (and of `check:divergence`) has severity `error`, so `endora generate` now exits non-zero over a guard-seam decoration instead of printing it under `warnings:`.

- 1283e79: **The slot projection** (`specs/193-admin-form-extensions/` issue #2080, FR-017, D-300.71 to D-300.78). In the replacement pattern the platform now sets a hidden core field from the slot value that replaces it, in the host's own Command. Additive: a composition with no projection behaves as before.

  - `fieldSlotHook` takes an optional `projects: { fieldSet, mismatchCode, entries: [{ key, from, project, current }] }`. `key` is typed against the field set, `from` against the slot schema, and `project`'s result by `FieldValueOf`. `./kernel` exports `FieldSlotProjections` and `FieldSlotProjection`.
  - `Command` gains an optional `fieldInput: { sent(), derive(values) }` (`CommandFieldInput` on `./commands`), and `FieldSetWriter` an optional `derivedInput: true`, the owner's per-writer consent.
  - The Command Bus runs a projection step after the `extensions` check and before `capture`. It derives the core values into the owner's input, refuses a sent core value that disagrees with the module's `mismatchCode` at the core key, and refuses a slot value whose projection the action's writer does not write (`422 FIELD_SLOT_INPUT_INVALID`). After `run`, an agreement check runs first in `beforeCommit` and holds a write of the core field alone to the stored slot value. A field-rule refusal on a derived key is reported at the slot's path with `projectedOnto`.
  - New composition refusals in `FORM_COMPOSITION_CODES`: `projection-unknown-field`, `projection-unknown-slot-key`, `projection-never-written`, `projection-scoped-writer`, `projection-writer-not-derivable`, `projection-conflict`, `derived-input-rule-check-only` and `projection-code-undeclared`.
  - `CommandHookRegistry` gains `slotProjections()`, `useFieldProjections(source)` and `projectionSource(action)`. `FormRegistry` is the source, and `composeModules` attaches it beside the field-rule check. `formDeclarationsFrom` derives each module's `errorCodes`.
  - `_lifecycle` declares and translates `FIELD_PROJECTION_INVALID`, and the `fieldSlots.notProjectedHere` sentence.

- 7f311d8: **A slot projection lists the writers it does not hold** (`specs/193-admin-form-extensions/` issue #2080, owner ruling D-300.80). Additive.

  - `fieldSlotHook`'s `projects` gains an optional `unprojected: [{ action, reason }]`: every other writer of a projected core key outside the hook's `on`, hookable or rule-check-only, with the deployment's reason. `fieldSlotHook` refuses an empty reason when the module registers.
  - The form registry seal refuses a projection that leaves such a writer unlisted (`projection-unlisted-writer`), and an `unprojected` entry that is no writer of a projected key, is in `on`, or is listed twice (`projection-unprojected-unknown`).
  - Nothing is refused at run time: those writers write the core field as before. A deployment that declares `projects` and has another writer of the core key must add `unprojected` before it boots on this release.

- 32c1fb4: **`GET /api/v1/admin/form-extensions` and the _Form extensions_ palette action** (`specs/193-admin-form-extensions/` WP-F; FR-072, US7, D-300.68).

  - `_lifecycle` serves `GET /api/v1/admin/form-extensions` behind `platform.modules.read`, in its own `ungatedRoutes` call beside the effective forms, wherever the root composes a form registry. It lists every sealed form and each module's code overrides on it, with every module's live presence: a switched-off owner, declaring module or overriding module is listed with `moduleEnabled: false`, never dropped. Overrides are placed per form by the rule `overriddenBy` uses. It sends no `ETag` and never reads the operator layer.
  - New pure `computeFormExtensions(sealed, isPresent)` beside `computeEffectiveForms`, exposed as `FormRegistry.formExtensions()`; before the seal it answers `{ forms: [] }`.
  - New `_lifecycle` palette action `open-form-extensions` on `/platform/form-extensions`, under `platform.modules.read`.
  - New bundle keys `actions.openFormExtensions.*` and `platform.formExtensions.*` in `_lifecycle`'s English and Polish bundles.

- 034e150: **Family-member overrides reach the forms** (`specs/193-admin-form-extensions/` WP-P7a, D-300.83 to D-300.86). Additive for every composition with no member override: its effective forms and their `ETag` are unchanged.

  - **Seal.** A member override with no `forms` applies to every form that shows its family (`attributeValues.*`); before, it applied to no form. A member's `position` must be `before` or `after` another member of the same family: one naming a section is `unknown-section`, one naming a declared key, another family's member or the member itself is `unknown-field`. A declared key placed next to a member is still `unknown-field`. Two modules setting one presentation kind on one member of one form are now `override-conflict`, which they could not be before because the override applied to no form.
  - **`FieldSetRegistration.familyMembers`** (optional): per family key the owner declares, a source of the live members, as full keys. A key that is not a family of the set is refused at the seal (`unknown-field`).
  - **Effective forms.** A form serves `members` (`EffectiveMember`) beside `fields`: label, help and position, operator over code, and `overriddenBy` and `operatorKinds` as for a field. A stored operator position that is not a sibling anchor is dropped and the code override's applies. A member row holding `hidden` or `readOnly` is not in force. `fields` never carries a member key.
  - **Form extensions.** A family's field entry lists `members` with their overrides, not filtered by presence.
  - **Operator layer.** `validateOperatorLayout` applies the member position rules, and admits a slot row anchored on a member of a family the form shows; `honouredPosition` takes the sealed field set as its first argument. `FormLayoutRegistry.layoutForm` takes an optional third argument, the live members, and the detail then lists a member row whose member is not live as `orphaned` and one anchored on a member that is not live with `position-fallback`. The new optional `FormLayoutRegistry.liveFamilyMembers(formId, rows)` asks each owner's source once, only for a form with a member row whose owner is present, and logs and leaves out a source that throws.

- 3c513e2: **Family-member rules** (`specs/193-admin-form-extensions/` WP-P7b, T113; D-300.88, D-300.89, D-300.92).

  - **Effective forms.** A family member's entry in `forms[].members` carries `validation`: the merged conjunction of the member's present tightenings, as a declared field's `validation` is, on every form that shows the family. A member no tightening reaches carries none, and a response with no member tightening is unchanged.
  - **Seal.** An override that sets `validation` on a family's own key (`attributeValues.*`) is refused with `override-not-accepted`, even when the family accepts `validation`, and the remedy names a member (`attributeValues.<code>`). The members' types are data, and the field-rule check reads a value only at the key a rule names, where no write has one for the family. A family's `label`, `help` and `position`, and a member's `validation`, are accepted as before.
  - **Seal, no `required` on a member.** An override that targets a family member (`attributeValues.<code>`, in any family) and whose `validation` sets `required` is refused with `override-not-accepted`: whether a member applies to a record is data, and a create holds every rule in force, so it would refuse every create of a record the member does not apply to. The remedy points to the owner, which keeps that presence: for a catalog attribute, its Required setting on the attribute set. A member's `minLength`, `maxLength`, `pattern` and `format` are accepted as before.

- 2282300: **A field set's owner may declare erasures** (`specs/193-admin-form-extensions/` T128; D-300.54; constitution 4.7.0 XV). Additive only.

  - `FieldSetRegistration` (`ctx.fieldSets`) gains an optional `erasures: readonly { action, objectType }[]`: the owner's Commands that remove or overwrite personal data to meet a legal or retention obligation. An erasure is never a writer, so no deployment's narrowed `validation`, `requiredWhen` or `writePermission` refuses it. It still runs on the Command Bus and is audited.
  - Only the set's owner can declare one, because only the owner may register the set (`foreign-field-set-registration`).
  - New composition refusal `erasure-is-writer` (in `FORM_COMPOSITION_CODES`): an action listed both in `erasures` and as a writer of the same set. A registration without `erasures` seals exactly as before.
  - An erasure does not count as a writer for `accepts-unenforceable`: a field that accepts a server-enforced kind still needs a registered writer.

- 575864d: **Field rules: several formats and patterns per field, and a writer's owner** (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §1 – §2).

  - **Two formats on one field are no longer refused.** `FormRegistry.seal` dropped the `override-contradiction` it raised for more than one format, so `platform.email` from one module and a granted package's `<moduleId>.corp_domain` both hold, by conjunction. The field-rule check already tested each format.
  - **`GET /api/v1/admin/effective-forms` serves `validation.patterns` and `validation.formats`**, every present module's, each to be tested on its own. It no longer joins several patterns into one expression, which re-bound a backreference across patterns and did not compile when two patterns named one group. `validation.pattern` and `validation.format` are deprecated and still served for one release when exactly one is in force.
  - **New composition refusal, `writer-owner-not-a-dependency`.** In `ctx.fieldSets(...)`, a writer's action must belong to the field set's owner or to a module the owner depends on. A hookable action belongs to the module that declares it in `hookableActions`. A rule-check-only action belongs to the module that lists it in `ruleCheckActions`, else to the namespace's module: the one that declares hookable actions in the segment before its first dot. A composition whose owner lists another module's action as a writer now fails at boot, naming the owner, the field set and the action. Every core writer passes.

- 2dc4a1d: **Who owns a rule-check-only writer's action** (issue #2030, owner ruling on #2086, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2).

  - `writer-owner-not-a-dependency` reads the owner of a rule-check-only action from the manifests' new `ruleCheckActions` first. An action no manifest lists still belongs to the module that declares hookable actions in its namespace.
  - `FormRegistry.seal` has three new refusals. `duplicate-rule-check-action`: two modules list one action in `ruleCheckActions`. `rule-check-action-hookable`: a listed action is a hookable action of any composed module. `shared-action-namespace`: two modules declare hookable actions in one namespace (the segment before the first dot). An overlay that names a hookable action in a core module's namespace now fails at boot; rename the action into the overlay's own namespace.
  - `formDeclarationsFrom(manifests)` (`./composition`) carries `ruleCheckActions`, and `FormDeclarationsInput` gains it as an optional member.

- c57bfcf: **Admin reads of extension data take an optional `readPermission`** (issue #2078). Additive only.

  - `defineColumnExtension` and a loader registered with `ctx.entityExtensionLoaders` accept `readPermission`, a permission code, beside `adminReads: true`. The host's admin detail and list reads omit the module's `extensions.<moduleId>` key for an actor who lacks it, as for a module that is off. The request is not refused, the rest of the record still reads, and the loader is not called and the columns are not queried for that actor.
  - The actor is the request's, asked as `fieldSlotHook` asks a `writePermission`: an administrator through `admin_roles`' checker, the system actor exempt, a bound API key refused, and no ambient context refused. `createSchemaExtensionReads` takes an optional `permissionChecker`, and the composition roots pass `containerPermissionChecker(container)`, newly exported from `@endora-commerce/platform/composition`, because a request's platform scope cannot resolve `permissionService`.
  - New refusals: `read-permission-without-admin-reads` when a declaration or loader names `readPermission` without `adminReads: true`; `undeclared-read-permission` at seal when the code is declared neither by the module nor by a module in its dependency closure. `EntityExtensionLoaderRegistry` takes the vocabulary as `permissions`, derived with the new `entityExtensionPermissionsFrom(manifests)`. Without it, every `readPermission` is refused.
  - `EntityExtensionLoaderRegistry` takes `columnReadPermissions`, the D2 column reader that `undeclared-read-permission` reads at seal, apart from `columnExtensions`, which stays the reader of `loader-and-columns-on-one-host`. `composeApp` passes `recordedSchemaExtensions` to both. `schemaExtensionContextRecorded` is newly exported from `@endora-commerce/platform/db` (D-300.69).

- 49e68e9: **A field set's `writePermission` can be read ahead of a write** (issue #2094, `specs/193-admin-form-extensions/` T107). The form registry, resolved as `formRegistry`, implements the new `FieldWritePermissionReader` exported from `@endora-commerce/platform/kernel`: `forbiddenFields(fieldSetId, keys, actor)` answers each key the actor may not change under the `writePermission` in force (the owner's, or a present module's), as `ForbiddenField` entries `{ key, permission, reason }`. It asks the composition's permission checker, as the field-rule check does, and gives the same answers: an administrator through `admin_roles`, a system actor exempt, a bound API key refused. It answers nothing for an unknown set or before the seal. It is a read for screens; the field-rule check on the write remains the control.
- 9be0de8: **The boot no longer refuses an unused form-override grant** (owner ruling of 2026-12-01, issue #2098). This relaxes a boot refusal. `FormRegistry.seal` used to throw `InvalidFormOverrideGrantError` with reason `unused` for a `formOverrideGrants` entry that no `formOverrides` entry of the package targets. A `fieldBehaviours` entry may use the grant, and the boot never sees behaviours, so the refusal is removed. `check:admin-forms` and `endora generate` refuse an unused grant instead (`unused-grant`). `FormOverrideGrantIssue` loses `'unused'`; code that matched on that reason can drop the branch. The other refusals (`unknown-field-set`, `unknown-module`, `not-a-package`, `package-name-mismatch`) are unchanged.

  **The effective forms name the modules admitted to contribute behaviours.** Each served form carries `behaviourModules`: every `deployment` module and every package granted the form's field set, the owner excluded, sorted, with presence applied, so a switched-off module is absent. `SealedFieldSet` gains `behaviourModules` (before presence). `./lifecycle` also exports `moduleOriginOf`.

- 438fdff: **The effective forms serve each slot's write permission as `slotPermissions`** (issue #2099, `specs/193-admin-form-extensions/` D-300.91). No published type changes; three new composition refusals.

  - `fieldSlotHook({ writePermissions })` is now the one write permission of a slot field the admin sees as well as the one the server enforces. `ctx.commandHooks` forwards each `fieldSlotHook` entry's `writePermissions` to the form registry, and `GET /api/v1/admin/effective-forms` serves them on every form of the field set the hooked writers write, as `forms[].slotPermissions: [{ key: '<moduleId>.<localKey>', writePermission }]`, in wire-key order. An entry of a module that is off is left out, and the property is omitted when none is left. A hook entry built by hand, not by `fieldSlotHook`, forwards nothing.
  - **New refusals at composition** (`FormCompositionError`): `slot-write-permission-conflict` when two `fieldSlotHook`s of one module give one key of one field set different codes; `undeclared-slot-write-permission` when a code is declared neither by the module nor by a module it depends on, as `undeclared-read-permission` judges an `adminReads` `readPermission`; `partial-slot-write-permission` when a key is guarded on some of the actions the module's `fieldSlotHook`s cover for a field set and not on others (a `fieldSlotHook` without `writePermissions` now forwards `{}` so the seal sees its actions) — the form would lock a field an unguarded writer accepts; give every hook of the key the same code, or none. A composition whose slot hooks name a code of an unrelated module no longer boots: declare the code in the module's manifest `permissions`, or depend on the module that declares it.
  - `FormDeclarationsInput` gains optional `permissionsByModule`, which `formDeclarationsFrom` derives from the manifests. A root that builds the form declarations by hand and seals slot write permissions passes it; without it every slot write permission is refused.

- a03438d: **`GET /api/v1/admin/effective-forms` serves each field set's server-enforced rules** (issue #2115, D-300.90, `specs/193-admin-form-extensions/` `contracts/field-overrides.md` §2). Beside `forms`, the body carries `fieldSets`: for each field set whose owner is effectively present — whether or not any form over it is served — every core key on which a merged validation, a `requiredWhen` or a `writePermission` is in force, with exactly the values a served form carries for that key. `overriddenBy` lists only the server kinds; the operator layer and presentation kinds never reach it, and slot keys are never listed. A set with no such key has no entry, and the key is absent when no set has one. It is computed in the same build as `forms`, so it shares the memo and the `ETag`.
- b225868: **`GET /api/v1/admin/effective-forms` serves `requiredWhenConditions`** (issue #2129, D-300.94): on each field in `forms[].fields` and `fieldSets[].fields`, every present module's `requiredWhen`, one per contribution, in module order, as declared. The deprecated combined `requiredWhen` is served as before — one contribution as declared, several as `{ any: [...] }` — and is now left out when that combination would break the condition caps. Composition no longer refuses, with `override-conflict`, two modules' `requiredWhen` on one field that are each within the caps but not together; a deployment that failed to start for that reason now starts. The field-rule check is unchanged: it already held each contribution on its own changed fields.
- 1762e6f: `CommandBus` gains `checkFieldRules(probe)`, and `@endora-commerce/platform/commands` exports it with
  its `FieldRuleProbe` type (`specs/193-admin-form-extensions/` D-300.95, issue #2156). The method
  runs the field-rule check `run` would run in `beforeCommit` for a Command's hook data, and writes
  nothing. Before the check it does what `run` does first: it resolves the actor (failing closed
  without a tenant), checks `hookAction`, refuses an undeclared `buyerSelfService`, and runs the
  projection step's derive and agreement check. It runs no `admit` middleware, no module hook, no
  audit entry, no outbox row and no event. A refusal is the `HttpError` the real run throws:
  `422 FIELD_RULE_VIOLATION` or `403 FIELD_WRITE_FORBIDDEN`. The change is additive.
- 67727e7: The kernel mints a caller grant per entry of a manifest's `buyerSelfServiceCalls`, and an owner
  port checks it before it builds a buyer's own Command (owner ruling D-296.15, issue #2207).

  **Breaking change.** An owner port that offers a `buyerSelfService` option and asks for the check
  refuses `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` anything but that grant — a bare `true`, a
  copy, the owner's own grant, another action's, another composition's — and writes nothing. List
  the owner's action in your manifest and pass `ctx.buyerSelfServiceCallGrant(action)`:

  ```ts
  // manifest
  buyerSelfServiceCalls: ['customer_account.create'],
  // registerModule
  const grant = ctx.buyerSelfServiceCallGrant('customer_account.create');
  ```

  - Composition fails with `BuyerSelfServiceCallGrantCompositionError` (exported from
    `@endora-commerce/platform/commands`) for an action no manifest lists in
    `buyerSelfServiceActions`, the caller's own action, an owner that is not one of the caller's
    `dependencies`, `acknowledgedDependencies` or `refuses-without` edges, or a grant the manifest
    does not list.
  - `ctx.buyerSelfServiceCallCheck(action)` hands an owner the check for one of its own actions; a
    module asking for another module's is refused.
  - `BuyerSelfServiceCallGrantRegistry` and `buyerSelfServiceCallsFrom(manifests)`
    (`@endora-commerce/platform/composition`); `composeModules` seals the registry from
    `commandHooks.buyerSelfServiceCalls` right after the owner grants. The bus never accepts a caller
    grant as `Command.buyerSelfService`.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-call-grant

- aa2ce81: A buyer-self-service claim now runs only with the grant the kernel minted for its action (owner
  ruling D-296.14, issue #2172). `Command.buyerSelfService` makes the field-rule check skip a buyer's
  own storefront write, and the Command Bus checked only that some manifest listed the action in
  `buyerSelfServiceActions`, so a Command any installed module built with another module's action
  and `buyerSelfService: true` was exempted.

  **Breaking change.** `Command.buyerSelfService` is typed `BuyerSelfServiceGrant` (exported from
  `@endora-commerce/platform/commands`, with `BuyerSelfServiceGrantCompositionError`); `true` no
  longer compiles, and a Command that still carries it is refused at run time. Replace the flag with
  the module's own grant:

  ```ts
  // before
  return { action: 'organization.register', /* … */ buyerSelfService: true, run };
  // after — in registerModule:
  const registration = ctx.buyerSelfServiceGrant('organization.register');
  // …and in the factory:
  return { action: 'organization.register', /* … */ buyerSelfService: registration, run };
  ```

  - `ctx.buyerSelfServiceGrant(action)` returns the frozen grant of an action the module's own
    manifest lists in `buyerSelfServiceActions`, judged at the call: composition refuses an action no
    manifest lists, or another module's, with `BuyerSelfServiceGrantCompositionError`.
  - The Command Bus refuses `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND` a claim that is not the grant
    minted for the Command's hook key — a bare `true`, a copy, another module's grant, another
    composition's — before root admission and before a child's admission, with or without middleware.
    `checkFieldRules` binds its probe's claim the same way (`FieldRuleProbe.buyerSelfService` is the
    grant too). A claim on an action no manifest lists is still `UndeclaredBuyerSelfServiceActionError`.
    Children inherit a bound claim and need no grant.
  - `BuyerSelfServiceGrantRegistry` (`@endora-commerce/platform/composition`): a root builds one and
    hands it to `new CommandBus(…, { buyerSelfServiceGrants })` and
    `composeModules({ buyerSelfServiceGrantRegistry })`, which seals it before the first module
    registers from `commandHooks.buyerSelfServiceActions`.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-buyer-self-service-grant

- fd6382c: A declared erasure now passes a catch-all command-middleware `admit` (owner ruling D-296.11 of
  2026-12-03, issue #2161). An `admit` whose `actions` is `'*'` or a prefix no longer matches a
  Command an owner lists in its field set's `erasures` — today `customer_account.anonymized` and
  `organization.anonymized` — nor any Command running under one; only an `admit` that lists the action
  exactly can refuse it, which is how a deployment keeps a legal hold. `observe` still runs, and
  `ADMISSION_EXEMPT_ACTIONS` is unchanged. In 0.113.0 such a rule (a maintenance switch, a rate limit)
  made the retention sweep fail on every tick and anonymise nothing.

  - `FormRegistry.erasureActions()` answers the erasures the form seal validated, and the composer
    seals the form registry before the command-middleware registry and hands them over as
    `CommandMiddlewareCompositionInput.erasureActions`.
  - Each `kernel.command-middleware` plan entry carries `erasures`, the erasures it names exactly, and
    each `admit` that names one logs `kernel.command-middleware.erasure-admission` (`warn`) at boot.
  - `isCommandAdmissionRefusal(error)` on `@endora-commerce/platform/commands` tells a
    `CommandRefusedError`, `COMMAND_ADMISSION_FAILED` or `COMMAND_ADMISSION_TIMEOUT` from any other
    failure.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-admission

- 01c8a0b: A declared erasure now runs only with the erasure grant the kernel minted for it (owner ruling
  D-296.12, issue #2171). Since D-296.11 a declared erasure, and every Command under it, passed a
  catch-all or prefix `admit`, and the bus decided "this is an erasure" from `command.action` alone, so
  a Command any installed module named `customer_account.anonymized` passed a deployment's `'*'` rule
  with every child it ran.

  - `ctx.erasureGrant(action)` returns the frozen `ErasureGrant` of one of the module's own declared
    erasures, for its Command factories to close over. Composition refuses an action that is not a
    declared erasure, or that another module declared, with `ErasureGrantCompositionError` (exported
    from `@endora-commerce/platform/commands`, with the `ErasureGrant` type).
  - `Command.erasure` carries the grant. The Command Bus refuses `500 COMMAND_ERASURE_UNBOUND` a
    declared erasure without its grant, and a grant that is not the one minted for the Command's own
    action, before root admission and before a child's admission, with or without middleware. Only a
    bound erasure starts the lineage its children pass catch-all admission under; the children need no
    grant of their own.
  - `ErasureGrantRegistry` (`@endora-commerce/platform/composition`): a root builds one and hands it to
    `new CommandBus(…, { erasureGrants })` and `composeModules({ erasureGrantRegistry })`, which seals
    it after the form registry from `FormRegistry.erasureDeclarations()` and hands its `actions()` to
    the command-middleware seal.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-grant

- 8b82f19: The form seal reads every composed manifest's `erasureActions` (ruling D-296.13,
  issue #2189) and adds each to the sealed erasure set beside the field sets' `erasures`, so
  `ctx.erasureGrant(action)` mints its grant and the command-middleware seal shields it from
  catch-all and prefix `admit`s. `formDeclarationsFrom` carries the lists as
  `FormDeclarationsInput.erasureActions`; `composeModules` keeps only the listings of modules it
  composes. A listed action is the listing module's whatever its namespace. Composition refuses, with a `FormCompositionError`:

  - `duplicate-erasure-action` (new): two modules list one action;
  - `erasure-owner-mismatch`: the action is another module's hookable action, or lies in another
    module's hookable namespace or in a namespace another module declares an erasure in;
  - `erasure-is-writer`: the action is listed in a `ruleCheckActions`, or registered as a field-set
    writer;
  - `erasure-declared-twice` (new): a field set also declares the action an erasure.

  Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-admission

### Patch Changes

- ea46501: `module:status` builds the migration catalogue only for an output that shows it (issue #1939): one
  module asked for by id, or `--json`. A plain `module:status`, with or without `--filter`, no longer
  calls `OperatorRuntime.migrations` or reads the migrator's executed list.

  When the catalogue or the executed list cannot be read, the module table is still printed and the
  command still exits 0. The error goes to stderr as `[migrations] <message>`; one module by id shows
  `MIGRATIONS  (could not be read: <message>)` under its row, and `--json` leaves `migrations` off
  every row. Before, the whole output was replaced by a `[status]` error.

- ea46501: `@endora-commerce/platform/lifecycle` exports `migrationCatalogueFor(configured, entries)` (issue
  #1940). It takes the migration order a host built its ORM configuration from (`{ registered,
ownership }`, for example the result of `discoverConfiguredMigrations`) and the instance-resolved
  manifest entries, and returns the catalogue `module:status` lists from: the same order, with every
  overlay module in `entries` covered. An overlay module that ships no migration owns `[]` instead of
  `null`.

  The instance entry point (`runInstanceOperatorCommand`) already built its catalogue this way and now
  calls this function. A host that supplies `OperatorRuntime.migrations` itself should return
  `migrationCatalogueFor(await yourConfiguredMigrations(), entries)`. Otherwise `module:status <id>`
  prints "not known to this platform's migration order" for a migration-less overlay module instead of
  "(no migrations)".

- 18549a1: **An administrator who holds a field's `writePermission` may write it over HTTP** (issue #2103). Fix only; no published type changes.

  - `FormRegistry` asked a `writePermission` through the request's platform scope by default. That scope is a child of the process root, which `composeApp` leaves empty, so it resolved no `permissionService` and every administrator was refused `403 FIELD_WRITE_FORBIDDEN`, holders included. `composeApp` now passes `permissionChecker: containerPermissionChecker(container)`, so the field-rule check asks the composed `admin_roles`.
  - `fieldSlotHook` asks its `writePermissions` of the same checker. The Command Bus hands each `beforeCommit` hook the permission checker of the field-rule check source the hook registry carries, so the hook context is unchanged. Outside a bus, or on a bus with no source, the hook falls back to the platform scope as before.
  - `FormRegistry` exposes the checker it uses as `permissionChecker`, and `CommandHookRegistry` answers it as `fieldPermissionChecker()`. Both are on `@endora-commerce/platform/composition` only.

- 08c7034: **The form registry refuses a malformed erasure declaration at boot** (#2105; `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). Two new composition refusals on `FieldSetRegistration.erasures`, beside `erasure-is-writer`:

  - `erasure-owner-mismatch` — the erasure's action is not an action of the field set's owner. Ownership is decided as for writers: the hookable declaration, then `ruleCheckActions`, then the action's namespace. A namespace typo (`customer_acount.anonymized`) and another module's action are now refused, and the message names the module that owns the action.
  - `erasure-object-type-mismatch` — the erasure's `objectType` is not the one objectType every writer of the set writes. A set whose writers disagree, or that has no writer, admits no erasure.

  An erasure grants no exemption by itself, so nothing changed at run time; a declaration that was silently wrong now fails composition instead. A typo in the verb of an action in the owner's own namespace (`customer_account.anonymised`) still resolves to the owner and is not caught at boot; the owner's derived writer test catches it. `customer_accounts`' declaration (`customer_account.anonymized`, `customer_account`) is admitted unchanged.

- f61881c: **Behaviour change:** a customer actor (or any actor that is neither the system actor nor an administrator) no longer receives `adminReads` extension columns guarded by `readPermission`; a bound API key was already refused and still is.

  A module's `readPermission`-guarded admin reads (`?extensions=<moduleId>`, served by `createSchemaExtensionReads` from
  `@endora-commerce/platform/db` with its default actor check) are now served only to the system actor and to
  administrators (issue #2112). An administrator, including the real administrator of an impersonation, is still asked
  for the permission through `admin_roles`' checker; the system actor is still exempt, and an unbound API key, which
  resolves to the system scope (feature 062), stays exempt with it. Every other actor is now refused and gets no key
  for the guarded module: a customer acting for themselves, an `admin` actor carrying no admin user id, and any actor
  kind the check does not know. Before, any actor that was neither an administrator nor a bound API key was let
  through; a bound API key was already refused. A caller passing its own `mayRead` is unaffected, as are unguarded
  modules, the request itself and the rest of the record. No setting, permission or migration changes.

- de0e9c6: **The _Form extensions_ screen keeps its slot fields when module presence cannot be read** (issue #2113, `specs/193-admin-form-extensions/` FR-072).

  - When the module-presence request fails, `/platform/form-extensions` keeps every form's slot-fields table instead of dropping them all, and shows a warning that presence could not be read, so the slot fields' _Switched off_ marks may be missing or out of date. The code overrides' marks are the server's and are unaffected. `_lifecycle` ships the note as `platform.formExtensions.presenceUnknown` in `en` and `pl`.
  - The screen's sidebar entry, its `open-form-extensions` palette action and its empty state draw `Puzzle` instead of `ClipboardList`, which _Custom fields → Form layout_ draws.

- 3180880: **Starting the API and the worker at the same moment on a database that has never booted no longer aborts one of them on the default sales channel or the settings manifests** (issue #2130). Both processes run `DefaultChannelReconciler` and `ManifestReconciler` at boot; each found the same rows missing and inserted them, and the slower one failed on a duplicate key (Postgres `23505`) on `sales_channels`, `setting_groups` or `settings`. The inserts are now idempotent (`on conflict do nothing`). A setting group or setting is written together with its declared channel scope in one statement, so the process that loses the race reads the row back complete and reconciles it as a later boot would. The process that loses the default-channel race reports `no_change` with the channel the other one inserted. What the reconcilers update, what they leave to operators, and the dry-run path are unchanged. A new `json` setting declared with `defaultValue: null` is now stored as the JSON literal `null`; the create path sent SQL NULL, which the `NOT NULL` column refused. A setting declared with no `defaultValue` at all is refused with `ManifestSchemaInvalid`, naming the code.
- 202a350: `schemaExtensionReads` (`createSchemaExtensionReads`) now refuses a side-table loader value that
  nests a class instance other than a `Date` — a `Map`, a `Set` or a class of your own — with
  `EntityExtensionLoaderOutputError`, naming the module, the host, the record id and the path to the
  value. It used to send such a value as `{}` on the host's admin read (`?extensions=<moduleId>`),
  silently dropping its contents. A nested `Date` is still sent as its ISO string. If your
  `adminReads: true` loader answers a `Map` or a `Set` inside its value, convert it to a plain object
  or an array in `load` (issue #2035).
- 061df61: Raises the floors of third-party runtime dependencies to the versions this release is built and
  tested against, and adapts the code that had to follow them. Nothing exported is removed or changed incompatibly, and no peer range
  moves.

  - `@endora-commerce/platform`: `@fastify/cookie` ^11.1.5, `@fastify/cors` ^11.4.3,
    `@fastify/helmet` ^13.2.0, `@fastify/type-provider-zod` ^1.0.3, `argon2` ^0.45.2,
    `fastify-plugin` ^6.0.1, `pino` ^10.4.0, `pino-pretty` ^13.2.0. Stored password hashes are
    unaffected: `argon2` 0.45 writes and verifies the same `$argon2id$v=19$m=…,t=…,p=…` strings.
  - `@endora-commerce/contracts` and `@endora-commerce/llm-client`: `zod` ^4.6.7. Zod 4.4–4.6
    tightened some validators — `z.iso.datetime()` now requires seconds, and string length bounds
    count code points rather than UTF-16 units.
  - `@endora-commerce/cms-components`: every `@tiptap/*` dependency moves together to ^3.35.1, so
    the graph holds one `@tiptap/core`; `lucide-react` to ^1.82.0.
  - `@endora-commerce/admin-kit`: `ReferenceField` keeps its `id`, ARIA attributes and classes on
    `@tiptap/react` 3.35, whose `useEditor` re-applies its own options and dropped attributes set on
    the live editor — the field lost the `id` its `<label>` points at.
  - `@endora-commerce/test-kit`: `expectFieldSetMatchesSchemas` reads bounds and integer formats
    from a schema's checks (Zod 4.6 no longer writes them into `_zod.bag`) and treats a key with a
    `.default()` / `.prefault()` — `defaulted` from Zod 4.6 — as not required on create. It still
    reads schemas built with Zod 4.3–4.5.
  - `@endora-commerce/cms-components`, `@endora-commerce/page-builder-core` and
    `@endora-commerce/mod-i18n`: `RichContentEditorField`'s text box is named by the new field text
    `richText.editor` ("Text editor" / "Edytor tekstu") and marked `aria-multiline`. TipTap 3.35
    keeps the editor's `role="textbox"` where 3.31 dropped it on an options update, and a text box
    must have an accessible name.
  - `@endora-commerce/platform` (error envelope): a request body that is a union of shapes again
    names the failing field in `details[].path` (e.g. `lines` for one line past
    `REQUEST_LINE_ITEMS_MAX` on `POST /api/v1/returns`) instead of `''`. Zod 4.6 aborts a union
    branch on an oversized array, so every branch failed and the union reported itself; the envelope
    now answers with the one branch whose shape the request has, when exactly one failed only on
    values.

- 3df8495: `erasure-owner-mismatch` names the manifest that trespassed (issue #2256). When a deployment overlay
  or a package listed an `erasureActions` entry in a namespace a core module declares erasures in,
  and its module id sorted first, the composition was refused naming the core module. A core module's
  claim on its namespace now wins over a package's, and a package's over a deployment's, so the
  refusal points at the overlay's manifest.
- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [32c1fb4]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ad40d0c]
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
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [74de9d9]
- Updated dependencies [f85c47b]
- Updated dependencies [de0e9c6]
- Updated dependencies [abbb71e]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [56c9c78]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0

## 0.113.0

### Minor Changes

- 96cdc66: `SalesChannelMembershipService.replaceChannelsForEntity` (`salesChannelMembershipPort`) now answers `previousChannelIds`: the entity's channel ids before the replacement, sorted, from the writer's own read on the manager it writes on (inside the caller's transaction when it passes `em`). It is set both when the set changed and when it was already in place. `MembershipMutationResult` gains it as an optional field; the other mutations do not set it, and existing callers are unaffected (issue #1821).
- 16901b6: **Side-table entity extensions: declared, verified at `migrate` and at boot** (issue #1834, `specs/187-side-table-extensions/`). A module that keeps a table of its own whose single-column primary key is a cascading foreign key to an extensible host's primary key declares it in its manifest's `extends` (see `@endora-commerce/contracts`), and the platform holds it on identical terms for core modules, installed packages and overlay modules:

  - **Composition** — `resolveEntityExtensions` (on `./db`) refuses a host that is not extensible (`host-not-extensible`, listing the nine), a host owner outside the module's dependency closure (`host-not-a-dependency`), a module declaring on its own aggregate (`self-extension`) and a table declared twice (`duplicate-table`). The manifest registry, the static registry every `module:*` command builds (`module:install` exits 65) and the migration merge all ask it. `ENTITY_EXTENSION_HOSTS` maps each `<ownerModuleId>.<EntityClassName>` to its `EntityExtensionHost`.
  - **ORM discovery** — after the declared-columns rule, every ORM initialisation holds each custom-field host binding to the class mapping its table (`host-binding-mismatch`) and each declared table to an entity of the declaring module (`table-not-owned`), keyed by exactly one property (`primary-key-not-single`) of the host key's type (`primary-key-type-mismatch`), with the tenancy its host admits (`tenancy-mismatch`): a side table of `organizations` is `@GlobalEntity()` or `@OrgScoped()` keyed by its primary key; of an `@OrgScoped` host, `@TransitivelyScoped('<HostClass>', '<pkProperty>')` — never a copied `organization_id`; of a global host, `@GlobalEntity()`; of a rule-scoped host, `@RuleScoped()`. `mikroOrmConfigFrom` takes `entityExtensions` (defaulting to what the merge resolved) and `coreEntityOwners`.
  - **The database** — one catalog query, inside the `migrateUpVerified` transaction after D2's verifier and read-only in `composeApp` after the ORM opens: a declared table must exist (`table-missing`) with a foreign key equal to its primary key referencing its host's primary key (`foreign-key-missing`) and `on delete cascade` (`foreign-key-not-cascade`). A finding rolls the `migrate` run back, or stops the boot, with `EntityExtensionDriftError` naming every finding.
  - **Undeclared side tables** — a table whose primary key is a foreign key to a host's and which nothing declares is logged at `warn`: `undeclared-entity-extension` when a composed module's entity maps it (naming the `extends` entry to add), `unowned-entity-extension` when none does. **In this release `ENTITY_EXTENSION_UNDECLARED_POLICY` is `'warn'`; from the next release an undeclared side table a composed module owns is refused at `migrate` and at boot.** Add the declaration now. An unowned one stays a warning.
  - **`module:schema-extensions`** — `list` prints an `Entity extensions (side tables)` section (and `--json` an `entityExtensions` key) with each side table's module, origin, host, table, constraint and status (`verified`, `violation:<rule>`, `undeclared`, `unowned`), derived on each run and never written to the ledger; `audit-packages` prints one verdict per installed package's `extends` entry without a database; `drop` on a module with only side tables says they go with `module:uninstall --hard`.

  A composition that declares nothing and keeps no such table pays one catalog query at `migrate` and at boot, and nothing changes for it.

- 76b51f4: **Breaking change** (issue #1835, owner ruling on #1983): `ModuleContext` gains a new **required** member, `entityExtensionLoaders(entries)`. Code that only calls a context the platform builds needs no change; code that constructs a `ModuleContext` object of its own (a hand-written test double) fails to type-check until it adds the method.

  **Side-table extensions on host read ports** (`specs/187-side-table-extensions/` B1). A module whose manifest `extends` a host registers one bulk loader per host with `ctx.entityExtensionLoaders([{ host: 'organizations.Organization', schema, load: async (ids, { em }) => Map }])` (new `EntityExtensionLoaderEntry` on `./kernel`). The module id is stamped by the context; registration is refused as `EntityExtensionInvalidError` for a host the manifest does not extend (`loader-without-extension`), a second loader for one host (`duplicate-loader`) or a call after composition (`registration-after-seal`).

  The kernel registers `entityExtensionReads` (`EntityExtensionReads` on `./kernel`): a host read port hands it the records it authorised with the caller's `include` and its own entity manager. Without `include` the records come back as given and nothing runs. With it: at most 8 distinct includes (`422 VALIDATION_FAILED` past that or for anything but `extensions.<moduleId>`); an include no composed loader serves for the host is `422 ENTITY_EXTENSION_UNCLAIMED` before any loader runs; a switched-off module is skipped (key absent); each present module's loader is called once, in include order, with the records' ids, its values parsed with its schema (`EntityExtensionLoaderOutputError`, 500, on a refusal) and attached as `extensions.<moduleId>` (`null` without a value). `lazyEntityExtensionReads(resolve)` (on `./kernel`) is how a host module holds it, so a read without `include` resolves nothing.

  New on `./composition`: `EntityExtensionLoaderRegistry`, `entityExtensionDeclarationsFrom(manifests)` and `createEntityExtensionReads`; `ComposeModulesOptions` gains `entityExtensionLoaderRegistry`, sealed after the command-middleware registry. `composeApp` builds the registry from the composed manifests and registers `entityExtensionReads`.

- 8f34079: **Breaking change** (issue #1848): an instance's overlay code is compiled, and a compiled tree that no
  longer matches `apps/` refuses to start.

  Overlay modules under `apps/<deployment>/modules/` used to be loaded as TypeScript with the types
  stripped, which strips decorators with them. They are now compiled like the rest of the backend:

  - `endora build overlays [--watch]` (new) refuses a broken layout, compiles `apps/` with the
    instance's own `tsc -p backend/tsconfig.apps.json` into `backend/dist/apps`, and copies each
    module's `i18n/` beside the code. The backend member's `build` is
    `tsc -p tsconfig.json && endora build overlays`, and `dev` runs `endora build overlays --watch`.
  - The compiled entry points (`index`, `worker`, `cli`, `module-commands/runtime`) compose from
    `backend/dist` and pass the instance root as `deploymentSourceRoot`. Before importing any overlay
    code, the platform compares every compiled unit with its source. An edit that was not rebuilt
    (`stale`), a module that was never built (`unbuilt`) or a compiled file whose source is gone
    (`orphan`) is refused with both paths and `Rebuild: pnpm run build`.
  - An overlay module is flat and is not a package. A `manifest.ts` below a module's root
    (`nested-module`) and a `package.json`, `tsconfig*.json` or bundler or test configuration inside
    a module (`package-in-disguise`) are refused by the build and by every process that resolves
    overlay modules.
  - `ComposeAppOptions`, `RunCliOptions` and `InstanceOperatorRuntimeOptions` take an optional
    `deploymentSourceRoot`. Without it, one line at boot says that freshness was not compared.
  - `@endora-commerce/cli` is declared in every new instance, because `build` runs it.

  **Upgrading an instance from 0.112.0 takes two runs of `pnpm run upgrade`.** The first run is made
  by the 0.112.0 CLI. It moves every release package to 0.113.0 and runs `setup`, and the instance
  keeps starting on its old wiring: overlay code is not compiled, and one line at boot says nothing
  was compared. The second run is made by the 0.113.0 CLI. It finds the instance at 0.113.0 and
  brings the wiring to the new rendering:

  - `backend/src/index.ts`, `backend/src/worker.ts`, `backend/src/cli.ts` and
    `backend/src/module-commands/runtime.ts` are rewritten;
  - `backend/tsconfig.apps.json` is written if it is absent;
  - the backend member's `build`, `dev` and `typecheck` scripts, the root `typecheck`, and the
    `typecheck` term of `setup` are moved.

  A file is rewritten only while it is exactly what 0.112.0 wrote. A file you edited is reported and
  left as it is. Re-apply your edit to the new rendering, which `endora new instance` shows, and run
  `pnpm run build`. From 0.113.0 on, one run of `pnpm run upgrade` does both halves: it hands the
  rest to the CLI it just installed (`endora upgrade --finish`).

- 4ec838b: Principle XI at boot (issue #1849, `specs/190-overlay-full-modules/` FR-020 – FR-021). The platform
  refuses to configure the ORM when a persisted entity carries no tenancy classification
  (`@OrgScoped`, `@CustomerScoped`, `@TransitivelyScoped`, `@RuleScoped` or `@GlobalEntity`), or more
  than one. The refusal is `UnclassifiedEntityError`, raised by `configuredEntitiesFrom` before any
  connection opens. It names every such class and who contributed it (`core` or the npm package name),
  in every process that configures the ORM: the API, the worker, `migrate`, `module:*` and the test
  harness. Embeddables and abstract bases are exempt, as MikroORM's own metadata records them.

  **Upgrade note.** An installed third-party package whose entity has no classification, or two, now
  stops the boot instead of running untenanted. Add exactly one classification decorator to each such
  entity. No package in this repository is affected.

- 223cec6: An overlay module may own database tables (issue #1850, `specs/190-overlay-full-modules/`
  FR-030 – FR-038). The platform reads the active deployment's overlay schema at runtime, as it reads
  an installed package's, and the refusals that stopped it are removed.

  - **Entities.** `backend.ts` exports `entities`, an array of classes. Each class needs exactly one
    tenancy classification and decorators from `@mikro-orm/decorators/legacy`. Every class under the
    module's `entities/` that carries entity metadata must be in that export.
  - **Migrations.** The module's `migrations/` directory is read one file at a time, with no barrel.
    Each file is named `<YYYYMMDDTHHmmss>_<module-segment>_<slug>` and exports exactly one class
    whose name the filename derives (`Migration<STAMP><PascalCaseTail>`), scoped by the module id.
    The migrations are ordered by the manifest's `dependencies` and owned by the module, so
    `module:uninstall --hard` reverts them. Each one runs inside the foreign-schema guard with the
    module's own entities as its owned set and no exemption. A write to another module's table is
    refused at `migrate` and the run rolls back.
  - **Refusals.** A schema that breaks these rules stops the API, the worker, `migrate` and every
    `module:*` command before anything opens. The refusal is `OverlaySchemaError`, and its `verdict`
    is `entities-not-array`, `entity-not-class`, `migration-file-shape` or
    `overlay-entity-unexported`. Each is printed as one sentence naming the file.
  - **API.** `configuredEntitiesFrom({ coreEntities, env, deploymentRoot })` and
    `discoverConfiguredMigrations(sources, env, deploymentRoot)` take the directory that holds
    `apps/`. Without it, or with `DEPLOYMENT` unset, the result is unchanged. `MigrationOrigin` gains
    `'overlay'`, and `ConfiguredMigrations` gains `overlays`. `composeApp`'s ORM reads the overlay
    schema from its `deploymentRoot`.
  - **Deprecated.** `refuseOverlaySchema` in `@endora-commerce/platform/composition` no longer
    refuses anything and is removed in 0.114.0. It is kept as a no-op so the 0.112.0 `migrate.ts`
    still loads on an upgrade's first run. `endora generate` no longer refuses a `migrations/` or
    `entities/` directory under an overlay module.
  - **Not yet scaffolded.** `endora new module --entities` and `--tenant-scope` still refuse for an
    overlay module, and say to write the entity and the migration by hand.

  **Upgrading an instance.** `backend/src/migrate.ts` imports `refuseOverlaySchema`, which now does
  nothing; delete the import and the call before 0.114.0, which removes it.
  `backend/src/mikro-orm.config.ts` does not yet pass the deployment root, so without it overlay
  migrations are not applied. `endora upgrade` rewrites both files while
  they are still exactly what 0.112.0 rendered. The new `mikro-orm.config.ts` passes
  `deploymentRoot` (`backend/dist`), and `migrate.ts` catches a refusal with `exitOnRefusal`. A file
  you edited is reported and left as it is. In that case, delete the `refuseOverlaySchema` import and
  call, and pass `deploymentRoot: fileURLToPath(new URL('.', import.meta.url))` to
  `configuredEntitiesFrom` and as the third argument of `discoverConfiguredMigrations`.

- 9ba6c77: An overlay module that owns tables now has a visible lifecycle and a place in the divergence
  report (issue #1851, `specs/190-overlay-full-modules/` FR-045 – FR-047).

  - **`module:status` lists a module's migrations.** `module:status <id>` prints the migrations the
    module owns under its row. Each one shows its class name, its origin (`core`, `external` for an
    installed package, `overlay`, `generated`) and whether the database has applied it or it is
    still pending. With `--json`, every row carries the same list as `migrations`. The listing comes
    from the order `migrate` runs and the ownership `module:uninstall --hard` reverts by, so it shows
    exactly what a hard uninstall would revert. A host passes that order through the new optional
    `OperatorRuntime.migrations`. `instanceOperatorRuntime` passes the instance's own order, so an
    instance's `module:status` lists its overlay modules' migrations with no change to its wiring.
    A runtime without it lists no migrations, as before.
  - **`column-extension` divergence kind.** `DivergenceKind` in `@endora-commerce/contracts` gains
    `'column-extension'`. `DivergenceDetail` gains its detail, which carries `dataRung: 'D2'` and
    the physical `x_*` columns. `endora generate` records one entry for each
    `defineColumnExtension(…)` call in an overlay module, keyed
    `column-extension:<module>:<host>`. The entry's subject is the host table and its owner is the
    module that owns the host. Like every other kind, it needs a sentence in the deployment's
    `divergence.ts` `reasons`. A host it cannot read as a literal is reported as `computed-subject`,
    and a table that is not an extensible host as `unowned-subject`. An exhaustive `switch` over
    `DivergenceKind` needs one more case.
  - **An overlay module's own tables are not a divergence.** The report's `notRecorded` boundary
    now names "an overlay module's own entities and migrations". After upgrading, run
    `endora generate` to re-render `divergence.generated.md` and `.json`. The re-rendered files
    carry the new boundary line and the new kind in `recorded`.

- 0de7d8b: An overlay module's `x_*` columns are checked against the whole composed module graph (issue
  #1853, `specs/190-overlay-full-modules/` FR-065 – FR-066).

  - **V10 follows dependencies through core and the installed packages.** An overlay module that
    exports `schemaExtensions` passes V10 (`host-not-a-dependency`) when the host's owning module
    is anywhere in its dependency closure. That closure now runs through core modules and the
    installed packages as well as the deployment's other overlay modules. So an overlay that
    depends on `customers` can declare columns on `organizations` without naming `organizations`
    directly. `discoverConfiguredMigrations` builds the graph for you. If you call
    `overlaySchemaContributionsUnder` or `discoverOverlaySchema` yourself, pass the edges of the
    modules outside the overlay root in the new option `OverlaySchemaOptions.composedDependencies`.
    Without it, a dependency outside the root counts as a direct edge only, as before.
  - **`configuredEntitiesFrom` no longer checks overlay `schemaExtensions`.** It builds the entity
    set without the composed graph, so it could refuse a declaration that the migration merge
    accepts. It now reads overlay modules with the new option
    `OverlaySchemaOptions.schemaExtensions: false`, which skips V9 – V11 and contributes no
    declarations. The merge and the ORM configuration built from it still check and use every
    declaration.
  - Nothing else changes for an overlay declarer. The generated step at the head of its block, the
    `schema_extensions` ledger rows under its id, the verifier, `module:schema-extensions list` and
    `drop`, and the `orphaned` rows a hard uninstall leaves all work as they do for an installed
    package.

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

- dae6119: MikroORM 7 changes in `@endora-commerce/platform`'s own exports (issue #1866):

  - `migrateUpVerified(orm, …)` (`./db`) resolves to MikroORM 7's `MigrationInfo[]` (`{ name, path? }`)
    instead of 6's `UmzugMigration[]`; `runMigrationCommand` drives `orm.migrator`.
  - A guarded package migration is offered no query builder: MikroORM 6's connection-less
    `this.getKnex()` is gone with knex, and `getKysely()` is refused on its entity manager.
  - `queryText(query, platform?)` (`./db`) renders a `raw()` fragment and a native query builder with
    their own parameters, and throws on a statement of a shape it cannot render instead of judging
    `[object …]` text.
  - The excluded-set tenant predicate is a `raw()` subquery instead of a connection-less knex builder;
    the rows it lets through are unchanged.
  - The demo reset's "no second connection" guard now holds the `pg` pool
    (`getConnection().getNativeClient()`), and refuses to start a reset when the connection offers no
    pool, rather than running unguarded.
  - The schema-extension accessor queries the projection's entity rather than its name, which
    MikroORM 7 refuses on the entity manager.

- 8c4cf3b: MikroORM 7 (issue #1866). The platform declares `reflect-metadata` (`^0.2.2`) as a peer, and
  `endora new instance` writes it beside `@mikro-orm/decorators`. `@mikro-orm/decorators/legacy`
  imports it at load time while its own manifest calls that peer optional, so an instance that
  installed the platform's other peers and not this one could not import the platform's kernel.
- d47ec87: Declared command middleware on the Command Bus (`specs/189-command-middleware/`, issue #1840). A module declares `commandMiddleware` in its manifest and registers the code with the new `ctx.commandMiddleware([{ id, phase: 'admit', admit }, { id, phase: 'observe', observe }])`. The bus runs every present, matching `admit` before a Command does anything — the root before its transaction opens, and every child Command, hook-started ones included, at entry — with metadata only (`CommandAdmissionMeta`: action, object, actor, organisation, request metadata, lineage). An `admit` refuses by throwing `CommandRefusedError` with a code its module declares; a timeout or any other throw refuses with `503 COMMAND_ADMISSION_TIMEOUT` / `COMMAND_ADMISSION_FAILED`. `module.activation.set` is never admitted. After the run commits, rolls back or is refused, each present, matching `observe` receives a names-only `CommandRunOutcome`, detached from the caller, time-limited and capped in flight; an installed package's observer gets the request id and no IP address or user agent. A middleware calling `CommandBus.run` is refused with `500 COMMAND_MIDDLEWARE_REENTRY`. Switching a module off skips its middleware on the next Command. An installed package may contribute `observe` only (`CommandMiddlewareOriginError`). Two overlapping `admit` middlewares from modules no dependency orders refuse composition unless the deployment's `divergence.ts` declares `commandMiddlewareOrder`. With no middleware composed the bus behaves exactly as before.

  New on `./commands`: `CommandRefusedError`, the handler and outcome types, the composition refusals and `currentCommandMiddlewareOrigin`. New on `./composition`: `CommandMiddlewareRegistry` and `commandMiddlewareFrom`; `ComposeAppOptions` gains `commandMiddlewareOrder`, and `composeApp` builds the registry and passes it to the bus and to `composeModules`. `ModuleEntry` gains `origin` and `installedPackageName`, stamped by the overlay and package loaders: an installed package is `core` only when its own package name and module id are one of this release's first-party module packages (the new generated `FIRST_PARTY_MODULE_PACKAGES`), and `package` otherwise. The boot log gains one `kernel.command-middleware` line when any middleware is composed.

- 130825d: Deprecates an overlay module's decoration of the four guard seams (`specs/189-command-middleware/`, issue #1841; D-296, narrowing D-156.4). `ctx.di.decorate('commandBus' | 'auditLogService' | 'eventBus' | 'emFactory', …)` from a deployment's overlay module still composes and keeps its wrap in this release, and now logs `kernel.decoration.deprecated` at `warn` once per (module, name), with `{ overlay, registration, replacement, refusedFrom: '0.114.0', ruling: 'D-296' }`. The decoration's `DecorationRecord` and its `kernel.decorations` line carry `deprecated: true`. **From 0.114.0 composition refuses it with `GuardSeamDecorationError`.** Replace the wrap before then:

  | Wrapped name      | Replacement                                                                                                                            |
  | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
  | `commandBus`      | command middleware: `admit` to refuse, `observe` to measure; a command hook for one declared action                                    |
  | `auditLogService` | `observe` middleware for an extra sink, or a read of `audit_log_entries` for a durable one; the audit writer itself is not replaceable |
  | `eventBus`        | `ctx.subscribe` for a reaction; an `afterCommit` hook for durable delivery                                                             |
  | `emFactory`       | none. Tenant scoping is not overridable (Principle XI). Ask the owning module for a port                                               |

  Nothing else changes: an overlay may still decorate another overlay module's registration, a workspace module's, and any other root-supplied registration (`redis`, `orm`, `requireAdmin`, …) with no warning. Core modules and installed packages are refused exactly as before.

- 3086641: The record merge runner tells the host when a merge stops in `needs_attention` or completes, by
  calling the host's optional `MergeHostImplementation.onStateChanged` after the state is committed
  and announced (issue #1907). A host that throws is logged and changes nothing.
- 9c4ffea: The record merge mechanism (issue #1907, `specs/192-organization-merge/`).

  - `ModuleContext.merge` — `ctx.merge.host(type, impl)` for the module that declares
    `merge.hosts`, and `ctx.merge.participate(host, key, participant)` for every module whose
    `merge.participates` entry moves records. Composition seals the registry and refuses a
    registration without a declaration, a declaration without a registration, and a host declared
    by two modules. In a context built by hand for one module both calls are no-ops.
  - `./kernel` publishes the `RecordMergeService` and `RecordMergeBeginInput` types: what a host's
    Commands call through the root-registered `recordMergeService`.
  - `./tenancy` publishes `mergeWriteRefusal(hostType, id)`. The org write guard and the request
    scope now refuse a write naming the loser of a running merge (`409 RECORD_MERGE_IN_PROGRESS`,
    except inside that merge's own `record-merge:<id>` system scope) and a write naming a merged
    Organization (`409 ORGANIZATION_MERGED` with `details.survivorId`).
  - A cross-cutting migration adds `record_merges`, `record_merge_steps`, `record_merge_locks` and a
    partial index on `audit_log_entries ((state_after ->> 'mergeId'))`.
  - The runner consumes the BullMQ queue `platform.record-merge`, started by `_lifecycle` where the
    process runs workers, with a repeatable catch-up every fifteen minutes and on every module
    presence change, so a participant that was off runs its deferred step when it is back.
  - `./composition` (host-internal) gains `RecordMergeRegistry`, `mergeDeclarationsFrom`,
    `createRecordMergeRuntime`, `KERNEL_MERGE_PARTICIPATIONS` and the three entity classes; a root
    that composes by hand passes `mergeRegistry` and `mergeDeclarations` to `composeModules` and
    registers `recordMergeService` and `recordMergeRuntime`.
  - The freeze holds every declared reference, not only an `@OrgScoped` row's `organizationId`: a new
    ORM subscriber refuses a create, upsert or update that sets any declared, not `kept`, reference —
    a `@GlobalEntity` row, an id array, a text key, a polymorphic id — to a frozen or archived record.
    `./tenancy` publishes `assertMergeWritable(hostType, ids)`, which a module calls before setting
    one in SQL or a native ORM call.
  - A merge is refused `409 RECORD_MERGE_ALREADY_RUNNING` while its loser is the survivor of a
    completed merge with a step left to catch up, and a write naming a record merged twice over
    carries its last survivor.
  - The runtime coverage twin reads the ORM's metadata `Map` (MikroORM 7); it read nothing before, so
    a start was never refused for an uncovered module.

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

- 7150080: **Side-table loaders on the admin `?extensions=` read** (`specs/193-admin-form-extensions/` WP-B2, FR-015, ruling D-300.1; 187 R-17).

  - `EntityExtensionLoaderEntry` gains an optional `adminReads?: boolean`. A loader registered with `ctx.entityExtensionLoaders([{ host, schema, load, adminReads: true }])` is also served by `schemaExtensionReads` on its host's admin detail and list reads under `extensions.<moduleId>`: called once per response with the records' ids on the route's entity manager, every value parsed with its schema (`EntityExtensionLoaderOutputError` on a refusal), `null` on a record without a value. Each value must be an object keyed by field, or `null` (ruling D-300.24); anything else — an array, a string, a number, a boolean — fails the read with `EntityExtensionLoaderOutputError`. A loader without `adminReads` keeps any value type on the read ports. Without `adminReads`, or while the module is switched off, the key is omitted and the loader is not called; a key no module serves is omitted, never `422`. A loader without `adminReads` behaves exactly as before.
  - New loader-registration refusal `loader-and-columns-on-one-host` (`EntityExtensionInvalidError`): a loader with `adminReads: true` from a module that also declares `adminReads` D2 columns on the same host table. `EntityExtensionLoaderRegistryOptions` gains `columnExtensions`, the column declarations it is judged against; `RegisteredEntityExtensionLoader` gains `adminReads`.
  - `createSchemaExtensionReads` takes an optional `loaders` (the loader registry); `composeApp` passes it, and the column declarations to the loader registry.
  - New on `./db`: `recordedSchemaExtensions()`, the column declarations the ORM configuration recorded, throwing when none has recorded them yet (D-300.23). It is the reader `composeApp` hands the loader registry, so a composition that registers modules before configuring its ORM fails loudly on its first `adminReads` loader instead of skipping `loader-and-columns-on-one-host`.
  - **Type widening**: `ExtensionAttributeMap`'s per-module value is now `Record<string, ExtensionJsonValue> | null` — `null` for a served module with no value for the record (D-300.25). Code that indexes into a module's attributes checks for `null` first.

- 8c2920c: `FormRegistry.seal` refuses a deployment tightening that rejects one of a field's declared `systemValues` with the composition code `rule-excludes-system-value` (`specs/193-admin-form-extensions/` D-300.31). The refusal names the declaring module, the field and the value. A value is checked against the merged rule as the field-rule check would check it, and an empty value against a tightened `required`. A configuration that would make an owner's own system write fail at run time is therefore refused at boot. It is additive: a field without `systemValues` is sealed as before.
- 24ed8a1: **`fieldSlotInputInvalid(moduleId, [{ key, message }])`** on `@endora-commerce/platform/kernel` (`specs/193-admin-form-extensions/` `contracts/field-slots.md` §4, D-300.59). A slot module's cross-key invariant lives in its hook's `write`, checked against the stored row merged with the incoming keys; the builder refuses it with the platform's `422 FIELD_SLOT_INPUT_INVALID`, one `details[]` entry per key at `extensions.<moduleId>.<key>`, so an inline-edit host says it at the field that was saved. Additive.
- c947da0: **The operator form layout, the platform half** (`specs/193-admin-form-extensions/` WP-L1, rulings D-300.6, D-300.12, D-300.17, D-300.45, D-300.51 and D-300.52).

  - **Slot rows on the effective forms.** `GET /api/v1/admin/effective-forms` now serves, per form, `slots`: each operator row on a slot key (`<moduleId>.<localKey>`, neither a core key nor a declared family member) whose module is effectively present, on a form whose field set's owner and declaring module are present. A row holding a kind outside `SLOT_OPERATOR_KINDS` is not served (`no-longer-accepted`); a `before` or `after` wins over `section`, and an anchor the form does not show or an undeclared section is dropped (`position-fallback`). The key is absent when a form has no such row, so the body and its `ETag` are unchanged for every deployment without one.
  - **`FormLayoutRegistry`** (type, on `./kernel`; implemented by `FormRegistry` and resolved as `formRegistry`) is what the owner of the operator layer asks of the sealed form model: `validateLayout(formId, fields)` (the `FORM_LAYOUT_OVERRIDE_INVALID` details of one batch — `override-not-accepted`, `hidden-required-field`, `required-not-fillable` with no exemption, `unknown-field`, `unknown-section`, `unknown-form`, `language-missing`, `too-long`), `layoutForms(rows)` and `layoutForm(formId, rows)` (the screen's list and detail, with `code-hidden`, `code-read-only`, `not-fillable`, `required` and `not-accepted` locks, the `active` / `owner-absent` / `orphaned` / `no-longer-accepted` statuses and the `position-fallback` notice), `layoutRekeys(rows)` (rows on a live deprecated alias) and `bumpLayoutGeneration()`. Before the seal every form is unknown.
  - **Required after the fact** (D-300.51). An operator `hidden` or `readOnly` on a create-form field that a present module makes required is no longer served: the effective forms ignore that row while the module is present (and the detail lists it `no-longer-accepted`), and apply it again when the module is off. A batch's refusals carry one code per path: `hidden-required-field` first, then `override-not-accepted`, then `required-not-fillable` (D-300.45).
  - **Freshness** (SC-008). `FormRegistry.effectiveForms()` asks the operator layer on every read and memoises over the array it answers, so a change reaches every process within the provider's own TTL, once. `FormRegistryOptions` loses `ttlMs` and `now`, which only bounded the memo's own TTL.
  - **`fieldSlotHook` refuses a schema that does not accept `{}`** (D-300.17): a slot value is never required, because an operator may hide the slot and a hidden slot is never submitted. The call throws while the module registers, naming the hook and the remedy (make every key optional); composition names the module. Every slot schema whose keys are all optional is unaffected.

- a7ef81c: **Admin form extensions, the platform half** (`specs/193-admin-form-extensions/` WP-B, ruling D-300).

  **Breaking change** (`specs/193-admin-form-extensions/` ruling D-300.13, as for #1835): `ModuleContext` gains two new **required** members, `fieldSets(entries)` and `fieldFormats(entries)`. Code that only calls a context the platform builds needs no change; code that constructs a `ModuleContext` object of its own (a hand-written test double) fails to type-check until it adds both methods.

  - **Field sets' writers** — `ctx.fieldSets([{ set, writers: [{ on, mode, writes, project, ruleCheckOnly?, scoped? }] }])` lists the actions that write an owner's own field set, each with a pure projection from its hook data to the field values (`FieldSetRegistration`, `FieldSetWriter`, `FieldProjection`, `FieldScopedProjection` on `./kernel`). `ctx.fieldFormats([{ id: '<moduleId>.<name>', validate }])` registers a module format's server validator (`FieldFormatRegistration`).
  - **Composition** — `ComposeModulesOptions` gains `formRegistry` and `forms`; the registry is sealed after the side-table loader registry and before the boot phase, and refuses, naming the module, field set, field and remedy: duplicate field sets and forms, unknown field sets, fields, forms, sections and controls, a form declared by a module that does not depend on the set's owner, writers registered by another module or on an action that is not hookable with `beforeCommit` (or a rule-check-only writer on a hookable one), `accepts-unenforceable`, unknown permissions, and every override refusal of `contracts/field-overrides.md` §3 — `override-not-accepted`, `hidden-required-field`, `default-on-hidden`, `default-type-mismatch`, `required-not-fillable` (a hidden field effectively required on a create form, D-300.12), `override-loosens-rule`, `override-contradiction`, `override-conflict`, `control-type-mismatch`, `control-format-conflict` (a `validation.format` other than the control's own, so the API and the form hold one format), `format-without-validator`, `condition-foreign-field`, `foreign-override`, `override-owner-not-a-dependency`, `PackageFormOverrideNotGrantedError` and `InvalidFormOverrideGrantError`. An override naming a deprecated alias is warned (`deprecated-target`).
  - **The field-rule check** — the Command Bus runs it first in a writer's `beforeCommit` phase, before every module hook and outside hook ordering, also on a rule-check-only writer no module may hook. It holds the present modules' tightened `validation`, `requiredWhen`, control formats and `writePermission` over the projection, skips buyer self-service writes — a customer acting for itself, or a Command that declares the new `buyerSelfService: true` (inherited by its children) run by a `system` or `customer` actor with no acting admin (D-300.3, D-300.10) — and is not retroactive: on an update only the fields the write set or cleared are held, and `requiredWhen` also when the write changed a field its condition reads (D-300.4, D-300.11). A violation is `422 FIELD_RULE_VIOLATION`, a forbidden change `403 FIELD_WRITE_FORBIDDEN`; the Command rolls back with no audit entry and no outbox row. A control's or module format lapses while the module that validates it is off; the override's other rules keep binding. `platform.integer` on a decimal field holds the value to a whole number on the server too. An action no rule applies to is unchanged — its hook data is not even computed. `CommandHookRegistry` gains `useFieldRuleCheck` and `fieldRuleCheck`.
  - **Buyer self-service is declared (issue #2027).** `Command` gains `buyerSelfService?: true`. Only an action a composed manifest lists in the new `buyerSelfServiceActions` may carry it: `CommandHookCompositionInput` gains `buyerSelfServiceActions` (derived by `buyerSelfServiceActionsFrom(manifests)` on `./composition`), two modules listing one action refuse the composition (`DuplicateBuyerSelfServiceActionError`), and the bus throws `UndeclaredBuyerSelfServiceActionError` before `run` for a flagged Command of any other action, so nothing is written. A worker, an import or a callback cannot opt out of field rules by setting the flag.
  - **`fieldSlotHook(spec)`** on `./kernel` builds a slot module's `beforeCommit` hooks: no-op without a slice, `422 FIELD_SLOT_INPUT_INVALID` with paths under `extensions.<moduleId>`, `403 FIELD_WRITE_FORBIDDEN` for a changed key the actor may not write, and the changed names noted on the owner's audit entry.
  - **`GET /api/v1/admin/effective-forms`** (`_lifecycle`, `requireAdmin()` with no code) serves every present form's effective fields, layered core → deployment code → operator (`formLayoutOverrideSource`, when registered), with an `ETag` and `304` on a matching `If-None-Match`, memoised per presence snapshot and operator-layout generation; `b2b:form-layout:changed` drops the memo, and a 60-second TTL bounds a lost subscription.
  - `_lifecycle` declares `FIELD_RULE_VIOLATION`, `FIELD_WRITE_FORBIDDEN` and `FIELD_SLOT_INPUT_INVALID`, with `fieldRules.*` sentences in `en` and `pl`. The error envelope translates a `details[]` entry marked with the sentence it carries into the response language; unmarked entries are unchanged.
  - New on `./composition`: `FormRegistry` and `formDeclarationsFrom(manifests, grants)`; `composeApp` gains `formOverrideGrants`, builds the registry and registers it as `formRegistry`.

### Patch Changes

- 9f8567e: Raw SQL no longer goes through `getKnex()` (issue #1864, preparing MikroORM 7). The modules'
  knex query builders and `getKnex().raw(…)` calls are now `em.execute(sql, params)` statements
  with `?` / `??` placeholders, which MikroORM 6 fills in client-side with escaping
  (`Platform.formatQuery`); a JavaScript array given to one `?` expands to a comma-separated list,
  so id sets use one placeholder per id or a PostgreSQL array literal. The two order-lock
  transactions (`invoices`' issuing lock and `returns`' settlement lock) use the connection API
  (`getConnection().transactional` with `execute(…, trx)`). Results are unchanged; reads that used
  to take a pooled connection of their own now run on the EntityManager's transaction context when
  one is open.

  `@endora-commerce/platform`: the foreign-schema guard now judges a package migration's
  `execute(sql, params)` as the ORM renders it (`Platform.formatQuery`), so a table named through
  a parameter is refused like a literal one.

- abf09ea: The foreign-schema guard now covers the raw database handles a package migration can reach
  (issue #1889). These are the migration's own `this.driver`, `this.ctx` and `this.getKnex()`,
  the entity manager's `getDriver()` and `getConnection()`, the connection's client, `begin()`,
  and the transaction a `getConnection().transactional(cb)` callback receives. Each of these
  handles answers only the members it lists. Any other member is refused with
  `ForeignSchemaWriteError`.

  - The members that run SQL (`execute`) judge the statement first.
  - A transaction is handed out sealed. It works only as the transaction context passed back to
    `execute(…, trx)`, `commit`, `rollback`, `begin({ ctx })` or the entity manager.
  - `this.getKnex()` is a connectionless builder. It can still build SQL for `addSql`, but running
    a statement on it is refused.

  What a migration may no longer do:

  - run SQL directly through `getKnex().raw(…)`, a transaction object, the connection's `client`
    or `loadFile()`;
  - call a driver's `native*`, `find*` or `createQueryBuilder` members (use the entity manager,
    which is guarded).

  A migration that ran its own statements this way must move them to `this.execute(sql, params)`
  or `addSql`. `dryRunStatements` seals the driver it offers in the same way.

- b6bb058: The merge freeze answers a write naming an archived Project with the Project host's own
  `409 PROJECT_MERGED` (with `survivorId`), instead of `RECORD_MERGE_RECORD_UNAVAILABLE` (issue #1907,
  `specs/192-organization-merge/` US6).
- a610930: `GET /api/v1/admin/effective-forms` now answers `Cache-Control: private, no-cache` beside its `ETag` (`specs/193-admin-form-extensions/` D-300.21). A browser may keep the body but must revalidate it on every fetch, and no shared cache may hold it. The admin kit's plain GET relies on that revalidation and sets no `If-None-Match` itself.
- 17a4fe7: **The side-table verifier no longer refuses to boot after `module:uninstall --hard` of a package that declares `extends`** (issue #1982). A hard uninstall runs the package's `down()`, which drops its side tables, and deletes its `module_registrations` row. The package was still discovered, so its declaration still resolved, and the next boot stopped with `table-missing`.

  `table-missing` is now exempt for a package whose schema is absent by design. The package must have no registration row, and none of its own migrations may be recorded in `mikro_orm_migrations`. The verifier reads the migration ownership from the ORM configuration. Every other rule still applies to every package: a broken foreign key, a missing cascade and an undeclared side table are refused as before. A package that is migrated but not yet installed is fully checked, and so is a module whose registration row is in any state. A core or overlay module is never exempt. The `module:schema-extensions list` row keeps its status. The exemption is looked up only when a package's table is missing, so the success path is still one catalog query.

- c197958: A record-merge step now runs once even when BullMQ redelivers a stalled merge job (issue #2012).
  The merge runner claims a step only from `pending`, `failed` or `deferred`. It refuses a step that
  another runner holds (`running`) and a step that is already `done`. The one exception is the
  finalize residue sweep, which re-opens a `done` step explicitly. Before this fix, a redelivered job
  could claim the same step again after the first runner committed, so the step's batches ran twice.

  A step left `running` by a runner that died is recovered when its claim stalls. The claim's
  `started_at` is renewed by every committed batch and every failed attempt. Once it is older than
  10 minutes, which is twice the worker's lock duration, the next run claims the step again. The
  15-minute catch-up sweep is what re-enqueues that run. A step that its runner stops because the merge left its state is released back to
  `pending`. That happens when a sibling sent the merge to `needs_attention`, or when the merge was
  cancelled. A resume therefore claims the step at once and completes the merge. A run whose claim
  finds the step already `done` treats it as done and carries on to finalize. Nothing changes in the schema, and nothing
  changes for merge hosts or participants.

- a99e377: Every `em.persistAndFlush(x)` and `em.removeAndFlush(x)` in the platform and the modules is now
  written `em.persist(x).flush()` and `em.remove(x).flush()`. MikroORM 6 implements the two methods as
  exactly that chain, so nothing behaves differently; MikroORM 7, which a coming release moves to
  (issue #1073), removes them.

  Your own overlay modules can be rewritten the same way now, while the instance is still on
  MikroORM 6, with the codemod this repository uses for its own tree. It is one file that needs
  nothing but the instance's own `typescript` and Node 22.18 or later. From the instance root, with
  `<version>` the release this changeset ships in:

  ```bash
  curl -fsSL -o backend/persist-and-flush.ts \
    https://raw.githubusercontent.com/endora-commerce/endora-commerce/v<version>/backend/scripts/codemods/persist-and-flush.ts
  cd backend && node persist-and-flush.ts ../apps && rm persist-and-flush.ts
  ```

  It rewrites every call site, on any receiver, keeping `await` and the arguments, and turns a test
  double that stood in for `persistAndFlush` (`persistAndFlush: vi.fn()`, `async persistAndFlush(x)
{ … }`) into a `persist(x)` returning an object whose `flush()` does what the double did. A double
  it cannot rewrite without guessing — one whose object already has a `persist` that does something,
  one assigned onto an object, a spy — is listed as `path:line:column` with a reason, and the run
  exits 1; fix those by hand and run it again. `--dry-run` reports without writing.

- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [9ba6c77]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [dca8dc0]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [3b6b9cc]
  - @endora-commerce/contracts@0.113.0

## 0.112.0

### Minor Changes

- f6dda10: `AuditPort` (`@endora-commerce/platform/kernel`) gains `queryFacets()`, which answers the actions the audit log holds and the object types they were recorded for (`AuditLogFacets`), at a cost bounded by the number of distinct actions rather than by the number of rows. `AuditLogFilter` gains `after?: AuditLogPosition` (`{ actedAt, id }`) for keyset pages, and `query()` now orders by `actedAt desc, id desc`, so a page boundary neither skips nor repeats an entry (issue #1555). A hand-written `AuditPort` test double must add `queryFacets`.
- 8b29aae: Pricing can name an Organization other than the viewer's. `@endora-commerce/platform/http` exports `pricedAudienceOf(request)` and `providePricingSubjectResolver(resolver)` (type `PricingSubjectResolver`): without a contributed resolver `pricedAudienceOf` equals `productAudienceOf`; with one it adds `ProductAudience.pricingOrganizationId`, which visibility never reads. `ListingPriceViewerContext` gains an optional `displayModeOrganization`, so the price display mode can be resolved for the viewer while the price is resolved for another Organization. The catalogue listing and product page, cross-sell tiles, search hits and type-ahead, comparisons and the storefront resolved-price and display-mode endpoints now price for `pricingOrganizationId ?? organizationId` and resolve the display mode for the viewer. Nothing changes for a request no resolver names a pricing subject for; no new cache key is introduced.

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- 1042e2a: `GET /api/v1/_health` now bounds every probe at 200 ms, as the health endpoint documentation already asked (issue #1337). Before, the database ping had no timeout and the Meilisearch ping waited 2000 ms, so a hung database held the request open. A probe that has not answered in time now counts as an unreachable dependency, and the endpoint answers `503` with that check `false`.
- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- f74fe34: `carts`' `Migration20260611T140352CartsConsolidation` no longer adds or drops
  `organizations.requires_cart_approval` (issue #611). The column belongs to `organizations`, which
  already drops it in `Migration20261104T094535OrganizationsDropLegacyRoleColumns` and re-creates it
  in that migration's `down()`. The old migration keeps its class name, so a database that has
  already applied it does not change. A database migrated from empty now never has the column; its
  final schema is the same as before. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `carts`
  writing `organizations`.
- 19eb7c0: `currencies` now creates its own `currencies` table in the new
  `Migration20261117T065542CurrenciesTable` (issue #611), and the package publishes a
  `./migrations` subpath. The migration creates the table, its two indexes, the `symbol_position`
  and `decimal_places` columns and their two checks. It inserts the `PLN` (default) and `EUR` rows
  only when it created the table itself. Until now `languages`'
  `Migration20260425T161557LanguagesCurrenciesInit` created the table and its rows, and
  `dictionaries`' `Migration20260506T112634DictionariesDictionaryInit` added the columns and checks.
  Both keep their class names and no longer name `currencies` in `up()` or `down()`. Every statement
  in the new migration is guarded, so a database that has already applied the old migrations does
  not change, and a currency an operator edited or deleted stays as it is.
  `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `languages` or `dictionaries` writing
  `currencies`.
- 0fbf186: `organizations` now creates `organizations.customer_group_id` and
  `organizations_customer_group_id_index` itself, in the new
  `Migration20261117T033143OrganizationsCustomerGroupColumn` (issue #611). Until now only
  `price_lists`' `Migration20260426T075235PriceListsPricingInit` created them, although the column
  belongs to `organizations`' `Organization` entity. That migration keeps its class name and no
  longer names `organizations` in `up()` or `down()`. The new migration uses `if not exists` with the
  same type and index name, so a database that has already applied the old migration does not change.
  `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `price_lists` writing `organizations`.
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [074f500]
- Updated dependencies [cec9beb]
- Updated dependencies [90320fd]
- Updated dependencies [42febee]
- Updated dependencies [98c0411]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [f6dda10]
- Updated dependencies [ee6062c]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [6155f4b]
- Updated dependencies [5850aac]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [8a06dc5]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [2e287a5]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
  - @endora-commerce/contracts@0.112.0

## 0.111.0

### Minor Changes

- 1937bed: `./lifecycle` exports `runInstanceSchemaExtensionsCommand({ ormConfig })` (issue #1036): `module:schema-extensions list | drop | audit-packages` for a tree that ships no generated index — an instance. It builds the same runtime as this repository's entry point from the instance's own `mikro-orm.config.js` alone: the ORM opened on first use, the "still declared" set `drop` refuses to touch read from what that configuration recorded (and refused, not read as empty, when it recorded nothing), the installed packages for `audit-packages` discovered as the instance's `migrate` discovers them, `schema_extension.drop` through a Command Bus, the system scope, the escape-hatch audit writer and diagnostics on stderr. It opens no Redis connection and resolves no manifest set.
- 3f95d1c: **`beforeCommit` command hooks** (`specs/176-command-hooks-outbox/` P2, `contracts/command-hooks-api.md`).

  - **`ModuleContext.commandHooks(entries)`** registers hooks on actions another module declared hookable; each entry's `data` is typed by the ref it names. The module id is stamped by the context; registration resolves nothing and refuses once composition is sealed.
  - **`CommandBus`** runs the present hooks of a declared action after the owner's `run` and before its audit entry, on the same transaction, actor and `em`. A hook may run children through `ctx.run`, veto by throwing an `HttpError` (the whole Command rolls back), and name what it wrote with `ctx.noteAuditChanges(fields)` — merged as names into the owner's one entry under `stateAfter.extensions.<moduleId>.changedFields`. Notes force the entry: an owner answering `skipAudit` while a hook noted a write still records one, with `stateBefore: null` and `stateAfter: { extensions }`. A hook whose module is switched off is skipped per call. New refusals: `422 COMMAND_EXTENSION_UNCLAIMED` for an `extensions` key no present hook module claims (before any write), `500 COMMAND_HOOK_CYCLE` for an action reappearing in its own hook chain or a ninth level, `500 COMMAND_HOOK_DATA_MISSING` for a hooked Command without `hookData`.
  - **`Command`** gains optional `hookData(result)`, `outboxData(result)` and `extensions`. A Command whose action nobody hooks behaves exactly as before.
  - **`./commands`** publishes `CommandHookContext`, `BeforeCommitHook`, `CommandHookEntry`, `AfterCommitContext`, `AfterCommitHandler`, `CommandHookRefusal`, `currentCommandHookOrigin` / `CommandHookOrigin`, and the seven composition refusals (`UndeclaredHookableActionError`, `HookPhaseNotOfferedError`, `DuplicateHookableActionError`, `DuplicateCommandHookError`, `HookOwnerNotDependedOnError`, `UnorderedCommandHooksError`, `CommandHookOrderContradictionError`).
  - **Composition** (`./composition`): `CommandHookRegistry`, `hookableActionsFrom(manifests)` and `moduleDependencyClosureFrom(manifests)`. `composeModules` takes `commandHookRegistry` and `commandHooks` and seals the registry after the decoration drain, before boot hooks; `composeApp` wires both and takes `commandHookOrder` from the deployment's declaration. A root that passes no registry runs no hooks, and `ctx.commandHooks` refuses there.
  - **`GET /api/v1/admin/command-hooks`** (`_lifecycle`, behind `platform.modules.read`): every declared action and every hook at its position, with live module presence.
  - **`afterCommit` is not delivered yet.** The types ship so a ref names both phases, but registering an `afterCommit` handler is refused until the transactional outbox lands, rather than accepting a handler nothing would call.

- 27834f3: **`afterCommit` handlers, delivered through a transactional outbox** (`specs/176-command-hooks-outbox/` P3, `contracts/outbox-and-admin-api.md`).

  - **`ctx.commandHooks` now accepts `phase: 'afterCommit'`.** Registering one used to throw. A handler receives `AfterCommitContext` — `messageId` (its idempotency key), `attempt`, the action and object, `organizationId`, the owner's `data`, and `causation` (the actor and request id recorded at commit). It runs after the owner's commit, at least once, in a scope pinned to the row's Organization (`single-org`, the system as actor), with the recorded request id as the scope's, so a Command it runs records the request that caused it. Handlers on one action are not ordered against each other and need no `commandHookOrder` entry.
  - **`CommandBus`** writes one `command_outbox` row per present `afterCommit` handler on the Command's own transaction, after the audit entry and the buffered event; a rolled-back Command writes none, and a handler whose module is off gets none. The row's data is the owner's `outboxData`, refused with a 500 that names the offending keys (never the values) unless every value is a scalar or an array of scalars, with strings at most 128 characters and no whitespace or `@`. A hooked Command without `outboxData` is refused `500 COMMAND_HOOK_DATA_MISSING`, as one without `hookData` already was. After a commit that wrote rows, the bus enqueues a deduplicated wake-up and does not wait for it; a Redis failure there is swallowed.
  - **New core migration** `Migration20261112T124348CoreCommandOutbox` creates the kernel-owned, platform-global `command_outbox` table. Run `migrate` on upgrade.
  - **The drain** is a BullMQ job scheduler (`command_outbox.drain`, every 10 s) plus the wake-up, attached by `_lifecycle` through `ctx.worker` wherever the process runs workers. It claims with `for update skip locked` under a five-minute lease and skips, for the next reclaim, any claimed row whose turn comes after that lease ran out, retries with backoff `min(30 s · 2^(n-1), 1 h)`, and dead-letters after 10 attempts. A row whose handler module is off waits without spending an attempt; one whose module no longer registers the handler is dead-lettered `hook-unregistered`. A failure is stored as a code and a class, never its message. Delivered rows are purged after 7 days and dead rows after 90.
  - **`PermanentOutboxFailure`** (`./commands`): throw it from a handler to dead-letter the row at once with its code.
  - **`module:uninstall --hard <module>`** deletes that module's `command_outbox` rows. A soft uninstall keeps them.
  - **`./composition`** gains `createCommandOutboxWake`, `CommandOutboxEntry`, `PostgresOutboxStore`, `drainCommandOutbox` and `runCommandOutboxDrainTick` for composition roots and their tests. `CommandBusOptions` gains `outboxWake`.
  - The in-process `EventBus` and its subscribers are unchanged.

- 190986e: **Operator routes over the command outbox** (`specs/176-command-hooks-outbox/` P4, FR-040, FR-041).

  - **`GET /api/v1/admin/command-outbox?status=dead|pending|in_flight&limit=&cursor=`**, behind the new permission `platform.command_outbox.read`: one page of rows in a status (dead by default), keyset-paginated by the row's `sequence`, newest first. A row is served as its action, object, Organization id, handler (`hookModule`, `hookId`), status, attempts, last failure code and class, and dates. Its `data` is never served.
  - **`POST /api/v1/admin/command-outbox/:id/retry`**, behind the new permission `platform.command_outbox.manage` (which `requires` `.read`): runs the audited Command `command_outbox.retry`, which puts a dead row back to `pending`, due now, with its attempts reset, and records `{ status: 'dead' } → { status: 'pending' }`. It answers `404 NOT_FOUND` for an unknown id and `409 COMMAND_OUTBOX_NOT_DEAD` for a row that is not dead.
  - Both mount beside `GET /api/v1/admin/command-hooks`, so a composition with no command-hook registry serves neither. Grant the two codes to the admin roles that should see and retry dead deliveries; until then only the platform administrator does.
  - **`GET /api/v1/admin/command-hooks`** now answers `position: null` for an `afterCommit` handler (see `@endora-commerce/contracts`).
  - `_lifecycle` declares the two permissions and two ⌘K actions, labelled in English and Polish: `open-command-hooks` (`/platform/command-hooks`, behind `platform.modules.read`) and `open-command-outbox` (`/platform/command-hooks/outbox`, behind `platform.command_outbox.read`).

- 8a4ca9c: **A package migration that writes another module's table now fails `migrate`** (`specs/178-extensible-columns/` FR-070, OD-17). Every migration of an installed package (origin `external`) runs inside a foreign-schema guard: each statement it hands to `addSql` or `execute` — knex builders by their rendered SQL, `do $$ … $$` blocks, function bodies and PL/pgSQL `execute` strings by their text — and every write through `getEntityManager()` (flush change sets, `insert*`, `upsert*`, `native*`, `execute`) is classified, and DDL or DML on a table the package's module does not own is refused with `ForeignSchemaWriteError` (`foreign-schema-write`, naming package, migration, table and statement); the whole run rolls back. Allowed: the module's own tables (mapped by its entities, or created by its migrations and mapped by no other module's entity), the platform's tables, DDL on a table the same migration creates, `update <host> set <own x_<module>_ columns>` on a host the module declares extension columns on, and the first-party R2 writes in `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` (new on `./migrations`, generated from `check:module-boundary`'s ledger) — so an instance installing this platform's own modules migrates as before.

  **Before upgrading**, run `module:schema-extensions audit-packages` (new verb, `runSchemaExtensionsCommand`) — in an instance root `pnpm run module:schema-extensions audit-packages` (issue #1036; an instance created before this release adds the command as described in _Upgrading an instance_): it applies the same classification to every installed package's migrations without executing them, lists each statement that would be refused and exits 65 when there is one. `./db` publishes `sqlWriteTargets`, `guardExternalMigration`, `dryRunStatements`, `auditForeignSchemaWrites` and `ForeignSchemaWriteError`; `configuredMigrationsFrom` accepts `foreignWriteExemptions`.

  Hardened after review: the guard also refuses `create|alter|drop policy … on` a foreign table, a PL/pgSQL `execute` of a computed string (`format(…)`, a variable — unattributable, so refused), entity-manager query builders, `getConnection().execute`, forks and `transactional` callbacks writing a foreign table, and the entity manager's raw `getKnex()`; a `create table if not exists` on a table another module's entity maps licenses no DDL on it; a back-fill may set only the exact columns its module declares. Discovery refuses two modules' declarations resolving to one physical column or index name (`physical-name-collision`) and the keys `id` / `organizationId`. Dry runs (the guard's own-table discovery, `audit-packages`) cannot reach the database through `this.getKnex()` or `this.driver`. `module:schema-extensions drop --confirm` re-reads the planned rows under a lock inside the Command and aborts when one stopped being orphaned. Orphan marking at migrate runs only when the declaration context describes the ORM being migrated. The boot verifier names an unmigrated database and gives the restoring statement for an applied element dropped by hand.

  D-291 R-A6: a package migration may not drop, truncate or `alter … drop` a table another module's entity maps — in `up()` or `down()`, whatever the same migration created — so a hard uninstall cannot take another module's table with it (`ForeignSchemaWriteError` carries `direction`). The only exemption is a first-party D-226 bridge, derived by `composer:generate` into `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` as a `bridge` entry (`kind`, `direction`); today that is `inventory`'s `organization_warehouses`. In an instance, hard-uninstalling a module whose own historical `down()` would destroy another module's schema is now refused.

  D-291 R-A7: a `down()` destruction of a table another module owns is allowed when that owner cannot be present as the revert runs — it depends on the reverting module, the reverting module is core, or both are non-deactivatable — for every author, through one predicate published on `./db` as `reverseEdgeClause` / `requiredModulesOf` (also `dependencyClosureOf`). `PackageSchemaContribution` gains `nonDeactivatable`; `configuredMigrationsFrom` accepts `requiredModules`. First-party sites are also rendered as `derived-down` exemption entries with their `clause`, so no first-party module's hard uninstall is refused.

- c7ec2fa: Declared extension columns on core tables — the platform mechanism (`specs/178-extensible-columns/`). An installed module package may now declare additive `x_<moduleId>_*` columns on `organizations`, the one extensible host rolled out in this release (`SCHEMA_EXTENSION_ROLLOUT = ['organizations']`); a declaration on any other host is refused at discovery as `schema_extension_invalid (host-not-extensible)`, naming the extensible hosts. A deployment that declares no extension migrates, boots and behaves exactly as before.

  - `./kernel`: `defineColumnExtension(decl)` (typed, frozen, validated at import), `columnExtensionSchema` / `columnExtensionPatchSchema` (Zod), `extensionColumns(decl, em)` — `get`, `load`, `set`, UPDATE-only, gated on the declaring module's presence (`ModuleDisabledError` when off), writes only inside a transaction, `set` returns `{ changedFields }` (names, never values) — and the errors `SchemaExtensionInvalidError`, `ExtensionHostRowNotFoundError`, `ExtensionWriteOutsideCommandError`, `ExtensionProjectionWriteError`, `ExtensionValueCorruptError`.
  - An installed package declares extensions as a `schemaExtensions` array exported from its `./backend` subpath; `packageSchemaContributionsUnder` reads it and applies the package rules (module id, host dependency, one declaration per host). `PackageSchemaContribution` gains `schemaExtensions`.
  - New platform table `schema_extensions` (core migration `Migration20261110T140633CoreSchemaExtensionsLedger`, entity `SchemaExtensionElement` on `./composition`).
  - `MigrationOrigin` gains `'generated'`; the stamp `10000101T000000` is reserved for the platform's generated schema-extension step and refused on anything else (`MigrationOrderError` code `reserved-stamp`). `configuredMigrationsFrom` merges one generated step per declaring module, at the head of its block.
  - `mikroOrmConfigFrom` always sets `discovery.checkDuplicateTableNames: false` together with a duplicate-table rule of its own that admits only the platform's projections of validated declarations, and refuses every other second mapping of a table by name (`DuplicateTableMappingError`).
  - `./db`: `migrateUpVerified(orm)` — used by `migrate up` / `fresh` and lifecycle `install` — runs the migrations and the verifier in one transaction when anything is declared (a bare `migrator.up()` otherwise); `composeApp` verifies at boot (`SchemaExtensionDriftError`). Host seams for tests and composition roots: `createColumnExtension`, `extensionColumnsWithPresence`, `createSchemaExtensionReads`, `verifySchemaExtensions`, `inspectSchemaExtensions`, `EXTENSIBLE_HOSTS`, `SCHEMA_EXTENSION_ROLLOUT`.
  - The kernel container gains `schemaExtensionReads` (extension attributes on admin reads; `organizations` attaches them on `?extensions=`).
  - `./lifecycle`: `runSchemaExtensionsCommand` — `module:schema-extensions list` and the audited `drop <moduleId> [--key] [--confirm]` (`schema_extension.drop`). Hard-uninstalling a declaring module keeps its columns (ledger rows `orphaned`); hard-uninstalling a host marks its rows `dropped`.
  - `migrateUpVerified` also, inside the same transaction: prunes migration-history rows that carry the reserved generated stamp and are not in the current list (each logged at `info`; no other row is touched), and marks `orphaned` the `applied` ledger rows of a module with no discovered declaration at all — a package removed without `uninstall --hard` — so `module:schema-extensions drop` can clean up after it. Boot stays read-only. A deployment with nothing of the kind to clean up still runs a bare `migrator.up()`.

- a2d306f: `ADMIN_BASE_URL`, the admin panel's address, is now a platform input (issue #185). It is declared
  in `PLATFORM_ENVIRONMENT_INPUTS` (`@endora-commerce/platform/env`) as an optional, platform-owned
  address of the admin read by the backend, so an instance's `.env.example` lists it whether or not
  `mfa` is installed.

  `@endora-commerce/platform/kernel` exports `configuredAdminBaseUrl()`, the one reader any module
  links into the admin panel through. It returns the configured address without trailing slashes
  (`https://shop.example.com/admin`), or `null` when the variable is unset or blank; a caller omits
  the link on `null`:

  ```ts
  import { configuredAdminBaseUrl } from '@endora-commerce/platform/kernel';

  const base = configuredAdminBaseUrl();
  const link = base === null ? null : `${base}/tasks/mine`;
  ```

  `composeApp()` refuses to boot, in every environment, when the variable is set but is not an
  absolute `http`/`https` URL with a host and without a query or fragment. It throws
  `AdminBaseUrlMalformedError`, whose message names the variable, its value and the rule.
  A module that declared `ADMIN_BASE_URL` in its manifest's `env` removes the declaration;
  `check:env-inputs` reports it as a module declaring a platform input.

- 49b43de: **Breaking (0.x, so `minor`):** a sales representative's reach is no longer computed on every admin request (issue #955, owner ruling of 2026-11-10). `@endora-commerce/platform/tenancy` removes `isOrgInScope(id, ctx?)` and `ruleVisibleForScope(ids, ctx?)` — use `await orgInScope(id, ctx?)` and `await ruleInScope(ids, ctx?)`, or `const inScope = await orgScopeTest(ctx?)` for a synchronous predicate over rows you already hold — and `assignedOrganizationIdsForRanking(ctx?)` now returns a promise. They were removed rather than retyped because `if (!isOrgInScope(x))` over a promise is always false.

  `AdminTenantScope`'s `excluding` member (`@endora-commerce/contracts`) replaces `excludedOrganizationIds` / `assignedOrganizationIds` with `loadReach(): Promise<{ excludedOrganizationIds, assignedOrganizationIds }>`, beside `excludedOrganizationsQuery`; the platform memoises it once per tenant context, and a failure rejects every helper that awaits it. `OrgConstraint`'s `excluded` arm and `AdminScopeInput` follow. `PreferenceActor`'s `salesperson.reaches(id)` returns `Promise<boolean>`, and `canManagePreference` (`quick_order`) is async. `adminTenantScopePort` (`organizations`) answers without calling `reachOf`. The listed modules move their call sites to the async helpers.

- 5f8eede: The `excluded-set` tenant filter no longer ships the excluded organizations into each statement (issue #955, architect ruling of 2026-11-09). `AdminTenantScope`'s `excluding` member (`@endora-commerce/contracts`) gains a required `excludedOrganizationsQuery: { sql, params }` — the owner's uncorrelated `SELECT` of one uuid column — and `AdminScopeInput`, `TenantContext` and `OrgConstraint`'s `excluded` arm (`@endora-commerce/platform/tenancy`) carry it. An `excluding` scope or an `excluded` constraint without it is refused (`resolveTenantContext`, `orgConstraintFor`, `orgConstraintForAdminScope` throw), never read as "nothing excluded".

  Both global filters and `orgScopeWhere(field)` render it as `{ [field]: { $ne: null, $nin: <query builder> } }` — `field is not null and field not in (<S>)` (was `{ [field]: { $ne: null, $nin: [...ids] } }`); `orgScopeSql(column)` renders `(column is not null and column not in (<S>))` with S's parameters (was `column <> all(?::uuid[])` with one array literal). Code that passes these fragments to the entity manager or into SQL needs no change; a test that builds an `excluded` constraint by hand must add the query.

- 42a9a4b: A new tenant mode, `excluded-set`: every organization **except** a named set, for a sales representative's reach (issue #305). `AdminTenantScope` (`@endora-commerce/contracts`) gains the member `{ allowAll: false, reach: 'excluding', excludedOrganizationIds, assignedOrganizationIds }`; `resolveTenantContext` maps it to the new mode, whose filter is `organizationId IS NOT NULL AND organizationId NOT IN (excluded)` on the row's own column, for `@OrgScoped` and for `@CustomerScoped` entities that carry the column (those that do not are refused, as under `allowed-set`). A customer or a bound API key is refused an `excluded-set` context.

  **Breaking: `OrgConstraint`'s `'set'` arm is removed.** It is `{ kind: 'allowed', organizationIds }` now (was `{ kind: 'set', organizationIds }`), beside the new `{ kind: 'excluded', excludedOrganizationIds, assignedOrganizationIds }`. A `constraint.kind === 'set'` comparison no longer compiles, deliberately: read the constraint through the helpers instead of its ids. `orgScopeWhere`, `isOrgInScope` and `ruleVisibleForScope` handle every arm and now also accept an `OrgConstraint` in place of a context; new on `@endora-commerce/platform/tenancy` are `orgScopeWhere` (now exported), `orgScopeSql(columnSql)` (one array parameter, for raw SQL), `reachesNoOrganization`, `assignedOrganizationIdsForRanking` and `orgConstraintForAdminScope(scope)`.

  `PreferenceActor` (`@endora-commerce/contracts`): the `salesperson` member is `{ kind: 'salesperson', reaches(organizationId) }` (was `{ kind: 'salesperson', assignedOrganizationIds }`).

- 8ae3f58: **Behaviour change: a line quantity has an upper bound, refused with a new error code, `LINE_QUANTITY_EXCEEDED`; and the quote request and return line arrays have a line-count bound** (issue #351). A quantity past the integer column it is stored in used to pass validation and answer `500`; it is now refused, in the reader's language.

  New in `@endora-commerce/contracts`: `LINE_QUANTITY_MAX` (`1 000 000`, the same value as `ORDER_MINIMUM_MAX`, so the largest minimum stays orderable), `lineQuantitySchema` (a whole number in 1…`LINE_QUANTITY_MAX`), `boundedLineQuantity(schema)`, `isLineQuantityExceededIssue(issue)`, `LINE_QUANTITY_EXCEEDED` (also in `ERROR_CODES`) and `REQUEST_LINE_ITEMS_MAX` (`200`). `ADMIN_ORDER_MAX_ITEMS` and `QUICK_ORDER_BUILD_MAX_ITEMS` are now that constant under their own names; their value does not change.

  **The new code.** Every request schema carrying a line quantity uses `lineQuantitySchema`: `addCartItemRequestSchema`, `updateCartItemRequestStrictSchema`, `createQuoteRequestSchema` / `patchQuoteRequestSchema` lines, `adminCreateQuoteRequestSchema` / `adminPatchQuoteRequestSchema` lines, `adminCreateOrderRequestSchema` / `adminOrderPreviewRequestSchema` items, `apiPlaceOrderRequestSchema` lines, `quickOrderBuildRequestSchema` items, `quickOrderOneClickRequestSchema`, `addShoppingListItemRequestSchema`, `updateShoppingListItemRequestSchema`, `createReturnCaseRequestSchema` lines, `catalogBulkPriceRequestSchema` lines, `cartSnapshotSchema` lines, and the packaging unit's `baseQuantity` in `createPackagingUnitRequestSchema` / `updatePackagingUnitRequestSchema`. A quantity past the bound is a Zod issue tagged `LINE_QUANTITY_EXCEEDED`. The error envelope in `@endora-commerce/platform` answers a request whose only failures are that issue with `400 LINE_QUANTITY_EXCEEDED` and a translated sentence (`@endora-commerce/mod-i18n` ships it in English and Polish), with `details` naming the field. A request that fails anything else as well stays `400 VALIDATION_FAILED`, with the issue among its details. `POST /api/v1/external/orders` and `POST /api/v1/external/catalog/prices` parse their bodies themselves and keep answering `422 VALIDATION_FAILED`; the detail's `issue` there is `LINE_QUANTITY_EXCEEDED`.

  `@endora-commerce/mod-carts`: two cases are refused with `422 LINE_QUANTITY_EXCEEDED`, `details: { quantity, maximum }`, and write nothing: an add onto an existing basket line whose sum would pass the bound, and a packaging-unit add whose pieces (`baseQuantity × units`) would pass it. This covers the single and batch add, reorder and shopping list to cart. Signing in sums the anonymous basket into the customer's and keeps a summed line at the bound instead of failing the sign-in. `updateCartItemRequestSchema` (the line edit) now accepts any quantity from `0` (remove) to the bound; it stopped at `999`.

  **Line counts.** The line arrays of `adminCreateQuoteRequestSchema`, `adminPatchQuoteRequestSchema` and `createReturnCaseRequestSchema` are bounded at `REQUEST_LINE_ITEMS_MAX`, as the customer's quote request create and edit already were: one line more is `400 VALIDATION_FAILED`. The value is shared but the refusal is not. The order intakes (admin create and preview, `POST /api/v1/external/orders`) and the quick-order build keep refusing more than 200 items with `422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum: 200 }`, and the basket's own cap stays `422 CART_LINE_CAP_EXCEEDED`.

  `@endora-commerce/admin-kit`: `parsePositiveInt` returns `null` past `LINE_QUANTITY_MAX`, so the admin order and quote request create screens mark such a line invalid before sending it. `@endora-commerce/mod-quick-order`: an imported row past the bound, and every row of a duplicate whose sum passes it, is rejected as `quantity_invalid` instead of being recognised into a build that would be refused. `@endora-commerce/mod-quote-requests`: the Modify tab's quantity input carries the bound as its `max`.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- cffa0bf: A manifest action can declare the admin API route its screen opens on (issue #1088). `ModuleActionSchema` (`@endora-commerce/contracts`) gains an optional `entryApiRoute`, a path under `/api/v1/admin/` written as the route registers it; nothing reads it at runtime and existing manifests are unchanged. `check:action-route-permissions` (`@endora-commerce/cli/rules/action-route-permissions.js`) compares `requiredPermission` against that route alone, at a new `declared` resolution level, instead of reconstructing an entry route from `targetRoute`; a declared route that no registration answers is reported `unresolvable` rather than replaced by the reconstruction. Declare it only where the reconstruction picks the wrong route: a screen served by an API its admin path does not name. `_lifecycle`'s `open-command-outbox` declares `GET /api/v1/admin/command-outbox`, and `import_export`'s two actions declare `GET /api/v1/admin/import-export/entities`, so their three ledger entries in the repository host are gone. The admin-actions module documentation (English and Polish) describes the field.
- 644739b: Cross-process cache subscribers no longer send `SUBSCRIBE` while their ioredis client is still in its handshake (issue #1096). In the `connect` state ioredis wrote the command straight to the socket; when its reply arrived before the ready check's `INFO`, ioredis refused that `INFO`, re-opened the connection, and a message published during the reconnect was lost. The new `subscribeWhenReady(client, ...channels)` in `@endora-commerce/platform/kernel` (with its structural type `HandshakeAwareSubscriber`) waits out the handshake and then subscribes. It rejects as `subscribe` does, including when the connection ends mid-handshake. The module-registry cache, the sales-channel access cache, the `custom_fields` definition cache and the `price_lists` pricing generation now subscribe through it. The cradle type `PricingGenerationSubscriber` in `price_lists` now extends `HandshakeAwareSubscriber`, so it also requires `status`, `once` and `removeListener`. The composition's ioredis subscriber already has them. Nothing else changes for a caller.
- 4ecb155: Issue #1269 — `POST /api/v1/admin/command-outbox/:id/retry` answers an id that is not a uuid with `404 NOT_FOUND`, the same answer as for an unknown id, as every other id route does (issue #781's malformed-id contract). It answered `400 VALIDATION_FAILED`.

  - **`@endora-commerce/contracts`**: `CommandOutboxRetryParamsSchema` accepts any string as `id`; it used to refuse a value that is not a uuid.
  - **`@endora-commerce/platform`**: the retry route checks the id's shape itself and answers `404` before the database is read.

  **On upgrade.** Nothing to migrate. A caller that relied on the `400` for a malformed id gets `404`.

- 1acf873: `admin_users` now creates `admin_users.preferred_language` itself, in the new
  `Migration20261114T002913AdminUsersPreferredLanguage` (issue #611). Until now only `_i18n`'s
  `Migration20260507T091405I18nAdminI18nInit` created it, although the column belongs to
  `admin_users`' `AdminUser` entity. That migration keeps its class name and no longer names
  `admin_users` in `up()` or `down()`. The new migration uses `add column if not exists` with the
  same type, so a database that has already applied the old migration does not change.
  `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `_i18n` writing `admin_users`.
- edf46c9: `catalog` now creates `categories.main_image_asset_id`, its `categories_main_image_fk` foreign
  key to `assets` and `categories_main_image_asset_id_index` itself, in the new
  `Migration20261114T000706CatalogCategoryMainImage` (issue #611). Until now only
  `assets_library`'s `Migration20260505T102206AssetsLibraryInit` created them, although the column
  belongs to `catalog`'s `Category` entity. That migration keeps its class name and no longer
  names `categories` in `up()` or `down()`. The new migration uses `if not exists` and a
  `pg_constraint` check, so a database that has already applied the old migration does not change.
  Its `down()` is empty: the `categories` rows outlive `catalog`, so a hard uninstall keeps their
  main images. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `assets_library` writing
  `categories`.
- ef656f9: `languages` now creates `languages.native_label`, `is_rtl`, `fallback_code` and the
  `languages_fallback_fk` self-reference itself, in the new
  `Migration20261114T003519LanguagesDictionaryColumns` (issue #611). Until now only
  `dictionaries`' `Migration20260506T112634DictionariesDictionaryInit` created them, although they
  belong to `languages`' `Language` entity. That migration keeps its class name and no longer alters
  `languages` in `up()` or `down()`. The new migration uses `if not exists` and a `pg_constraint`
  check with the same types, defaults and constraint name, so a database that has already applied
  the old migration does not change. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists
  `dictionaries` writing `languages`. The `currencies` columns the same `dictionaries` migration adds
  stay where they are: `currencies` does not create its own table yet.
- 71ec1f8: `payments` now creates `payments.provider_details`, `failure_reason` and `attempt_no` itself, in
  the new `Migration20261114T001851PaymentsProcessColumns` (issue #611). Until now only
  `payment_methods`' `Migration20260611T140353PaymentMethodsAdapter` created them, although they
  belong to `payments`' `Payment` entity. That migration keeps its class name and no longer names
  `payments` in `up()` or `down()`. The new migration uses `add column if not exists` with the same
  types and default, so a database that has already applied the old migration does not change. Its
  `down()` is empty: the `payments` table is created by the platform and its rows outlive the
  module. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `payment_methods` writing
  `payments`.
- de28088: `AuditRedactionPort.redact` now finishes a target with more than 1,000 ids in one call: it looks the target's rows up 1,000 object ids at a time and still writes exactly one `audit.redacted` row per call (issue #959). Before, a subject with more than 1,000 addresses, in its personal organisation or in the retired personal book, was refused on every retention-sweep tick and never anonymised. `AUDIT_REDACTION_MAX_IDS_PER_TARGET` (`@endora-commerce/platform/kernel`) is now 10,000, a sanity limit rather than a batch size; a target above it is still refused. No other signature changes.
- 9aff446: Issue #997 — an audit entry written through `CommandBus.run` now carries the remote IP address, user agent and request id of the request in flight, the same three fields a direct `auditLogService.record` call takes from the request (`request.ip`, the `user-agent` header, `request.id`). Before, the composed bus had no request-metadata resolver, so every bus-written entry had all three `null`, and a write moved onto the bus (Principle XIII) silently lost its IP.

  - `CommandBus` reads the metadata from the ambient platform scope by default; the request-scope hook fills it, and a worker, CLI, boot, interval or system scope leaves it empty. A scope opened inside a request answers for itself, so a worker scope never inherits a request's values, and concurrent requests never see each other's. `CommandBusOptions.getRequestMeta` still overrides the default.
  - The IP is `request.ip`, so it follows the server's `trustedProxy` setting exactly as the direct path does: the socket peer unless a deployment names the proxy hop it trusts.

  **Behaviour change on upgrade.** Audit rows written by Commands during an HTTP request gain `ip_address`, `user_agent` and `request_id`. Rows written before the upgrade stay as they are, and rows written outside a request still carry none. Nothing in the schema changes.

- 65cdd0e: **Behaviour change for API clients: the catalogue now reads `Accept-Language` as a q-weighted list matched against the sales channel's languages** (issue #397). The public catalogue (`/api/v1/catalog/*`) and the external catalogue (`/api/v1/external/catalog/*`) used to take the header's first entry verbatim, `;q=` parameter included. They now take the tags in descending `q`, match each against the channel's languages (exactly, then by base language, so `pl` reaches a `pl-PL` channel language), use the first tag the channel serves, and fall back to the channel's default language when it serves none. So `Accept-Language: en;q=0.1, pl-PL;q=0.9` is answered in Polish (it was English), `pl` on a `pl-PL` channel hits the `pl-PL` values and overrides directly, and a language the channel does not offer (one that is still stored on a category name, an attribute label or an asset alt text, for example) is no longer served: the response uses the channel default. A client that wants a language must ask for one the channel offers. A request with no `Accept-Language` header behaves as before.

  New in `@endora-commerce/contracts`: `parseAcceptLanguage(header)`, which returns the header's tags heaviest `q` first, bounded to 512 characters and 10 tags. It moved here from the platform's internal `kernel/i18n/request-language.ts`, which now imports it. Also new: `requestScopeLanguage(channel, header)`, the header form of `scopeLanguageOf`. Prefer it to `scopeLanguageOf(channel, firstLanguageTag(header))`.

- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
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
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/contracts@0.111.0

## 0.110.0

### Minor Changes

- 18cce2e: Two Command Bus extensions and an audit column (`specs/170-organization-roles/`).

  - `CommandContext.run(child)` runs a child Command inside the parent's transaction, on its `em` and actor: the child records its own single audit entry (none when it answers `skipAudit`), its event is dispatched once on the parent's commit, and a throwing child rolls back the parent and every sibling. The bus always supplies `run`; it is optional on the type so that a context built by hand without the bus still compiles — a Command that runs children must throw when it is absent, never skip them.
  - `CommandActor.actorCustomerAccountId` names a customer who acted for themselves; it stays `null` for an operator, a system or API-key actor and under impersonation, which keeps `actorAdminUserId` + `impersonatedCustomerAccountId`. `actorFromContext` fills it, `RecordAuditInput.actorCustomerAccountId` carries it through `AuditPort.recordWithin` and `recordAuditFromContext`, and `AuditLogEntry.actorCustomerAccountId` stores it. Optional on `CommandActor` for the same reason as `run`.
  - Core migration `Migration20261103T162518CoreAuditActorCustomerAccount` adds the nullable `audit_log_entries.actor_customer_account_id` column. No backfill.
  - The platform's `customerContextResolver`, `cartActorResolver` and `customerActorResolver` pass the actor's `organizationRoleId` through, and the error envelope answers the organization-permission guard's `CustomerSessionRequiredError` as `401 UNAUTHORIZED`.

- 34485ae: `OrganizationReadPort` (`@endora-commerce/platform/kernel`) loses `loadCartApprovalPolicy(organizationId)`, which nothing called; the per-organization cart-approval policy it read is replaced by the `carts.order_without_approval` organization permission (`specs/170-organization-roles/`, OR-3, WP-03). The port is `{ loadEffectiveOrganization, assertCanTransact }`.
- b59e5d5: Issue #349 — `POST /api/v1/admin/modules/mfa/activation` also refuses switching `mfa` off while any admin role requires two-step verification. `MFA_DEACTIVATION_BLOCKED` keeps its code and its sentence when only `mfa.admin.totp_enforced` requires it; `details` gains `roleCodes: string[]`, and when roles require it `details.roles` (the codes as text) and `details.code` (`role_requirement` or `setting_and_role_requirement`) pick and fill a sentence naming them.
- 8ad737c: `GET /api/v1/admin/modules/:id/deactivation-impact` answers `404 MODULE_NOT_FOUND` for a module id neither the registry nor a manifest knows, as the activation write does. It answered `500` before: the id reached the response schema, whose module-id pattern refused it (issue #793).
- e46d233: New kernel port `AuditRedactionPort` (exported from `@endora-commerce/platform/kernel` with `AuditRedactionInput`, `AuditRedactionTarget`, `AuditRedactionResult`, `AUDIT_REDACTED_ACTION` and `AUDIT_REDACTION_MAX_IDS_PER_TARGET`), whose platform-owned container name is `auditRedactionService`, beside `auditLogService` (`composeApp` registers it together with its first caller, the customers retention sweep). `redact({ reason: 'anonymization', subject, targets, subjectActorAccountId })` erases an anonymised subject's audit history in place: every key of `stateBefore` / `stateAfter` is kept, UUID ids, ISO timestamps, booleans, `null` and short codes under code keys (plus the caller's `keepKeys`) are kept, every custom-field value and every other value becomes `"[erased]"`, and the IP address and user agent are erased on the rows the subject wrote for itself. It works in chunks of 500 rows with one `UPDATE` each, skips rows already erased, catches rows written during the run, and records one `audit.redacted` row per subject. It refuses a call with no target, an empty target, a non-UUID id or more than 1,000 ids in one target. `AuditPort` is unchanged. The implementation, `AuditRedactionService(emFactory, auditLog)`, is on the host-internal `./composition` subpath beside `AuditLogService`.

### Patch Changes

- b2db8c3: English module names and admin sidebar labels are now sentence case, like the rest of the UI. The manifest `name` changes for 22 modules and for the platform's `_lifecycle` module ("Quote Requests" becomes "Quote requests", "API Keys" becomes "API keys", "Module Lifecycle" becomes "Module lifecycle"). The English `module.name` for Quick order, Quote requests and Shopping lists changes the same way. That string heads their permission groups on the organization role form and appears on the modules screen. The admin sidebar labels in blog ("Blog posts", "Blog categories", "Blog tags"), cms ("CMS pages", "CMS blocks", "CMS templates", "CMS hooks"), custom_fields ("Custom fields"), import_export ("Import / export"), newsletter ("Tags & fields") and transactional_emails ("Transactional emails", "Email blocks", "Email templates") change the same way. Product names (Google Analytics, Google Tag Manager, LinkedIn Ads, Meta Ads) keep their capitals. Polish strings do not change. If your code compares a manifest `name` against the old title-case string, update the comparison. Better, compare the module `id`.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d46d414: A `module:*` command's `--json` answer is the only thing on its stdout again (issue #819). The platform's own log lines — the ORM bootstrap's tenancy-chain notice among them, emitted once any installed module has a transitive chain ending at a customer-scoped entity — reached `platformLogger()`'s stdout fallback in a process that builds no server, and landed in front of the JSON document.

  `runInstanceOperatorCommand` now sends them to the command's `err` channel, one JSON line each (`{"level":…,"msg":…,…fields}`), for the run's duration. An application that builds its own `module:*` entry points calls the new `attachOperatorDiagnostics(err)` from `@endora-commerce/platform/lifecycle` before opening anything; it returns the detach.

- 73e2eec: A module's install or uninstall hook that logs no longer breaks `module:install --json` (issue #825). The orchestrator's default lifecycle logger — the one every hook is handed on the `module:*` path — wrote with `console.log`, so a hook's `log.info(...)` landed on stdout in front of the JSON document.

  That logger now writes through the platform's attached log destination when one is attached, and falls back to the console only when none is. Under a `module:*` command that destination is `attachOperatorDiagnostics(err)` (issue #819), so a hook's line arrives on the command's error channel as one JSON line, beside the platform's own; in a built server it is the server's logger.

- 58a1632: `composeApp` registers `auditRedactionService`, the platform-owned `AuditRedactionPort`, beside `auditLogService`, now that its first caller, the customers retention sweep, reads it (issue #844).
- 6d1d284: A process start now writes one `tenant.escape_hatch` audit row instead of one row per boot step (issue #120). Every server, worker and composing CLI command used to write about 25 rows before it did any work. Each boot step and module boot hook that entered a system scope (`boot: load module presence`, `boot: inventory`, …) had a row of its own. `composeApp` now brackets its boot through two new methods on the escape-hatch audit writer, `beginBoot()` and `endBoot()`. Every record inside the bracket whose reason starts with `boot: ` is folded into one row: scope `system`, entry point `boot`, reason `boot: process start`. The row's `state_after.breakdown` holds one `{ module, reason, occurrences }` entry per folded reason, and `state_after.occurrences` is their sum, so no entry goes uncounted. The following are recorded exactly as before: a CLI command's own `cli: …` entry, any record inside the bracket under another reason, and any `boot: …` record outside the bracket. The stderr line is still written for every entry. No migration is needed.

  Upgrade note: an audit query that looked for a single boot step by its reason, such as `state_after->>'reason' = 'boot: load module presence'`, now finds that step inside the `breakdown` of the `boot: process start` row.

- 99c075e: A setting that becomes `secret` no longer keeps its stored plaintext (issue #700). When `ManifestReconciler` applies the sanctioned `string` → `secret` upgrade, it now encrypts every non-empty value of that code, `settings.global_value` and each `setting_values` row, in the same flush as the type change, then drops the code's cache entries. `ManifestReconciler` takes an optional second argument, `{ secretEncryptionKey?, cache?, warn? }`; without a key the upgrade still applies, the values are left as they are, and a warning names the code. `composeApp` passes the key and the settings cache, and so does the module install path. `SettingsService.get` / `getMany` never cache a secret as plaintext: a legacy plain-string secret is cached as its envelope when a key is configured, and not cached at all otherwise. A new boot step, `backfillPlaintextSecrets` on `@endora-commerce/platform/composition`, runs after the settings reconcile and encrypts any non-envelope value of every `secret` setting. It is idempotent, so a value already in an envelope is never re-encrypted.

  Upgrade note: existing plaintext secrets, including the `assets.s3.secret_access_key` and `assets.gcs.service_account_json` values stored before #333 made them `secret`, are encrypted at the first boot once `SETTINGS_SECRET_ENCRYPTION_KEY` is set. That boot logs one info line, `[settings] encrypted the stored plaintext of N secret setting(s): <codes>`, which names every code it encrypted and none of the values. Until the key is set, or while it is malformed, every boot logs one warning per code still holding plaintext, says whether the key is absent or malformed, and leaves the values unchanged.

  Rotating credentials: database backups and Redis snapshots taken before that first boot with a key still hold those values in plaintext. If such backups or snapshots are kept under weaker access control than the credentials themselves, or cannot be purged, rotate every credential the info line names, not only the S3/GCS ones. Then save the new values again in the admin; they are written encrypted.

- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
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
- Updated dependencies [248bf1b]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [a6bc891]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [29d7e90]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0

## 0.109.0

### Minor Changes

- 3ccf23b: A CMS save or publish answers once the storefront has dropped its cached copy, so the next storefront request shows the new content.

  - `@endora-commerce/platform`: `StorefrontRevalidator` logs a call the storefront refuses (`{ status, tags }`; a 401 means `REVALIDATE_SECRET` differs between the backend and the storefront) and gives up after `timeoutMs` (new option, default 3000 ms). Both used to pass silently.
  - `@endora-commerce/mod-cms`: `CmsContentInvalidator` awaits its `publish` callback, which may now return a promise (`CmsModuleOptions.publishContentChange: (change) => void | Promise<void>`). The module dispatches `cms.content_changed.v1` in an EventBus scope and its storefront-revalidation subscriber returns the revalidation, so a page, block, template or hook write waits for it (bounded by the revalidator's timeout, never failing the write).

- 4cb0a7d: Product data scopes — checkpoint C/E/Q review fixes.

  - **Platform:** new `withSystemScopeActingFor(adminUserId, reason, fn)` in `@endora-commerce/platform/tenancy` — a worker's system scope acting for the admin who queued the work, so its Commands are audited with that admin.
  - **Catalog — audit:** a queued bulk Archive / Restore and a queued bulk scoped-status edit audit each product with the admin who requested the operation (it was a null actor). The API-key upsert `PUT /api/v1/catalog/products/by-sku/:sku` of an existing product is now the audited `product.update` Command, its entry naming the key (`apiKeyId` in the after-state); it is still never checked by the completeness gate.
  - **Catalog — Archive / Restore** lock the product row, so a concurrent single and bulk Archive transition the product once: one audit entry, one `product.archived.v1`.
  - **Catalog:** a composition that cannot build the completeness gate logs one warning instead of running unchecked silently.
  - **SEO:** the cached sitemaps are marked stale on a change of the global status, archive, visibility or organization list, and on `product.archived.v1`, as they already were on the scoped values and URL keys.
  - **Behaviour change for API clients (contracts, SEO):** an override's `ogImageUrl` must be an `http(s)` URL or a path starting with a single `/` (`ogImageUrlSchema`); `javascript:`, `data:` and other schemes are refused with `400 VALIDATION_FAILED`. The read shape accepts any stored string.
  - **Contracts:** `effectiveOrderRules` and `effectiveKeys` are documented as applying no availability — a buyer-facing caller filters with `filterAvailable` first.

- f148418: The storefront probes that take a bare product id follow product data scopes per sales channel and language.

  - **Behaviour change for API clients — price and stock probes:** `GET /api/v1/storefront/products/:id/resolved-price`, `GET /api/v1/storefront/pricing/display-mode/:productId`, `GET /api/v1/storefront/inventory/stock/:id` and both notify-when-available routes (`POST /api/v1/storefront/inventory/notify-when-available`, `POST /api/v1/catalog/products/:id/notify-when-available`) answer only about a product available at the request's channel and language to the caller now. A product that is switched off there, outside its publication window, sold on another channel or outside the channel's audience rule gets each route's existing `404`, the same body an id nobody sells gets; a notify-when-available request for such a product can no longer reach `409 PRODUCT_UNMANAGED_STOCK` or `422 PRODUCT_IN_STOCK`.
  - **Composition:** `price_lists`' plugin options and `inventory`'s plugin options take `catalogAvailability` (`catalogProductAvailabilityPort`), required; `AvailabilityNotificationService` takes it in place of the sales-channel membership port, and `SubscribeInput` gains `languageTag`.
  - **Caching:** `markPersonalisedPricing` now marks every response for an authenticated caller `private, no-store`, not only one naming an organisation; `GET /api/v1/catalog/filters` and `GET /api/v1/catalog/categories` call it, since their counts and tree follow the caller's audience. Anonymous responses stay unstamped.
  - **Product page:** an archived product answers `410` only where it would be available with the archive taken away; otherwise (switched off in that channel or language, outside its window) it answers the absent product's `404`.
  - **Buyer seams name their channel:** `CreateForCustomerOptions.salesChannelId` (and the draft-edit and resubmit options) carry the channel the buyer's route resolved; quick order's pasted-SKU lookup takes it too; the basket asks availability at its own channel. The audience-only answer remains only for callers outside a request.
  - **Helpers:** `@endora-commerce/contracts` exports `toScopeChannel`, `scopeLanguageOf` and `firstLanguageTag`. `BundleService.validateConfiguration` requires its availability filter.

- 3ea1249: `StorefrontRevalidator.revalidate` is bounded and no longer silent about a refusal. Each call carries `AbortSignal.timeout(5000)`, and a non-2xx answer from the storefront's `/api/revalidate` — a `401` from a `REVALIDATE_SECRET` the two sides disagree on, a `400`, a `5xx` — is logged at warn level with its status and the number of tags (never the secret), as a transport failure already was. It still resolves either way: a revalidation never fails the write that asked for it. Before, a wrong secret left every tagged storefront entry stale with nothing in the log.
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

- f261ed3: The sales channel's `isPublic` flag is retired in favour of the pricing display-mode chain
  (issue #492; closes #467). The flag was documented as anonymous-price visibility, but every read of
  it withheld prices from **everyone** on the channel, signed-in buyers included, beside a chain that
  already says "prices after sign-in" per channel: `pricing.unauthenticated_display_mode = none`.

  **Behaviour change.** Signed-in buyers on a channel that had `isPublic = false` now see prices
  according to the display-mode chain (their organization's override, else the channel's
  `pricing.default_display_mode`), where they used to see none — on the catalogue listing, the product
  page, product links, search, comparisons, and the price sort and range, which are no longer refused
  to them. Anonymous visitors on such a channel still see no prices: the migration below carries that
  half of the flag over. A channel that had `isPublic = false` **and** its own value for
  `pricing.unauthenticated_display_mode` keeps that value, so its anonymous visitors now see prices if
  that value is a priced mode. A new channel, the boot-time default channel included, no longer starts
  with prices hidden from everyone; it follows the chain like any other.

  The display-mode chain itself is unchanged (owner ruling of 2026-10-28): a product or category
  override takes precedence over the channel's `pricing.unauthenticated_display_mode`, also for
  anonymous visitors, so a product overridden to `gross_only` shows its price to guests on a channel
  whose guest mode is `none`. An organization override still applies to signed-in buyers only.

  - **`@endora-commerce/platform`.** New migration `Migration20261028T173317CoreSalesChannelsRetireIsPublic`
    (core): every channel with `is_public = false` and no value of its own for
    `pricing.unauthenticated_display_mode` gets `"none"` as its per-channel value, then
    `sales_channels.is_public` is dropped. It refuses — rather than migrating into showing prices — a
    database that has a non-public channel but no registered `pricing.unauthenticated_display_mode`
    setting; start the platform once on the previous release, so the settings reconciler registers
    it, and migrate again. Because the column is dropped, stop processes running the previous release
    before migrating. `SalesChannel.isPublic` and `CachedChannel.isPublic` are removed;
    `SALES_CHANNELS_CACHE_KEY_PREFIX` moves from `sales-channels:v3:` to `sales-channels:v4:`, so no
    process reads an entry cached in the other shape. The default-channel reconciler no longer sets
    the flag.
  - **`@endora-commerce/contracts`.** `ResolvedSearchChannel.isPublic` is removed — drop it from the
    context you hand `SearchQueryPort`. No public HTTP shape carried the flag, so no response changes
    shape. The `SALES_CHANNEL_AUDIT_ACTIONS` documentation now says who writes each row: the identity
    Commands (with `stateBefore` / `stateAfter` snapshots) since #484.
  - **`@endora-commerce/mod-catalog`.** `CatalogResolvedChannel.isPublic` and the `isPublic` field of
    `ProductLinkService`'s storefront context are removed. The catalogue no longer skips pricing on
    a channel: prices follow the viewer's display mode (a viewer whose mode is `none` gets the
    withheld answer, `resolvedPrice.displayMode: 'none'`, where the channel used to answer
    `resolvedPrice: null`). The price controls are refused only where the page's display mode is
    `none`; the reason "This sales channel does not publish prices…" is gone.
  - **`@endora-commerce/mod-search`.** The service's `ResolvedSearchChannel.isPublic` is removed, and
    hits are always resolved for the viewer.
  - **`@endora-commerce/mod-comparisons`.** A comparison is priced for the viewer on every channel.
  - **`@endora-commerce/mod-sales-channels`.** The channel form's _Open to anonymous visitors_ hint
    gains a second line pointing to the guest display mode, with a link to _Pricing settings_
    (`identity.anonymousAccess.pricesHint`, `identity.anonymousAccess.pricesLink`, English and
    Polish). New channels are no longer written with the flag.
  - **`@endora-commerce/mod-price-lists`, `@endora-commerce/mod-i18n`.** _Pricing settings_ states,
    under the two default modes, that a channel's own value wins over them and that a product or
    category override takes precedence over both, for anonymous visitors too
    (`priceLists.displayModes.settings.precedenceHint`).
  - **`@endora-commerce/demo-composition`.** The `pl_b2b_vip` channel is created without the flag and
    a new step, _the VIP channel hides prices until sign-in_, sets its
    `pricing.unauthenticated_display_mode` to `none`; its signed-in buyers see prices. `pl_retail`
    publishes prices to everyone, as before.
  - **`@endora-commerce/mod-settings`, `@endora-commerce/cli`.** Comments only: the cache-clear
    namespace names the new key prefix, and the channel-resolution rule no longer cites the flag.

- 302e5ce: A price-sorted or price-filtered catalogue cursor no longer reveals anything about a product the
  viewer may not see (issue #497). Such a cursor was base64 of JSON. A page cut by its scan budget
  continues from where its scan stopped, which can be a product hidden from the viewer, and under a
  price sort that position held the product's resolved price and id; a full page ended on its last
  card, whose price the viewer's display mode may withhold while the price order still ranks it.

  - **`@endora-commerce/mod-catalog`.** Every cursor the price walks issue —
    `GET /api/v1/catalog/products` and the external catalogue API with `sort=price`, `sort=-price`,
    or `minPrice` / `maxPrice` under another sort — is sealed: it decodes to nothing and cannot be
    altered or forged. Paging is unchanged: a budget-cut page is still short or empty with
    `hasMore: true`, the walk still moves forward, and it still meets every product it shows once.
    The module now resolves the container value `cursorSeal` (`CatalogCradle.cursorSeal`), and
    `CatalogQueryService` takes it as a new last constructor argument; a price walk without it
    throws. The default listing's cursor is unchanged.
  - **Cursors in flight.** A price-walk cursor of the old, readable format — a storefront link held
    across the upgrade — no longer continues the walk: it is discarded like any cursor that does not
    parse, and the listing answers its first page (`200`, not `400`). So does a cursor that was
    altered, and every price-walk cursor issued before the instance's `SESSION_COOKIE_SECRET` changes.
  - **`@endora-commerce/platform`.** New `createCursorSeal(secret)` on `./composition`: AES-256-GCM
    from `node:crypto`, its keys derived with HKDF from the secret, the purpose bound as additional
    data, the plaintext padded to 128-byte blocks so a token's length does not follow an amount's
    digits. Deterministic (a synthetic IV, an HMAC of purpose and payload): one position seals to
    one token, so a storefront's next-page link stays one URL a cache and a crawler can reuse.
    `composeApp` registers `cursorSeal: createCursorSeal(process.env.SESSION_COOKIE_SECRET)`; no new
    environment input. The key is derived on first use, so a composition without a session
    key is not refused, and a seal or an open without one throws.
  - **`@endora-commerce/test-kit`.** `composeTestServer` registers a `cursorSeal` with a pinned test
    key; a harness's own `values.cursorSeal` overrides it.

### Patch Changes

- 5d192d3: A storefront added after an `endora install --no-storefront` run is no longer a silent mismatch of `REVALIDATE_SECRET` (#112).

  - `endora install --no-storefront`: the closing text says whether `REVALIDATE_SECRET` in the instance's `.env` holds a value (a plain run generates none, so it is empty), what to set before a storefront is added, and prints the command that adds it — `pnpm exec endora install <dir>-storefront --only storefront --api-url … --storefront-url … --revalidate-secret <the same value>`. The refusal for a storefront that cannot be written from here, and the wizard's parts question, point at the same command instead of `endora new storefront <dir>`.
  - `StorefrontRevalidator`: a warning identical to one logged in the last minute — same storefront, same status, or a transport failure again — is held and counted, and the next one logged carries `suppressed`, the number held. A 2xx answer clears the record for that storefront. A revalidator constructed without `logger` now reports through the platform logger instead of discarding the warning, so a refusal during a module activation or from the settings cache screen is logged too. The secret is never logged.

- a166cfd: `orderMigrations` (`@endora-commerce/platform/db`) refuses a registry entry whose `cls` is `undefined` or `null` with a `MigrationOrderError` of the new code `'missing-class'`, naming the entry's position and owning module and pointing at `pnpm run build:packages`. It used to die on a `TypeError` reading `.name` of `undefined`, which is what a migration registry hands over when a module package's built `dist` no longer exports a class the registry imports. A consumer switching exhaustively over `MigrationOrderErrorCode` gains one case.

  Every package's `build` script now deletes its own `dist` before compiling (`scripts/clean-package-dist.mjs` in the repository), so the compiled output of a deleted source no longer survives a rebuild. Nothing a package publishes changes shape; only its contents stop carrying files whose sources are gone.

- b0a1e48: The command-palette actions of the administration modules (`admin_feedback`, `admin_roles`, `admin_search`, `admin_users`, `api_keys`, `audit_logs`, `mfa`, `settings`, `webhooks`, the kernel-served `module_lifecycle`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`użytkownicy`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- 9cb3c8d: `check:platform-surface` gains a signal for issue #84: a name the platform's published barrels export and a workspace package the platform depends on (`@endora-commerce/contracts`) also exports must resolve to that package's own declaration, or it is a finding. `@endora-commerce/cli/rules/platform-surface.js` exports `scanSharedNames`, `checkSharedNames`, `sharedNameRefusal`, `sharedNameRemedyOf` and `dependencyDeclarations`, with the `SharedNameInput`, `SharedNameFinding`, `SharedNameFindingKind`, `SharedNameScan`, `SharedNameResult` and `LedgeredSharedName` types.

  `@endora-commerce/platform`: the lifecycle orchestrator's optional `log` dependency is typed as the contracts' `ModuleLifecycleLogger` instead of an inline copy of the same shape. Structurally identical, so no caller changes.

- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [e64ed74]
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
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [c73366c]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
  - @endora-commerce/contracts@0.109.0

## 0.108.0

### Minor Changes

- 4da88fd: **New: `request.responseLanguage()`** on every request of a composition that installs the error envelope (`registerErrorEnvelope`). It answers the language the envelope translates an error sentence into — the admin's stored preference for an admin, otherwise the q-sorted `Accept-Language`, otherwise the channel's default language — so a handler can name things in a refusal in the same language as its sentence. Resolved lazily, once per request, and shared with the envelope; it never throws, answering `LANGUAGE_FALLBACK` when no language resolver was injected or the resolver failed. The declaration rides on `@endora-commerce/platform/http`; no new export. Registering the error envelope twice on one app with a different `resolvePreferredLanguage` now throws at registration; twice with the same resolver shares the first registration's resolution.
- 8f0fd0e: A typed money amount with more than two decimal places is refused with `400 AMOUNT_PRECISION_EXCEEDED`, never rounded (issue #417, owner ruling of 2026-10-24).

  - `@endora-commerce/contracts`: new `money-input` module — `twoDecimalAmount(schema)` for a number schema, `twoDecimalAmountString(schema)` for a decimal string, `addAmountPrecisionIssue(ctx, path)` for a `superRefine` that decides per field, `hasAtMostTwoDecimals(value)`, `isAmountPrecisionIssue(issue)` and the `AMOUNT_PRECISION_EXCEEDED` constant; new `ERROR_CODES.AMOUNT_PRECISION_EXCEEDED`.
  - `@endora-commerce/platform`: the error envelope answers `400 AMOUNT_PRECISION_EXCEEDED` when every failed issue of a request is the precision issue, whether the route validated through the type provider or parsed the body itself; a request failing anything else as well stays `VALIDATION_FAILED`, the precision issue listed among its details.
  - `@endora-commerce/mod-i18n`: declares the code in the platform block, with its sentence in English and Polish.

- a8919dc: A unit price keeps up to four decimal places, unrounded, from the price book to the invoice line; only the line value is rounded (owner ruling of 2026-10-25).

  - `@endora-commerce/contracts`: new `unitPriceHalfUp(value)` (a unit price at its four places, as `numeric(14,4)` stores it), `unitPriceFractionDigits(value)` and `unitPriceDisplayText(value)` (the one display rule: two places when places three and four are zero, otherwise the significant places, up to four), `grossUnitPriceHalfUp(net, rate, unit?)` (a displayed gross unit price: two places for a two-place net, four for a sub-cent one) and `UNIT_PRICE_PLACES`. In `money-input`: `fourDecimalUnitPrice(schema)`, `fourDecimalUnitPriceString(schema)`, `hasAtMostFourDecimals(value)`, `isUnitPricePrecisionIssue(issue)` and the `UNIT_PRICE_PRECISION_EXCEEDED` constant; new `ERROR_CODES.UNIT_PRICE_PRECISION_EXCEEDED`. A quote's `desiredUnitPrice` (`createQuoteRequestLineSchema`) and `agreedUnitPrice` (`adminCreateQuoteRequestLineSchema`, `adminPatchQuoteRequestLineSchema`) now accept four places; a fifth is refused with the new code. Typed money amounts keep `twoDecimalAmount`. A `money` document value (`documentValueSchema`, `DocumentValue`) takes an optional `unitPrice: true`, and `formatDocumentValue` shows such a value with its significant places, up to four, never fewer than the format's `decimals`.
  - `@endora-commerce/platform`: the error envelope answers `400 UNIT_PRICE_PRECISION_EXCEEDED` when every failed issue of a request is the unit-price precision issue; a request refused for an amount and a unit price at once stays `VALIDATION_FAILED`.
  - `@endora-commerce/mod-i18n`: declares `UNIT_PRICE_PRECISION_EXCEEDED` in the platform block, with its sentence in English and Polish.

### Patch Changes

- 5bddd11: `productAudienceOf(request)` now carries the signed-in customer's `customerAccountId` on the `ProductAudience` it answers for a customer actor (D-287 P0), so catalogue, search, comparison and product-link pricing can apply the customer's own customer group. Visibility is unchanged: `isProductVisibleTo` does not read it.
- Updated dependencies [0bd5a2b]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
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
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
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
- Updated dependencies [5bddd11]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0

## 0.107.0

### Minor Changes

- 248a9df: The sales-channel resolver now decides who may use the channel it resolved.

  After a request's channel is resolved — by API-key binding, `X-Sales-Channel`, `?salesChannel=`,
  the host map or the system-default fallback — an **anonymous** request is answered only on a
  channel open to anonymous visitors, and a **customer** request (impersonation included) only on a
  channel assigned to the customer's Organization in `sales_channel_organizations`. Refusals are 403
  `SALES_CHANNEL_SIGN_IN_REQUIRED` / `SALES_CHANNEL_NOT_PERMITTED` with `details.channelCode`.
  Administrator and API-key requests and every `/api/v1/admin/*` path are not decided.

  **Module authors: a route a visitor must reach before signing in, or that is called with no
  storefront channel at all, must declare `config: { salesChannelAccess: 'open' }`.** That covers
  sign-in, registration and account-recovery routes, e-mail links, feed downloads and — the case
  easy to miss — **payment-provider and carrier callbacks**: they arrive anonymously with no channel
  signal, resolve to the system-default channel, and are refused when an operator closes that
  channel. The option is typed on Fastify's `FastifyContextConfig` through the `./http` barrel; an
  open route is still resolved (an unknown channel still answers 400) and keeps its own guards.

  New on `./kernel`:

  - `SalesChannelAccessPort` — `decide(actor, channel)`, `permittedChannelIds(organizationId)` and
    `assertCustomerMayUse(organizationId, channelId)` (throws the 403 refusal), registered by both
    composition roots as `salesChannelAccessPort` for sign-in paths that must decide before a session
    exists.
  - `SalesChannelAccessCacheInvalidation` — the invalidating half of the per-Organization
    permitted-channel cache (`salesChannelAccessCache`): a per-process LRU (30 s) over Redis, dropped
    by the membership writer as part of every change of an Organization's channels and announced on
    `b2b:sales-channel-access:changed`, so every process follows within the LRU window.

  Also:

  - `SalesChannel` gains `anonymousAccess` (column `sales_channels.anonymous_access`, default `true`,
    core migration `Migration20261018T101912CoreSalesChannelsAnonymousAccess`); the cached channel
    carries it and the channel cache key moves to `sales-channels:v3:`. The default channel the
    reconciler creates is open.
  - `MembershipMutationOptions` gains `em`: the bridge statements run on that `EntityManager`, so a
    caller can bind channels inside the transaction that creates the entity.
  - The OpenAPI document carries the two refusals as shared response components
    (`SalesChannelSignInRequired`, `SalesChannelNotPermitted`); `GET /api/v1/storefront/module-presence`
    and the OpenAPI routes are open.

- 5865c59: The API description is available to administrators with the `platform.api_description.read` permission and to API keys with the `platform.api_description.read` scope.

  **`@endora-commerce/platform`.**

  - New permission `platform.api_description.read` (_Read the API description_), declared by `_lifecycle`'s manifest with English and Polish labels. The platform administrator grants it through an admin role.
  - `GET /api/v1/_openapi.json` and `GET /api/v1/_docs` now answer only an administrator holding the code or an API key whose scopes include it. Anybody else is answered `401 UNAUTHORIZED` (no administrator session or key, a customer session included) or `403 FORBIDDEN` (an administrator or a key without the code). Both stay outside the sales-channel access rule (`salesChannelAccess: 'open'`). Responses carry `Cache-Control: private, no-store`.
  - New admin route `GET /api/v1/admin/api-description`, gated on the same code, serving the same document to the Admin UI.
  - `buildServer` no longer mounts the two routes. It decorates the root instance with `apiDescription(): OpenAPIV3_1.Document` (built on first call, as before), and `_lifecycle` mounts the routes where `auth`'s `requireAdmin` port is available. A composition that mounts no `_lifecycle` serves no API description; one that called `buildServer` and read `/api/v1/_openapi.json` in-process reads `app.apiDescription()` instead, or sends credentials. `registerOpenApiRoutes` is removed; it was reachable only through the host-internal `./http/openapi` subpath.
  - The reference page loads `swagger-ui-dist@5.33.3` from jsDelivr with Subresource Integrity on both files (`swagger-ui.css` `sha384-Ov4/wv3j2bmct8cDc5X4ngJZohVPzEmc6uDPH8WeljUxO5vtoykvMEfbu9Vh6RaW`, `swagger-ui-bundle.js` `sha384-h00llMzD1afyNow1pDmnZKlHsUZgp9KE9HXLFXF2CvbwsBY0+WBO4f75SfGwvM4K`) and `crossorigin="anonymous"`; it used to load an unpinned version.
  - A command-palette action, _API description_, targets `/api-description` and requires the new code.

  **`@endora-commerce/contracts`.** `apiKeyScopeSchema` gains `'platform.api_description.read'`, so an administrator who holds the code can issue an API key that reads the API description.

  **`@endora-commerce/admin-shell`.** New kernel-served screen `/api-description` (_System → API description_, gated on `platform.api_description.read`): the document's title, version and endpoint count, a JSON download, and a link that opens the interactive reference on the API's own address in a new tab, carrying the administrator session.

  **`@endora-commerce/mod-i18n`.** The screen's strings and its navigation label in English and Polish (`platform.apiDescription.*`, `appShell.nav.platformApiDescription`).

  **`@endora-commerce/mod-api-keys`.** The module page lists the new scope.

### Patch Changes

- cd272e5: A request refused by the rate limiter is answered `429 RATE_LIMITED` in the standard error envelope instead of `500 INTERNAL`.

  `registerErrorEnvelope`'s error handler now recognises the error `@fastify/rate-limit` throws (`statusCode: 429`) — for the host's global per-client limit and for any route's own `config.rateLimit` alike — and keeps the limiter's `Retry-After` and `x-ratelimit-*` headers. The refusal is no longer logged as an unhandled error. Only the limiter's own refusal is mapped: a thrown `statusCode: 429` on a reply the limiter has not stamped with `Retry-After` — an upstream client's 429 escaping a handler, say — still answers `500 INTERNAL` and is logged. Other thrown errors carrying a `statusCode` are unchanged: they still answer `500 INTERNAL` and are logged.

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

- 4e82450: The error envelope (`registerErrorEnvelope`) now answers a request body Fastify refuses to parse as a 4xx refusal of the request, instead of `500 INTERNAL`. An empty body sent with `Content-Type: application/json` (for example a `DELETE` from a caller that sets the header on every request) and a malformed JSON body answer `400`, a body over `bodyLimit` answers `413`, and a media type with no parser answers `415` — each with Fastify's own status, the `VALIDATION_FAILED` code, Fastify's message and the `requestId`. These are no longer written to the error log as unhandled faults. Only Fastify's own `FST_*` errors are mapped this way; any other unrecognised throw is still a logged `500`.
- 0472475: Two changes that keep a stored protection from being dropped as a side effect of another change.

  - **`mfa` is not switched off while administrators are required to use a second factor.** `POST /api/v1/admin/modules/mfa/activation` with `{ active: false }` answers `409 MFA_DEACTIVATION_BLOCKED` (`details.setting: 'mfa.admin.totp_enforced'`) while that setting is on, and changes nothing. Turn the requirement off first; the switch-off then goes through as before, and switching `mfa` back on is never refused. `mfa` publishes the answer as `mfaDeactivationGuardPort` (`MfaDeactivationGuardPort` in `@endora-commerce/contracts`).
  - **A stored credential secret is not carried over to a changed endpoint.** `PUT /api/v1/admin/credentials/:code` that changes a field saying where the record's secrets are sent — an LLM `baseUrl`, an SMTP `host` — answers `422 CREDENTIAL_SECRET_REENTRY_REQUIRED` (`details.fields` lists the secret keys) unless every stored secret is re-entered in the same request. The admin form marks those secret fields as soon as the endpoint is edited. `FieldDefinition` gains an optional `endpoint` flag (defaulting to `true` for `format: 'url'` fields) and `@endora-commerce/contracts` exports `isCredentialEndpointField`; a module registering its own configuration type gets the rule for its URL fields without a change, and declares `endpoint: true` on a host field that is not a URL.

- Updated dependencies [fcf4d09]
- Updated dependencies [70bb5e5]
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
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [4f9daef]
- Updated dependencies [5865c59]
- Updated dependencies [7d2d00f]
- Updated dependencies [e9a92b9]
- Updated dependencies [d76291d]
- Updated dependencies [1525d86]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/contracts@0.107.0

## 0.106.0

### Minor Changes

- 9dd3b81: A `string` setting can be declared multi-line, and the Settings screen then edits it in a multi-line field that keeps line breaks exactly.

  **For a module author.** Add `multiline: true` to the setting's entry in the module's settings
  manifest:

  ```ts
  defineModuleSettingsManifest({
    moduleCode: 'your_module',
    settings: [
      {
        code: 'your_module.footer_note',
        name: 'Footer note',
        valueType: 'string',
        defaultValue: '',
        multiline: true,
      },
    ],
  });
  ```

  Nothing else changes: the value is still a `string`, is read through `SettingsService.get` as
  before, and resolves per sales channel like every other setting. What is typed is what is stored —
  line breaks, blank lines, indentation and a trailing line break included.

  `SettingManifestEntrySchema` accepts `multiline` only on `valueType: 'string'` and not together with
  `enumOptions`; any other combination fails when the manifest is parsed, with the issue on
  `multiline`. The flag is presentation, kept in step with the manifest by `ManifestReconciler` on
  every boot in both directions, so adding or removing it later is not a breaking change and never
  touches a stored value. `SettingDtoSchema` gains an optional `multiline: boolean`, which
  `GET /api/v1/admin/settings` and `GET /api/v1/admin/settings/:code` now always send — read it if
  your module renders its own editor for a setting.

  **For an operator upgrading.** This release carries one platform migration,
  `Migration20261011T135250CoreSettingsMultiline`, which adds `settings.multiline boolean not null
default false`. It rewrites no row and needs no backfill. It is one of the platform's own
  migrations, so an instance receives it with `@endora-commerce/platform` and `pnpm run upgrade
<version>` applies it with the release's other migrations. Every existing setting stays single-line,
  so the Settings screen looks and behaves exactly as it did until a module you install declares the
  flag.

  Take the migration back only together with the packages. `down` drops the column and loses nothing
  but the flag, which the next boot of a release that has it would restore — but this release's code
  expects the column: over a database without it, a new setting cannot be registered and a declared
  `multiline` cannot be stored, and the instance fails at boot. Reverting the migration is safe as
  part of downgrading `@endora-commerce/platform` and `@endora-commerce/mod-settings` to the previous
  version, and not on its own.

  The Settings screen also names the multi-line field after the setting for assistive technology, and
  the line under it that previews the default and current value shows one shortened line for such a
  setting rather than the whole text.

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0

## 0.105.0

### Minor Changes

- 1190180: The Admin UI says which Endora Commerce release it is talking to, and the health payload stops
  saying `0.0.0`.

  **A version badge in the admin header.** Under the wordmark in the sidebar, `AppShell` renders
  the release the API runs — `v0.104.0` — in the kit's `Badge`. It is read from a new endpoint,
  `GET /api/v1/admin/platform-info`, which any signed-in admin may call and which answers
  `{ "version": string | null }` (`PlatformInfoSchema` / `PlatformInfo`, new exports of
  `@endora-commerce/contracts`). With the sidebar collapsed the release moves into the logo's
  tooltip. While the number is loading, when the read fails — an API older than this release
  answers 404 — or when the platform cannot tell, the badge is not rendered at all; there is no
  placeholder. An instance needs no change: upgrade the packages and the badge appears.

  **`GET /api/v1/_health` reports the real release.** Its `version` was
  `process.env.npm_package_version ?? '0.0.0'`: the _host application's_ manifest version, which is
  `0.0.0` in every scaffolded instance, and a variable no package manager sets when a container
  starts the server with `node dist/index.js`. Every deployment therefore reported `0.0.0`. It is
  now the version of the `@endora-commerce/platform` package the process loaded, and `unknown` if
  that cannot be read. If you compared this field against `0.0.0`, or set `npm_package_version` to
  steer it, neither works any more.

  `npm_package_version` is no longer a declared platform environment input
  (`PLATFORM_ENVIRONMENT_INPUTS`), since nothing reads it.

  One key joins the `core` bundle in English and Polish — `appShell.brand.versionLabel`, the
  sentence a screen reader and the tooltip are given — and `@endora-commerce/admin-kit`'s
  `theme.css` gains `.b2b-sidebar__brand-row`, `.b2b-sidebar__brand-row--versioned` and
  `.b2b-sidebar__brand-version`; the sidebar header is 14px taller while a release is shown. A
  theme override that styles `.b2b-sidebar__brand`'s bottom border should move it to
  `.b2b-sidebar__brand-row`, which owns the divider now.

- 9260c36: An administrator's sessions are revoked when the credential behind them is withdrawn.

  Three writes used to leave every session of the account answering:

  - **Changing your own password** (`PATCH /api/v1/admin/me`) replaced the hash and nothing else, so
    a browser signed in elsewhere — the one the password was being changed because of — stayed
    signed in for up to thirty days. It now revokes **every other session of the account**: the
    sign-ins on other browsers and devices and the impersonation sessions the administrator started.
    The session the request was made from is kept, no new cookie is issued, and the profile screen
    stays open. A refused change (wrong or missing `currentPassword`) and a name-only edit revoke
    nothing.
  - **Deactivating an administrator** (`PATCH /api/v1/admin/admin-users/:id` with
    `status: 'inactive'`) and **deleting one** (`DELETE /api/v1/admin/admin-users/:id`) now revoke
    every session of the account. A permission check already refused an inactive account, but a
    route gated on the session alone — `GET` and `PATCH /api/v1/admin/me` among them — kept
    answering it, and reactivating the account brought the old sessions back.

  A peer reset (`POST /api/v1/admin/admin-users/:id/password`) already revoked every session and is
  unchanged. API keys are not sessions and are not touched; neither is the account's second factor.

  **A revoked session could come back.** `SessionService.destroyAllForAdmin` and
  `destroyAllForCustomer` cleared the Redis cache entries and then deleted the rows, so a request from
  a session being revoked could read the row in between and cache it again — after which it answered
  from the cache until its thirty-day expiry. Rows are deleted first now, and `loadSession` looks for
  the row again after filling the cache and takes the entry back out when it is gone.

  **Logins begun with the old password are withdrawn.** A pending second-factor challenge or setup
  ticket issued after the old password verified could still be completed after a password change, a
  peer reset, a deactivation or a delete. `MfaLoginPort` gains a required method,
  `invalidatePending(subject)` (**breaking for implementers**), which `mfa` implements with a
  per-subject generation counter in its challenge store, and `AdminUserService` calls it wherever it
  revokes sessions. `AdminUserService`'s constructor takes the lazily resolved MFA port as an optional
  fifth argument.

  **Write first, revoke second.** The self-service change, the peer reset, deactivation and deletion
  now persist the new state and then revoke, where the peer reset used to revoke first: a sign-in with
  the old password between the two steps kept a session nothing revoked. A refusal from the session
  port therefore surfaces as the request's error with the new password already in force.

  **Audit.** A self-service password change is now recorded as `admin_user.change_password` with
  `via: 'self_service'` — the action a peer reset already records with `via: 'peer_reset'` — where it
  used to be an `admin_user.update` indistinguishable from a rename. The entry carries neither the
  password nor its hash. A request that changes the name as well records an `admin_user.update`
  entry beside it; a password-only request no longer records one.

  **A session of an account that is not active is refused, revoked or not.** Revocation is a step
  each write has to remember, so the admin guard no longer relies on it: `requireAdmin` and
  `requireAdminAny` answer `401 UNAUTHORIZED` to a session whose administrator account is
  deactivated, deleted or gone. **This changes a status code:** a permission-gated route used to
  answer such a session `403 FORBIDDEN`, and a route with no permission code answered it in full. An
  active account that lacks the permission is still answered 403. The extra account read is made
  only on a route with no permission code and after a refused permission check, so a granted
  permission costs what it did. While `admin_roles` or `admin_users` is absent from the deployment the
  check is not made — it has nobody to ask — so `GET /api/v1/admin/module-presence` keeps answering in
  that state as before.

  **A new password equal to the current one is refused** on `PATCH /api/v1/admin/me` with
  `400 NEW_PASSWORD_UNCHANGED` ("The new password is the same as the current one. Choose a different
  password." / "Nowe hasło jest takie samo jak obecne. Wybierz inne hasło."). It would have reported
  a change, and signed the other sessions out, without changing the credential. The check runs after
  the current password is verified. The buyer-side change-password route and the peer reset do not
  make this check: the peer does not know the target's password, and comparing would tell them.

  **Log redaction.** The request logger censored `*.password`, `*.passwordHash` and `*.secret` but not
  `*.currentPassword` or `*.newPassword`, the two other names a password travels under in a request
  body. Both are on the list now, which `buildServer` and `createLogger` share instead of each
  carrying its own copy.

  **API — two breaking changes, named first.**

  - `AdminPermissionChecker` in `@endora-commerce/platform` gains a required method,
    `isActiveAdministrator(adminUserId): Promise<boolean>`; `PermissionService` in
    `@endora-commerce/mod-admin-roles` implements it. A hand-written checker passed to
    `createRequireAdmin` / `createRequireAdminAny` has to add it.
  - `AdminAuthService.changePassword` in `@endora-commerce/mod-admin-users` is **removed**, and the
    class's constructor loses its fourth argument (the audit port). The method had no caller,
    answered a wrong current password with 401 and revoked nothing; `AdminUserService.updateSelf` is
    the one implementation.
  - `AuthSessionPort.destroyAllForAdmin` in `@endora-commerce/contracts` takes an optional second
    argument, `{ exceptSessionId }` (`AuthDestroyAllForAdminOptions`), which spares that one session
    when it is one of the administrator's own; `SessionService.destroyAllForAdmin` in
    `@endora-commerce/mod-auth` implements it. A port implementation that ignores the argument still
    type-checks but revokes the calling session too.
  - `AdminUserService.updateSelf` takes an optional third argument, `{ sessionCookieValue }`, from
    which it works out which session to keep.
  - `ERROR_CODES.NEW_PASSWORD_UNCHANGED` joins `@endora-commerce/contracts`, owned by `admin_users`.

  A refused password change is not written to the audit log, as a failed sign-in is not.

  **Admin UI.** After a password change the profile screen says that the other sessions were signed
  out (`profile.info.passwordChanged`, English and Polish) instead of "Profile updated."

- 202f0d9: The storefront product list cuts its page from the products that match. On the default listing
  path of `GET /api/v1/catalog/products` — no price ordering, no price range, not served by the
  search engine — sales-channel membership, the caller's audience (`visibility` and the organisation
  allow-list), `filter[category]` and every `filter[attr.<key>]` were applied to a page **after**
  `limit + 1` rows had been fetched and `hasMore` and the cursor read off that cut. A page whose rows
  were all filtered away was answered `data: []` with `hasMore: true`, and one where some were was
  simply short: with two sales channels and the newest hundred products on one of them, the other's
  first page of a hundred was empty.

  All four are now conditions of the statement the page is cut from, so a page holds `limit` matching
  products whenever that many exist, `hasMore` is `true` only when another matching product exists,
  and walking the cursors yields each matching product exactly once. The response shape, the
  ordering and the cursor format are unchanged, and a cursor issued before the upgrade still resumes
  at the same row.

  Two visible differences beyond the page size:

  - `filter[category]` naming a category that does not exist, is inactive or is deleted answers one
    empty page with `hasMore: false`. It used to answer a run of empty pages with `hasMore: true`,
    one per `limit` rows of the catalogue.
  - A consumer that worked around the defect by requesting further pages after an empty one keeps
    working; it simply never meets an empty page before the last.

  `filter[attr.<key>]` matches what it matched before: the stored value is compared as the string
  JavaScript prints for it, numbers included (`1e+21`, `1e-7`, `1.5` for a stored `1.50`), and an
  array as its comma-joined elements. Two stored shapes no attribute type produces compare
  differently from the previous release: an array nested inside an array (it used to be flattened into
  the join), and a number in `[1e15, 1e21)` or `[1e-6, 1e-4)` that was written with more than 17
  significant digits by something other than JavaScript.

  The two price-ordered paths (`sort=price`, `sort=-price`, `minPrice` / `maxPrice`) are not changed
  by this release: they already collect matching rows before cutting a page, bounded by their scan
  budget.

  `@endora-commerce/platform`: `SalesChannelMembershipPort` gains
  `entityIdsInChannelSubquery(channelId, entityType)`, which returns the membership set as a
  `{ sql, params }` subquery (`select <entity id> from <bridge> where sales_channel_id = ?`) for a
  module to place inside its own statement as `<id column> in (…)`. It executes nothing. Use it where
  a listing has to be channel-scoped before its page is cut; `filterEntityIdsInChannel` remains the
  accessor for narrowing ids already held.

  **Breaking, hence `minor`: a hand-written implementation of `SalesChannelMembershipPort` no longer
  type-checks until it adds `entityIdsInChannelSubquery`.** That is a test double or an overlay's own
  stand-in typed as the port; code that only _calls_ the port is unaffected, and the platform's own
  `SalesChannelMembershipService` already implements it. A minimal addition for a double that is
  never asked for it:

  ```ts
  entityIdsInChannelSubquery: () => {
    throw new Error('entityIdsInChannelSubquery is not stubbed');
  },
  ```

  No setting, permission or migration changes.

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

- 8ca54eb: Delivery and payment methods are offered per sales channel, and the choice is enforced.

  The admin API already stored a channel assignment for each method, but nothing read it: the
  storefront listed every active method on every channel, the two admin screens offered no way to
  choose channels, and an order could be placed with any active method.

  **The rule.** An assignment is a restriction. A method assigned to one or more sales channels is
  offered in exactly those; a method assigned to **no** channel is offered in every channel. That
  differs from products on purpose — methods exist without an assignment as a matter of course (a
  module that ships its own method seeds it with none, and so does demo data), so "none" cannot mean
  "nowhere".

  **Upgrade note for an instance with more than one sales channel: review every method.** The new
  **Sales channels** column on `/delivery-methods` and `/payment-methods` shows where each one stands.

  - **Created in the admin so far** — assigned to the **default channel only** (the screens offered
    nothing else), and so gone from the other channels' checkouts until changed.
  - **Seeded by a gateway or carrier module under an earlier release, on an instance that had already
    been started** — also assigned to the **default channel only**: that release's seed bound the
    method to the default channel whenever it existed. They do not appear on other channels until an
    operator widens them.
  - **Seeded by a module from this release on** — assigned to **no channel**, and so offered on every
    channel, whenever the module is installed. The same holds for methods a module seeded under an
    earlier release during the instance's first setup, before its first start, and for demo data.

  Open each method and choose its channels, or untick all of them to offer it everywhere. No data is
  migrated: a method bound to the default channel by an earlier seed cannot be told apart from one an
  operator restricted on purpose, so none is widened automatically. An instance with a single sales
  channel is unaffected.

  **For authors of a gateway or carrier module.** `bindToDefaultChannel` is removed from
  `DeliveryMethodSeedApi` and `PaymentMethodSeedApi` (`@endora-commerce/mod-delivery-methods/ports`,
  `@endora-commerce/mod-payment-methods/ports`, and the seeders their `./install` subpaths create).
  An install hook that called it after `ensureMethodForAdapter` must delete the call, and needs no
  replacement: the seeded method is offered on every channel until an operator restricts it. Two
  things follow for a module that still calls it. Its **source** no longer compiles against this
  release. And a **build published earlier** does not fail at compile time at all: the seeder object
  simply has no such method, so the module's install hook throws a `TypeError` the first time it
  creates its method — on a new instance, or on any instance where the method's row does not exist
  yet. An instance that already has the row is unaffected, because the hook only calls the bind for a
  row it has just created. Such modules must therefore be re-released for this version. A module that must seed a method restricted to particular channels has
  no seam for that at install; restrict it in the admin.

  **Permissions.** Choosing a method's sales channels is part of configuring the method:
  `delivery_methods:write` / `payment_methods:write` is sufficient to assign, replace and clear them,
  and `sales_channels:write` is not required. The form reads its options from a route of the method
  module itself, `GET /api/v1/admin/{delivery,payment}-methods/sales-channels`, gated on that
  module's `:read` code, so an administrator who configures methods and does not administer sales
  channels can use the field.

  **A storefront must name the channel when it reads the two catalogues.** The reference storefront
  read `GET /api/v1/delivery-methods` and `GET /api/v1/payment-methods` with no `X-Sales-Channel`
  header; it forwards the header now, on the checkout and on the buyer's preferences page. A
  storefront created by an earlier release has the same omission in `lib/api/methods.ts`
  (`listDeliveryMethods` and `listPaymentMethods` take the request context as a required argument
  now) and, until it is changed, is answered with the default channel's methods on every channel;
  the steps are in _Upgrading an instance_.

  What changed, by package:

  - **`mod-delivery-methods`, `mod-payment-methods`** — `GET /api/v1/delivery-methods` and
    `GET /api/v1/payment-methods` list only the methods offered in the sales channel the request
    resolved. Both admin screens gain a **Sales channels** field in the form and a column in the
    list. `salesChannelIds` on `PUT /api/v1/admin/{delivery,payment}-methods/:code` now has three
    meanings: **omitted** leaves the assignment unchanged on an update and assigns a new method to
    the default channel (unchanged behaviour); **`[]`** removes every assignment, offering the method
    in every channel (it used to be ignored); a non-empty list replaces the assignment (unchanged).
    An id that names no sales channel is now refused with `400 VALIDATION_FAILED` and a
    `salesChannelIds` field error, before anything is written; it used to answer `500`. Channel
    changes made through these routes are audited with the acting administrator.
    The modules' sales-channel bridges are registered with `emptyMeansEveryChannel: true`.
  - **`mod-orders`** — placing an order and previewing its total refuse a delivery or payment method
    not offered in the order's sales channel: `400 VALIDATION_FAILED` with
    `details.code` `delivery_method_not_in_sales_channel` / `payment_method_not_in_sales_channel`.
    This covers `POST /api/v1/orders`, `POST /api/v1/orders/preview-total`, one-click buy, admin
    order creation and its preview, and the API-key order intake; the last three refuse before the
    customer's basket is touched. The admin order-creation form narrows its method lists to the
    chosen channel.
  - **`contracts`** — new `SalesChannelOptionSchema` / `SalesChannelOption`, the shape of the two
    channel-options routes. `DeliveryMethodReadPort` and `PaymentMethodReadPort` gain
    `isAvailableInChannel(id, salesChannelId): Promise<boolean>`. An implementation of either port
    outside this repository must add it.
  - **`platform`** — a sales-channel bridge registration may declare `emptyMeansEveryChannel`, and
    `SalesChannelMembershipPort` gains two methods that read it:
    `filterEntityIdsAvailableInChannel(channelId, entityType, entityIds)` — the ids bound to the
    channel, plus, for a declaring type only, the ids bound to none — and
    `clearChannelsForEntity(entityType, entityId, options?)`, refused with
    `ENTITY_WOULD_HAVE_ZERO_CHANNELS` for a type that does not declare it. Products keep the
    at-least-one-channel rule. An implementation of the port outside this repository must add both.
  - **`admin-kit`** — new `MethodSalesChannelsField`, `MethodSalesChannelsCell`,
    `useSalesChannelOptions(path, enabled)` and `salesChannelIdsToSubmit` on
    `@endora-commerce/admin-kit/components`.
  - **`mod-i18n`** — the `methodSalesChannels.*` strings of the `core` bundle, in English and Polish.
  - **`mod-quick-order`** — one-click buy is not offered when the buyer's default delivery or payment
    method is not offered in the sales channel of the request:
    `GET /api/v1/quick-order/one-click/eligibility` answers `{ enabled: false, reason: "missing_defaults" }`
    there, and `POST /api/v1/quick-order/one-click` refuses with `one_click_unavailable` without
    touching the basket.

- 82ca6dd: A route's guards now run before the request is validated. A caller with no session was answered
  `400 VALIDATION_FAILED` — with the route's field names and constraints in `details` — wherever a
  guarded route also declared a schema the request failed, because Fastify validates before
  `preHandler` and `preHandler` is where every route declares `requireAdmin(...)`,
  `requireCustomer` or an API-key gate. An administrator without the permission got the same `400`
  in place of `403`. Measured on the composed application: 184 of 720 `/api/v1/admin/**` routes, 2
  further routes gated by `requireAdmin`, 38 routes gated by `requireCustomer` and 1 gated by
  `requireApiKey`. All of them now answer `401`/`403` first.

  `buildServer` installs an `onRoute` listener that moves the `preHandler` chain a route declares in
  its own options to that route's `preValidation`. **No call site changes**: `preHandler:
requireAdmin('x')` is still what a route writes, including through a forwarding closure such as
  `(permission) => async (req, reply) => cradle().requireAdmin(permission)(req, reply)`, and a
  module built against an earlier platform is covered without being rebuilt. `requireAdmin`,
  `requireAdminAny`, `requireCustomer`, `requireApiKey` and `requireBoundApiKey` are unchanged, and
  so are the `401`/`403` bodies and the `400 VALIDATION_FAILED` body an authorised caller receives.

  **Behaviour change for a module author — the one thing to check.** A function you pass as a
  route's `preHandler` now runs after the body is parsed and **before** it is validated: it sees
  `request.body` as any JSON value, and `request.params` / `request.query` without the coercions or
  defaults the route's schema applies. A guard that reads the request has to tolerate any shape. If
  a route-level `preHandler` of yours depends on the validated request, move that work into the
  handler, into an API interceptor (`ctx.interceptors`, which still runs after validation), or into
  a `preHandler` added with `addHook` on your plugin scope — the listener moves none of those.

  **A second change follows from the first: an `addHook('preHandler')` on a plugin scope now runs
  after the route's guards, where it used to run before them.** The hook stays in the `preHandler`
  phase and the route's own guards have moved ahead of it, so a value such a hook puts on the request
  is `undefined` when a route guard reads it. Anything a route guard depends on must be established
  in `onRequest` or `preValidation`. No guard or hook in the platform's own modules needed a change.

  Not covered: a request the body parser refuses (malformed JSON, an unsupported media type, a body
  over the limit) is still answered before any guard, and so is a route that checks the session
  inside its handler instead of declaring a guard.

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

### Patch Changes

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
  - @endora-commerce/contracts@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/contracts@0.103.1

## 0.103.0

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

- 11c0962: **The route decides which session scopes a request — upgrade.** A browser can hold an admin
  session and a customer session at once: an operator who is also signed in to the storefront, and
  every request made while impersonating a customer. A request to an admin route from such a
  browser was authorized as the admin and ran in the **customer's** tenant scope: admin screens
  were narrowed to that customer's organization, actions reserved for a platform administrator
  were refused, and audit entries written through the Command Bus did not record the admin. The
  fix is to upgrade; nothing in an instance has to be edited.

  The rule, from this version on:
  - a route behind the admin guard (`requireAdmin`, `requireAdminAny`) runs as the admin, in the
    scope the admin's role resolves to, and a Command it runs records the admin as its actor —
    also when a customer session is present;
  - a route behind the customer guard (`requireCustomer`) runs as the customer, in the customer's
    scope — also when an admin session is present. During impersonation it keeps the customer's
    view and records the customer with the impersonating admin, as before;
  - a route behind neither keeps the scope of the request's ambient actor, as before;
  - a guard still refuses a request that carries only the other session, and never falls back to
    that session's scope.

  Upgrade `@endora-commerce/platform` and `@endora-commerce/mod-auth` together: the guards call a
  function the platform publishes from this version on.

  For a module or host that publishes a guard of its own which chooses between sessions:
  `@endora-commerce/platform/kernel` exports `scopeRequestToActor(request)`. Call it after putting
  the accepted actor on `request.actor`; the platform derives the request's tenant context again
  through the composition's own mapping. It takes no context, does nothing when the context was
  already derived from that actor, and rejects — so the guard should refuse — when the mapping
  does. A guard that only checks `request.actor`, and every route using the guards
  `@endora-commerce/mod-auth` registers, needs no change.

- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
  - @endora-commerce/contracts@0.103.0

## 0.102.0

### Minor Changes

- e7fd44a: Every tenant-scope widening (`withSystemScope`, `withOrgScope`, `enterSystemScope`) is now
  recorded in `audit_log_entries` with the action `tenant.escape_hatch`, not only as the
  `tenant.escape_hatch` stderr line. The stderr line is unchanged, except that a scope opened by
  `enterSystemScope` now carries an `entryPoint` field.
  - `composeApp` attaches the writer, so every server, worker and composing CLI command in an
    instance gets it with no change to the instance's code. `ComposeAppHandle` gains
    `escapeHatchAudit` (`flush()`, `detach()`, `pendingCount`); `dispose()` flushes and detaches
    it before the ORM closes.
  - `runInstanceOperatorCommand` (the `module:*` commands of an instance) attaches it as well.
    An application that builds its own operator runtime can call `attachEscapeHatchAuditWriter`
    from `@endora-commerce/platform/lifecycle` with a getter for its EntityManager, and
    `detach()` it before closing the ORM.
  - Rows are written asynchronously, about every 10 seconds, on a fork of their own, and
    identical widenings in one window are aggregated into one row that counts them
    (`state_after.occurrences`). `state_after` also carries the reason, scope, target
    organization, the module taken from the call stack, the entry point, the actor (with the reason
    of the scope the caller was already in, e.g. `actor:anonymous`) and up to 20 request ids. A failed write is retried and logged as `tenant.escape_hatch.persist_failed`.
    Records that cannot be written by shutdown are printed as `tenant.escape_hatch.unpersisted`.
  - `EscapeHatchAuditRecord` gains an optional `entryPoint`. `setEscapeHatchAuditSink` now
    returns the sink it replaced.

### Patch Changes

- 3f7f481: The system-default sales channel is created with `en-US`, a language the dictionary holds,
  instead of the bare `en`, which it never did. The `languages` module seeds `en-US` and `pl-PL`
  only, and the admin `PATCH /api/v1/admin/sales-channels/:code` validates every listed language
  against that dictionary — the unchanged `en` included — so in a freshly installed shop adding a
  language to the default channel answered `409 DICTIONARY_ENTRY_NOT_FOUND`.
  `DefaultChannelReconciler` (`@endora-commerce/platform`) now falls back to `en-US`, and the
  channel's display name is keyed by that same code.

  Existing instances are repaired by a new `@endora-commerce/mod-languages` migration,
  `Migration20261003T115043LanguagesRepairDefaultChannelLanguage`, which runs on the next
  `endora upgrade` or `pnpm run setup`. It changes only a `sales_channels` row whose `languages` is
  exactly `["en"]` and whose `default_language` is `en` — the shape the reconciler wrote — and only
  while `en` is not a dictionary language and `en-US` is. Such a row becomes `["en-US"]` / `en-US`
  with its `version` bumped by one; its display name is left as it is. A channel whose languages an
  operator configured, or an instance where `en` was added to the dictionary, is not touched.

- e29093b: The error envelope (`registerErrorEnvelope`) no longer tries to send a response on a reply that
  has already been sent. An async handler that calls `reply.send()` without `return reply` makes
  Fastify send twice; the second send's `ERR_HTTP_HEADERS_SENT` reaches the error handler, which
  used to answer it with a 500 envelope that could not be delivered, so Fastify logged
  `FST_ERR_REP_ALREADY_SENT` on top of the error that explains the defect. The handler now logs
  the original error once, at `error` (`error after the reply was sent; nothing more was sent`),
  and sends nothing. The double-send stays visible in the log; the caller keeps the first,
  intact response.

  When the headers were sent but the body was not finished (a response cut off half-way by an
  error), the handler used to fail on `writeHead` and leave the response open, so the caller waited
  until its own timeout — as Fastify's default handler also does. It now logs the error once and
  destroys the response, which is what Fastify does when a piped stream fails after its headers:
  the caller sees the connection close instead of a hanging or seemingly complete body.

- @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- @endora-commerce/contracts@0.101.1

## 0.101.0

### Patch Changes

- 89b0de3: `@endora-commerce/mod-auth` now peers on `fastify-plugin@^6`, and `@endora-commerce/platform` depends on `^6.0.0`. `@fastify/cookie`, `@fastify/cors` and `@fastify/helmet` moved their own dependency to `fastify-plugin@6`, and pnpm gives a peer the project does not declare the highest version in the graph — so every fresh install handed `mod-auth` `6.0.0` and reported `unmet peer fastify-plugin@^5`. `6.0.0` is the same code as `5.1.0` under a renamed entry file, with the deprecated `PluginOptions` type alias removed; nothing here used it. Nothing to do on upgrade unless your project declares `fastify-plugin` itself, in which case move it to `^6`.
- 667e9e1: Make the module lifecycle work in an instance: the Modules screen loads, a
  running process hears a change made elsewhere, and `module:disable`,
  `module:enable` and `module:uninstall` persist what they report.

  **`GET /api/v1/admin/modules` answered 404 in every instance**, so
  `/platform/modules` rendered "Resource not found". `_lifecycle` mounts that
  route only where a `lifecycleOrchestrator` is contributed, and the only
  composition that contributed one was this repository's own reference
  deployment; an instance calls `composeApp` and contributes nothing. `composeApp`
  now builds the lifecycle assembly itself, for every deployment. Nothing changes
  in an instance's files — upgrading the package is the whole fix.

  **A running instance never heard a module state change made by another
  process.** The same assembly carries the plugin that subscribes to
  `b2b:module:state-changed`, so in an instance nothing armed it: an API or worker
  process kept the presence it booted with until it restarted, whatever
  `module:disable` or an activation written through another API process had done
  since. It is armed by `composeApp` now.

  **`module:disable`, `module:enable` and a soft `module:uninstall` printed
  success and changed nothing.** `ModuleLifecycleOrchestrator` read the
  `module_registrations` row through one call of its `em` factory and flushed
  through another, and every production factory forks — so the flush belonged to
  a unit of work that had never loaded the row. The audit entry was written and
  the state change published over a row that had not moved; with `--cascade` the
  dependents were disabled and the target was not. Each operation now loads and
  flushes through one `EntityManager`. This was not specific to an instance: the
  reference deployment's own `module:*` scripts fork the same way.

  `lifecycleModuleFromStaticEntries` is no longer exported from
  `@endora-commerce/platform/lifecycle`. That subpath is host-internal — no module
  may name it — and the function's one consumer outside the package was the
  reference deployment's composition root, which no longer builds the assembly.

- be758bb: An overlay module that ships schema is now refused by `migrate` as well, and every entry point prints the refusal as a sentence. `migrate` composes nothing, so over a tree with a `migrations/` directory under `apps/<deployment>/modules/` it applied every package's schema, none of that directory's, and exited 0; the API and the worker refused it, as an uncaught exception with a stack trace. `@endora-commerce/platform/composition` now exports `refuseOverlaySchema(deploymentRoot)`, which prints the refusal and exits 1, and `exitOnRefusal`, for `.catch()` on `composeApp`: it prints an `OverlaySchemaError`'s message and exits 1, and rethrows anything else untouched. `endora new instance` writes both into `backend/src/migrate.ts`, `index.ts` and `worker.ts`, and the operator CLI (`runCli`) prints the same refusal without a stack. An instance written by an earlier release gets the clean message and the `migrate` check by adding those three lines by hand; without them it behaves as before.
- d9cf1ad: `module:uninstall <id> --hard --force` works in an instance. `instanceOperatorRuntime` supplied no `migrationOwnership`, so the orchestrator refused every hard uninstall with a message about a constructor argument. It now supplies one, read from the installed packages by the same `discoverConfiguredMigrations` call the instance's `mikro-orm.config.js` makes, so the migrations a hard uninstall reverts are the ones `migrate` applied. An overlay module is covered and owns no migration. A module that is itself a lifecycle participant — `admin_actions`, `_i18n` — can now be hard-uninstalled anywhere: the orchestrator ran the module's own `onModuleHardUninstalled` after reverting its migrations, which deleted from a table that no longer existed and exited 70 with the registration row already removed. The module being removed is no longer asked; every other participant still is. After a hard uninstall, `migrate` recreates the tables and `module:install` re-registers the module.
- d9cf1ad: An overlay module that ships schema now stops the process instead of being composed without it. A `migrations/` or `entities/` directory, or a source declaring an `@Entity()` class, under `apps/<deployment>/modules/<id>/` was refused only by `endora generate`; the API, the worker, the operator CLI and the `module:*` commands read entities and migrations from installed packages alone, so they never looked at it, no table existed, and nothing said so. They now exit with an error naming each file and the remedy before a module is composed or a database is opened; a `module:*` command prints it as one `[manifest]` message and exits 65, as it now does for any refusal raised while the manifest set is resolved (a module id claimed twice was an uncaught exception there too). A bare `migrate` is not covered: it is handed no deployment root. If your instance boots today with such a directory, it will refuse to start after this upgrade — move the entity and its migration into a module package.
- d919418: `npx create-endora-commerce <dir>` (`endora install`) and `endora new storefront <dir>` now write the storefront **outside a checkout of the platform repository**. The CLI's build runs the same `planStorefront` over the reference storefront and ships the finished plan in `dist/storefront-reference/`; where no checkout is above the working directory the commands write that. Inside a checkout nothing changes: the storefront is still copied from the checkout.

  What a consumer sees:
  - `--no-storefront` is no longer needed anywhere. `endora install <dir>` writes `<dir>-storefront` beside the instance and installs it; the wizard's parts checklist shows the storefront as a toggleable, pre-checked row.
  - The packaged reference leaves out the reference storefront's Playwright screenshot baselines (8.4 MB of the 10.8 MB tree) and reports that as an omission, with `pnpm exec playwright test --update-snapshots` as the way to record your own. A checkout's scaffold still copies them.
  - `--registry <url>` is applied at run time to the packaged plan, through the same code a checkout's plan goes through.
  - `pnpm pack` / `pnpm publish` of this package refuses a `dist` with no packaged reference (`prepack`). A build made without git or without the storefront tree — a container image — still succeeds and writes none.

  `endora install` also changed in four ways:
  - **Ports.** Before anything is written, it probes the host ports the development stack publishes. A default that is taken is moved to a free one (`POSTGRES_PORT=15432`, …), written into the instance's `.env`, and the derived `DATABASE_URL` / `REDIS_URL` / `MEILISEARCH_URL` / `SMTP_URL` follow it — they used to be composed from the defaults regardless, so the run died at `dev:services` or, worse, pointed at another project's Redis. A `*_PORT` you set in the target's `.env` is never moved: taken, it is a refusal with nothing written. Addresses are now derived when the target already held a `.env`, too.
  - **The administrator's password is not printed.** The `[n/N]` echo, `--dry-run` and the resumable list show `--password=<password>`, and the step no longer passes the password as an argument at all: it runs `admin:create -- … --password-stdin` and writes the password to the command's standard input (`InstallStep.stdin`). As an argument it was echoed twice by pnpm and once by the operator CLI's own log.
  - **The resumable list starts at the step that failed** (it started after it), and each line names its directory.
  - **The closing block** names the API on the instance's own `PORT` rather than `3001`, says when that port is in use, and under `--no-services` no longer promises a mail catcher. The storefront's `NEXT_PUBLIC_API_BASE_URL` and `BACKEND_BASE_URL` use the same `PORT`.

  API: `NewStorefrontResult.reference` is `StorefrontReference | null` (null when the packaged reference was written) and gains `source`; `NewStorefrontOptions` / `InstallOptions` gain `packagedReferenceDir`; `InstallOptions` gains `portInUse`; `runNewStorefront` and `storefrontDeclaredInputs` no longer throw outside a checkout when the CLI carries a reference. New exports: `resolveStorefrontSource`, `StorefrontSource`, `NoReferenceStorefrontError`, `readPackagedReference`, `ownPackagedReferenceDir`, `PackagedReference`.

  `@endora-commerce/mod-admin-users`: `admin_users create` accepts `--password-stdin` in place of `--password=<p>` and reads the password from standard input. Both at once is refused; `--password=` works as before.

  `@endora-commerce/platform`: the operator CLI no longer logs a credential. The reason it opens a command's system scope with (`tenant.escape_hatch`, `cli: <argv>`) was the raw argv, so `admin_users create --password=…` wrote the password into the log; the value of any `--flag=value` whose name contains `password`, `passphrase`, `secret`, `token`, `credential` or `api-key` is now `<redacted>`.

- @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- 54c7417: `demo seed` on an instance scaffolded by the CLI now builds a working demo shop. Before, it created every module's own demo rows and nothing that joins them: `admin@demo.local` and both sales representatives had no admin role (`/admin/me` answered `permissions: []`, so the admin sidebar was empty), and the 203 demo products were sold on no sales channel, so the storefront listed none. The wiring — roles, channel and category bindings, the menu, prices, stock, the demo buyer, attributes, images, attachments and the credit limit — was a file in the platform repository's own host, which no instance had.

  It is now the new package `@endora-commerce/demo-composition`. The platform's operator CLI finds an installed package declaring `"endora": { "type": "demo-composition" }` when the instance's `cli.ts` passes no `demoComposition` loader, and runs it; with none installed, `demo seed` behaves as before and its notice now names the package to add. `endora install --demo` and the new `endora new instance --demo` add the package to the instance's module list and write no file into the tree.

  The demo adopts the instance's system-default sales channel as its retail channel and keeps that channel's code when the operator chose one (`DEFAULT_SALES_CHANNEL_CODE`); only the platform's fallback code, `default`, is renamed `pl_retail`, as before. It used to rename any code, which would have moved the demo off the channel a storefront is built against.

  `@endora-commerce/platform/demo` — the host-internal subpath no module may name — no longer exports `NO_DEMO_COMPOSITION_NOTICE` or the `DemoCompositionLookup` type; their only consumer outside the platform was the loader this change removes. `DemoCompositionInput` stays, as the argument `createDemoComposition` takes.

  To fix an existing instance: `pnpm add -w @endora-commerce/demo-composition` at the instance root (it is a pnpm workspace, so plain `pnpm add` refuses), then `pnpm run cli demo seed` again. The seed is idempotent, so the rows already there are joined rather than duplicated.

- @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- f988e26: A scaffolded instance's API no longer dies at boot under `pnpm run dev:all` with `unable to determine transport target for "pino-pretty"`. The platform names `pino-pretty` as its development log transport, and now declares it as a dependency and hands pino the path it resolves from the platform itself. If `pino-pretty` still cannot be resolved, the platform logs plain JSON instead of refusing to start. Production (`NODE_ENV=production`) never uses the pretty transport and is unaffected.
- @endora-commerce/contracts@0.100.1

## 0.14.0

### Minor Changes

- 2ffcda5: **Breaking.** `composeApp` no longer registers the seven module-named host values it carried: `pimErgonodeRunWorkers`, `pimAkeneoRunWorkers`, `pimPimcoreRunWorkers`, `pimUnopimRunWorkers`, `comarchXlRunWorkers`, `productFeedsRunWorkers` and `pimAkeneoPublicBaseUrl`. The first six were deprecated when `processRunsWorkers` was added; `productFeedsRunWorkers` goes with them because its one reader, `@endora-commerce/mod-product-feeds`, now reads `processRunsWorkers` as well. A module that still resolves one of them fails at boot with an Awilix resolution error.

  Read the module-agnostic value instead of a flag named after the module, and build the public origin yourself instead of resolving a registered base URL:

  ```ts
  // before
  const { pimAkeneoRunWorkers, pimAkeneoPublicBaseUrl } = ctx.cradle<Cradle>();
  // after
  import { resolvePublicApiBaseUrl } from '@endora-commerce/platform/kernel';
  const { processRunsWorkers } = ctx.cradle<Cradle>();
  const publicBaseUrl = resolvePublicApiBaseUrl();
  ```

  `processRunsWorkers` is `false` when `BACKEND_ROLE` is `api` and `true` otherwise, exactly what the removed flags carried, and `composeTestServer` registers it `false`. A test that built its own container with one of the removed names should register `processRunsWorkers` instead. A module release whose `@endora-commerce/platform` range stops below this version keeps resolving the previous minor, which still registers the old names.

## 0.13.3

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0

## 0.13.2

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0

## 0.13.1

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- 67dfca3: A composition now registers `processRunsWorkers: boolean`, the one module-agnostic answer to "does this process run queue consumers?". `composeApp` registers it above the modules from `BACKEND_ROLE` (`false` for `api`, `true` for `all`, `worker` or unset — the same value it acts on itself), and `composeTestServer` registers it `false` beside `redis` and `eventBus`, overridable through `options.values` like every other platform value.

  A module that starts queue consumers should read `processRunsWorkers` from its cradle rather than read `BACKEND_ROLE` itself or resolve a flag named after itself:

  ```ts
  // before
  const { pimErgonodeRunWorkers } = ctx.cradle<Cradle>();
  // or: process.env['BACKEND_ROLE'] !== 'api'
  // after
  const { processRunsWorkers } = ctx.cradle<Cradle>();
  ```

  The six module-named values `composeApp` registers — `pimErgonodeRunWorkers`, `pimAkeneoRunWorkers`, `pimPimcoreRunWorkers`, `pimUnopimRunWorkers`, `comarchXlRunWorkers` and `pimAkeneoPublicBaseUrl` — are unchanged and deprecated. Read `processRunsWorkers` instead of the five flags, and call `resolvePublicApiBaseUrl()` from `@endora-commerce/platform/kernel` instead of the base URL. They will be removed in a later breaking platform release.

- f89d305: Keep the complete pre-065 migration identity and ownership inventory in the platform package. Deployments now project that immutable order onto the modules they install, so an extracted module can restore its historical migrations without reordering an existing database while free installations may omit that module.
- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0

## 0.13.0

### Minor Changes

- e67a074: The tenant guard authors **writes**: an `@OrgScoped` row carrying an organization outside the ambient scope is refused at flush

  **If your code writes an `@OrgScoped` entity for an organization the ambient `TenantContext` does
  not cover, this release makes that write fail.** It used to succeed, silently and completely.

  `@OrgScoped()` attaches a MikroORM global filter, and MikroORM applies a filter to `SELECT` /
  `UPDATE` / `DELETE` and **not to `INSERT`**. So a classification bought a narrowed read and bought
  nothing on the write side, and the two halves composed into an escalation wherever a handler diffs
  a narrowed read against a caller-supplied set: an organization id the actor cannot _see_ reads as
  absent, and is then inserted. Measured on a real route — a `sales_representative` assigned to one
  organization submitted two, was answered `200`, and created the other organization's row (D-260).

  What changes for a consumer, in the order you will meet it:
  - **One MikroORM `EventSubscriber` is registered by `mikroOrmConfigFrom`**, on `beforeCreate` and
    `beforeUpdate`, over every class the classification registry records as `scope === 'org'`. Its
    predicate is the already-exported `isOrgInScope`. There is nothing to declare, nothing to
    register and no per-entity or per-route opt-in: applying `@OrgScoped()` is what subscribes a
    class, exactly as it is what attaches the read filter today.
  - **`all` and `system` contexts are unaffected.** Both answer "permitted" for every organization,
    which is what `isOrgInScope` already returned for them, so a platform admin and every worker
    inside `enterSystemScope` write across organizations exactly as before.
  - **A refused write throws the new `OrgWriteOutOfScopeError`** from inside `em.flush()`. Under the
    Command Bus that is inside the command's single transaction, so the rollback is _whole_ — no
    orphan row, no audit row, no event. If you catch around a flush, this error is a refusal and not
    a fault: re-throw it. `http/error-envelope.ts` maps it to `403 FORBIDDEN` with a message that
    names no organization.
  - **A refusal that used to arrive as `409 VERSION_CONFLICT` now arrives as `403`.** Inserting a row
    for an organization whose existing row the actor's own narrowed read could not see collided on a
    tenant-keyed unique constraint, and the envelope reported that as _"the resource was changed by
    another process"_ — a refusal dressed as a lost race. The 409 mapping is unchanged and still
    correct for a genuine duplicate; what changed is that the refusal no longer reaches it.
  - **Two arms are deliberately permissive, and neither is an oversight.** A row whose
    `organizationId` is `null` or absent is not refused — it carries no organization to be out of
    scope, and such a row is invisible to every scoped reader anyway. And the guard covers
    `scope === 'org'` only: `@TransitivelyScoped` children carry no organization column, and
    `@CustomerScoped` classes that carry one (`Cart`) are a separate decision.
  - **A write with no ambient tenant context throws `MissingTenantContextError`**, which is what a
    _read_ of the same class already did. If you write an `@OrgScoped` entity from outside a request
    — a script, a job of your own, a fixture — wrap it in `withSystemScope('<reason>', …)`.
  - **No migration and no schema change.** Nothing about the tables moved.

  `minor` rather than `major` because no package in this repository leaves `0.x` yet; in a `0.x`
  series a minor already takes every caret dependent out of range, which is the consumer-facing
  meaning of the break.

  No route, service or DTO changed, and no module was edited: the five payment gateways whose deny
  lists were the measured escalation are repaired by this package and by nothing of their own.

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0

## 0.12.0

### Minor Changes

- b413e2d: Connector family membership is declared in each module's own manifest and derived by the
  platform, replacing three hand-maintained arrays and the three boolean flags that
  duplicated them.

  ## Breaking: three manifest fields are removed

  _(Declared `minor` rather than `major` per **D-225**: no package leaves `0.x` before the
  move to public npmjs. In a `0.x` series the two carry the identical consumer-facing
  contract — `^0.9.0` excludes `0.10.0` exactly as it excludes `1.0.0` — so `minor` already
  forces the explicit opt-in that is what "breaking" means to a caller. The break is
  described below, which is where it belongs.)_

  `pimConnector`, `invoiceLedger` and `erpConnector` are gone from `ModuleManifestSchema`,
  along with `PIM_CONNECTOR_MODULES`, `INVOICE_LEDGER_MODULES` and `ERP_CONNECTOR_MODULES`.
  A module that declared one replaces it with a single additive line:

  ```ts
  capabilities: [CAPABILITY_KEYS.PIM_CONNECTOR],   // 'pim-connector'
  ```

  A capability's **owner** declares it mutually exclusive and mints the refusal code:

  ```ts
  exclusiveCapabilities: [
    { key: CAPABILITY_KEYS.PIM_CONNECTOR, errorCode: 'PIM_CONNECTOR_ALREADY_ACTIVE' },
  ],
  ```

  The declaration carries membership only, creates no lifecycle edge, and requires no
  dependency on the owner's package — a key is a string literal, on the same terms as an
  error code. That is the point of the change: a connector installed from npm, and a
  per-deployment overlay module, can now join a family, which an array inside
  `@endora-commerce/contracts` could never let them do without editing a file they do not
  own.

  ## Breaking behaviour on upgrade: three PIM connectors become inactive

  **Read this before upgrading if you run Akeneo, Ergonode or Pimcore.**

  `pim_akeneo`, `pim_ergonode` and `pim_pimcore` shipped activated by default. They now ship
  **deactivated**, as every member of a mutually exclusive capability must
  (owner ruling, 2026-09-15).
  - **If you chose explicitly** — you switched the connector on or off on
    `/platform/modules` at any point — a settings row records that choice and **nothing
    changes for you**. The new default applies only where no override exists.
  - **If you never chose**, those three connectors were running on the shipped default and
    will be **off** after this upgrade. Switch the one you use back on at
    `/platform/modules`; the choice is recorded and survives every later upgrade.

  Nothing is deleted. Connections, identity maps, field protections and run history are
  preserved exactly as they were, and come back when the connector is switched on — the
  reversal is two clicks and no data is touched. **No migration writes an activation row**:
  changing a shipped default must not rewrite an operator's recorded choice, and the two
  migration-shaped alternatives were considered and rejected — materialising the effective
  value for everyone would persist three simultaneous exclusive claims attributed to an
  operator who made none, and materialising it only where a connection exists would put a
  read across four connectors' tables inside another module's migration and would pick one
  arbitrarily wherever several qualified.

  **Why the default had to move rather than being tolerated.** Exclusivity is enforced when a
  module is _activated_, so it guards the transition and not the state a deployment starts
  in. Three connectors shipping activated were therefore all active from the first boot, with
  no transition to refuse and nothing to report it — and the one connector that consulted the
  registry was refused activation out of the box, naming a connector the operator had never
  configured. A member of an exclusive capability declaring `default: true` is now refused
  when the platform derives the family, because the activation resolver returns booleans and
  carries no provenance: nothing downstream can tell a recorded choice from a shipped
  default, so a member that ships activated holds a claim nobody made.

  ## Also in this change
  - Exclusivity is **one** seam per family — a single `pre` interceptor on
    `POST /api/v1/admin/modules/:id/activation`, registered by the capability's owner over
    the derived family. It previously lived on one member with that member's id hard-coded,
    which is why only 1 of the 12 ordered pairs of the four PIM connectors was refused; all
    12 are now.
  - Exclusion resolves **effective** module presence — platform availability _and_ operator
    activation. A connector a deployment never installed no longer holds a claim.
  - `pim_akeneo` no longer refuses a connection save because another connector has a
    connection; that path validates its own module's activation and nothing else. The
    refusal an operator meets is the activation one, with the same code and the same
    `{ activeModuleId }` detail.
  - `PimErgonodeConnectorActivityPort` is removed from `@endora-commerce/contracts`: it
    existed so one connector could ask another about its connections, and has no caller.
  - Two keys never exclude each other. One ERP connector, one PIM connector and one
    invoice-ledger vendor may run together, which was always true and is now asserted.

- 0c59e92: An install hook is no longer silenced for ever by a database that booted before it installed

  Boot convergence marks a shipped module `installed` without running its `installHook` — it cannot,
  and D-157.6(b) is why it must not. `install` then short-circuited on that row and answered
  `already-installed`, so on a database whose first action after the migrations was a boot, an install
  hook never ran and never would: no migration, no settings reconcile, no participant pass, no hook,
  and nothing saying so.

  ## What changes

  **A new nullable column, `module_registrations.boot_converged_at`** (migration
  `Migration20260919T101500CoreModuleRegistrationsBootConverged`). The boot reconciler stamps it on
  every row _it_ wrote; it means _"boot convergence wrote this and no install has run"_. The reconciler
  still inserts only and still decides nothing.

  **`install` completes a row it did not write.** The `already-installed` short-circuit now needs
  `state === 'installed'` **and** a null marker. With the marker set the normal body runs and step 4
  clears it, so the second run is the ordinary no-op again. Every step is already safe on a converged
  database: `getPendingMigrations()` returns none so the rollback set is empty, the settings reconcile
  is idempotent, the participants upsert-and-prune, and the hook is idempotent by contract. This makes
  `module:install --all` the command that **repairs** a boot-first database.

  **The convergence stops being silent.** One warning per converged manifest that declares an
  `installHook`, naming `module:install <id>`. A warning and not a refusal: it must not break a first
  boot.

  ## Upgrading

  **No backfill and no action for an already-installed deployment.** The column arrives `null`
  everywhere, which reads as _"an install produced this"_, and that is true of every historical row: no
  version of this package published before 2026-09-19 shipped alongside a module declaring an
  `installHook`, so none can have been skipped. The cost on an installed deployment is one null check
  per `module:install`.

  **One residual.** A database converged _before_ this column existed holds `null`, so a module that
  gains its first `installHook` afterwards is still answered `already-installed` there.
  `module:uninstall <id> && module:install <id>` completes it, and a rebuilt database is unaffected.

  **If you compose the platform yourself**, `ShippedModuleEntry` gains an optional `installHook` field
  and `firstBootInsertPopulation` answers with entries rather than manifests — both source-compatible
  with handing `resolvedManifestEntries()` straight through, which is what every root does.

### Patch Changes

- Updated dependencies [b413e2d]
  - @endora-commerce/contracts@0.13.0

## 0.11.1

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

## 0.11.0

### Minor Changes

- c7b3512: A scaffolded instance now carries a **runnable** development environment, and the operator CLI
  stops printing a command line that resolves to a different program.

  **`@endora-commerce/cli`** — `endora new instance` writes `compose.dev.yml` at the instance
  root: PostgreSQL, Redis, Meilisearch and Mailpit, started with
  `docker compose -f compose.dev.yml up -d --wait` in a tree whose `.env` has never been opened.
  Everything under `deploy/` pulls images the client has not built yet, so those three services
  were theirs to provision by hand. The new file is rendered from the **same** service catalogue
  the production examples are rendered from, so no second statement of what Endora needs to run
  enters a client's tree. Two new exports on `new-instance/deploy.js`: `developmentComposeFile`
  and `undefaultedExpansions`, plus `DEV_COMPOSE_PATH`.

  **`@endora-commerce/platform`** — `./cli` replaces the `CLI_USAGE` constant with
  `cliUsage(program?)` and `DEFAULT_CLI_PROGRAM`, and `dispatchCli`/`runCli` take a `program`
  option. The constant opened `usage: endora <module id> <command>`, and in a scaffolded instance
  `endora` on the path is the scaffolder — a different program, with no `demo` verb and no
  `<module id>` positional. The default is now `pnpm run cli`, which is what an instance's own
  next-steps block prints. `demoHelpFor(verb, program?)` takes the same parameter.

- c9a64de: `@endora-commerce/platform/lifecycle` carries `runInstanceOperatorCommand` and
  no longer carries `instanceOperatorRuntime`, `instanceManifestEntries` or
  `InstanceOperatorRuntimeOptions`.

  The one an instance imports is `runInstanceOperatorCommand`, which is what the
  `backend/src/module-commands/runtime.ts` that `endora new instance` renders
  calls, and it is unchanged. The other three were published in the same release
  and no consumer outside the platform ever named one: they remain exported from
  `lifecycle/commands/operator-entry.js` for the platform's own use, and a merge
  request that gives one of them a consumer out here puts it back on the barrel in
  the same breath. A client who imported one directly — nobody does, the symbols
  are one release old — takes `runInstanceOperatorCommand` instead, which builds
  the runtime, runs the body under a system scope, disposes and exits.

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

- Updated dependencies [0eeb9b5]
  - @endora-commerce/contracts@0.11.0

## 0.10.0

### Minor Changes

- 08dcbd9: An instance's five `module:*` entry points share a fourteen-line `runtime.ts`
  instead of a ninety-line one. `instanceOperatorRuntime` and
  `runInstanceOperatorCommand` are new on `@endora-commerce/platform/lifecycle`
  and hold the manifest resolution, the lazily opened `MikroORM` + `Redis` and
  the system scope that `endora new instance` used to render into a client's
  tree; the instance supplies the directory holding `apps/` and its own
  `mikro-orm.config.js`, and nothing else. `instanceManifestEntries` is exported
  with them and `cli/dispatch.ts` now reads it instead of carrying a second copy
  of the same three suppliers.

  R1.4's wiring budget goes from 248 lines over thirteen files to 176, which is
  what takes A14 of the instance acceptance criterion under the 250-line bound in
  `registry` mode, where the `.npmrc` puts eleven more lines in the count.

### Patch Changes

- Updated dependencies [5bfefe0]
  - @endora-commerce/contracts@0.10.0

## 0.9.0

### Minor Changes

- 10a17f0: The liveness and readiness probe is the platform's, and `@endora-commerce/mod-health-checks` is gone.

  `GET /api/v1/_health` is now registered by `@endora-commerce/platform` itself: `composeApp`
  puts `healthRoutePlugin({ orm, redis })` at the head of the module plugins it returns, and
  `composeTestServer` does the same, so an instance serves the probe because it is an Endora
  instance rather than because a module the scaffolder happened to select is installed. It was
  not: `endora new instance` writes the closure over the modules declaring
  `activation.nonDeactivatable`, `health_checks` declared no activation block at all, and no
  manifest named it as a dependency — so a scaffolded instance answered 404 on the route
  `deploy/compose.prod.yml` healthchecks, its API container never became healthy, and its
  storefront, which waits on `service_healthy`, never started. Moving the route also closes the
  withdrawal: `assertDeactivatable` returns early for a module with no activation block, so
  `module:uninstall health_checks` was accepted and an operator could take the liveness endpoint
  off a running instance with one command. Owner ruling D-229.

  **What a consumer has to do.** Nothing, if the instance composes through `composeApp` or
  `composeTestServer` — the route arrives with the platform. Remove
  `@endora-commerce/mod-health-checks` from the instance manifest; it no longer resolves. The
  route, its path, its payload and its status codes are unchanged.

  `@endora-commerce/platform/composition` gains `healthRoutePlugin`, `registerHealthRoutes`,
  `platformHealthProbes`, `healthResponseSchema`, `HealthDeps`, `HealthProbeSources` and
  `HealthResponse`. No new subpath: `./http` is untouched, because no module names any of this.

  `MEILISEARCH_URL` and `npm_package_version` are declared by the platform now, with the
  sentences the dissolved manifest carried. `@endora-commerce/mod-search` therefore stops
  declaring `MEILISEARCH_URL` — one variable may not carry two descriptions, and a module may not
  describe a platform input — while continuing to read it and to declare
  `MEILISEARCH_API_KEY`. **An operator-visible consequence:** the surviving declaration is
  `optional`, where `search`'s was `required`. Both readers have always defaulted to
  `http://localhost:7700`, so the requirement was aspirational, but a prompt built from these
  declarations will no longer insist on the value.

- e6f053a: An overlay module is a whole lifecycle participant, a wrapped `asValue` no longer kills the boot,
  and the divergence report attributes the deployment's own registrations.

  **`@endora-commerce/platform`**
  - `composeApp`'s default composition — the one an instance takes, having no generated manifest
    index — resolves overlay module **manifests** from the same root it composes overlay module
    **entries** from. It passed `overlay: async () => []` to `resolveManifestEntries`, so a
    deployment's overlay module reached the container, the permission gate and the presence
    projection and never `lifecycleManifestRegistry`: no `module_registrations` row from the boot
    reconcile, no activation Setting, and nothing for an operator to switch it off against. Both
    seams now come off one `overlayModulesUnder(root, claims)` reader, so the id-collision claim set
    is asserted once over one array.
  - `ctx.di.decorate` over a registration awilix marks leak-safe and gives no lifetime — which is
    exactly `asValue`, and exactly what a composition root's `registerValues` produces for
    `commandBus`, `auditLogService`, `eventBus` and `emFactory` — registers the wrapper
    `.singleton()` instead of asserting TRANSIENT. Wrapping any of those names used to boot until
    the first singleton resolved it and then throw `AwilixResolutionError: … has a shorter lifetime
than its ancestor`, which made D-156.4 a ruling sanctioning an operation that could not be
    performed. Every other inner resolver keeps the lifetime it had, and a wrap reaching for a
    genuinely scoped registration still throws.

  **`@endora-commerce/cli`**
  - `endora generate`'s owner map now includes the container names the deployment's own overlay
    modules register, merged per deployment and keyed from each source's own module id. A client
    decorating a name their own overlay module registered was attributed to nobody and drew an
    `unowned-subject` finding whose remedy text — "Composition throws for it at boot" — was untrue
    of a tree that had booted.
  - `endora generate` evaluates the report's refusals and exits 2 on one, instead of rendering a
    report over inputs it could not read.
  - A seam call in an overlay module written in JavaScript, or in TypeScript with no `ModuleContext`
    annotation, is read: the first parameter of an exported `registerModule` is a context receiver,
    which is the loader's own contract rather than a naming convention. Such a client used to get a
    clean report over a tree full of decorations.
  - A new refusal: a rendering that both lists `registration:<module>:<name>` and reports
    `unowned-subject` for `<name>` is refused rather than printed.

- 6bd9ae9: A scaffolded instance runs the operator commands its modules declare, and can create the
  administrator that logs in to it (`specs/123-oss-install-experience/` G2).

  **The defect.** `endora new instance` reported `backend/src/cli.ts` as an omission, on the written
  reason _"the demo layer around it is exported under no subpath"_. A client's instance therefore had
  **no module-declared CLI command at all** — no `admin_users create`, no `search reindex`, no
  `_i18n reload` — so the admin bundle acceptance assertions A5 and A13 prove is built and styled had
  nobody to log in as. Half of that reason had already been discharged: `./demo` has been a declared
  subpath since `specs/110-instance-repository/` T119b. What was still unpublished was
  `backend/src/cli/demo-command.ts`, which `test/unit/kernel/host-residue-partition.test.ts` had
  ledgered as platform-shaped residue with a `retiredBy` naming exactly this move.

  **`@endora-commerce/platform`** gains the dispatch on the subpath that already carried half of it.
  `./cli` adds `runCli`, `dispatchCli`, `cliFailureExitCode` and `CLI_USAGE`; `./demo` adds
  `DEMO_HOST_COMMANDS`, `demoEntriesFrom`, `isDemoInvocation`, `parseDemoVerb`, `demoHelpFor`,
  `formatHostCommandList`, `ShadowedHostCommandError`, `NO_DEMO_COMPOSITION_NOTICE` and the
  `DemoCompositionLoader` shape. **No subpath is added and `PUBLISHED_SUBPATHS` stays at five** — both
  are host-internal under D-160.14, a module naming either is still `host-internal-subpath`, and
  `check:platform-surface` is green with no ledger key moved.

  What did **not** move is what names a path in the tree that installs the platform, which is
  `operator-half.md` §1.1's whole partition: a build's generated core index, its own `composeApp`, its
  demo-composition probe and the one directory holding `apps/`. All four are parameters of `runCli`
  with defaults an instance can take, so this repository's `backend/src/cli.ts` supplies four of them
  and a scaffolded instance's supplies one and is five lines.

  **`@endora-commerce/cli`** writes `backend/src/cli.ts` — six lines, `kind: 'wiring'` — and the
  `omitted.push` block is deleted rather than reworded, because an omission whose reason has been
  discharged must not survive as prose. The instance's manifests gain `cli` (the generic pass-through:
  any installed module's declared command is addressable with no file in the tree edited) and, derived
  from the resolved module set rather than written, `admin:create` when `admin_users` is installed.
  `nextSteps()` gains the administrator step after `module:install --all` and the demo step its own
  docstring has claimed was there since D-216.

  **No `demo:seed` or `demo:reset` script is written**, and G2's T2-D asked for both. D-216 is the
  owner's and is more specific than the task: _"a client scaffolding an instance for their own trading
  receives no demo artefact in a tree they own: no composition, **no script**, no example and no
  placeholder"_ — and it names where the capability does belong, which is the next-steps block.
  `pnpm run cli demo seed` reaches both verbs, so nothing is unavailable.

  Proved end to end rather than at plan level. On a scaffolded instance installed from tarballs into
  `os.tmpdir()`, with no checkout of this repository anywhere and no symlink back:
  `pnpm run cli --list` enumerates the six commands its installed modules declare plus the two host
  demo verbs, `pnpm run admin:create` exits 0, and the row lands in `admin_users` with an argon2id
  hash, `status=active` and a `platform_admin` role holding `["*"]`. **A15 is added to the instance
  acceptance criterion and is green** — `POST /api/v1/auth/admin/login` answers 200 with the admin
  session cookie set. It needed this change _and_ `fix/instance-500-pipeline`, which landed the same
  day, and it is the only assertion that measures their conjunction. Re-measured once more after
  feature 121 merged, the criterion reads `pass=11 fail=0 unmeasured=4 of 15` — no red at all. A15
  also corrects a premise
  three documents carry: the route is `/api/v1/auth/admin/login`, and `/api/v1/admin/auth/login`,
  which `research.md` §4.3/§4.4 and A4's own reason all name, is registered by nothing.

  Wiring cost, re-measured rather than computed from a delta: **237** lines over 12 files on the
  plan without the admin member, and **248 over 13 files on the created tree** with it, against
  R1.4's bound of 250 — two lines of headroom left.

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

- def780b: A contribution to a registry that was never registered is dropped.

  A module resolving a container name that **its own manifest declares as a `contributes-to`
  edge** now receives an inert sink when nothing in the composition registers that name,
  instead of an `AwilixResolutionError`. Every method on the sink is a no-op returning
  `undefined`. New host-internal exports on `kernel/contribution-sinks.ts`:
  `provideDeclaredContributions`, `isDeclaredContribution`, `DROPPED_CONTRIBUTION_SINK` and
  the `DeclaredContribution` type; `installGatingGraph` and `provideDefaultGatingManifests`
  supply the declaration set, so a consumer that already establishes manifests wires nothing.

  Why a consumer cares: a module's `dependencies` guarantee the owner is installed, and
  `nonBindingDependencies` deliberately withdraws that guarantee — which is the whole reason
  `contributes-to` exists, since declaring the dependency would make an optional module
  undeactivatable for as long as a non-deactivatable one is present. An instance that installs
  a contributor without the owner is therefore a supported state, and until now the eager read
  in the contributor's boot hook exited the process before it served a request. A contributor
  needs no change and learns nothing: it pushes without knowing whether the registry is here.

  It is deliberately narrow, and the narrowness is the whole safety argument. The drop is not
  "an unregistered name resolves to something" — that would turn every typo and every missing
  dependency into a silent `undefined`. It fires only when the reading module's own manifest
  declares that exact name as `contributes-to`, nothing in the composition registers it, and a
  manifest set has been supplied at all. A process that established no manifests keeps the
  previous behaviour.

  The bound, stated rather than discovered: this covers `contributes-to` and not
  `degrades-without`. A contribution is a push, so nothing observes the result and dropping it
  is the declared outcome. A `degrades-without` read is a pull whose declaration promises a
  _degrade_ — a different branch, not a silent no-op — and answering `undefined` from a
  registry's `get` is indistinguishable from "no entry for this code", which is a fail-open.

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

- 30430d1: `composeApp` establishes the system-default sales channel itself, so an instance stops answering
  `500 INTERNAL` to every request.

  Every request on a scaffolded instance answered `500 INTERNAL` with **nothing logged** —
  `/api/v1/_openapi.json` included, a route that touches no module and no database. The underlying
  error was `NoSystemDefaultChannel`, thrown by `SalesChannelResolverService.getSystemDefault()`
  inside the global `onRequest` hook `registerSalesChannelResolverMiddleware` installs. That hook
  runs for every `/api/v1/*` path except `/api/v1/_health`, which is why the health route was the
  only one answering anything else.

  The boot-time default-channel reconciliation stood in the **reference deployment's** contribution
  callback, not in `composeApp`. An instance supplies no contribution callback
  (`contracts/instance-repository.md` R2.4), so it never ran, and the `sales_channels` table of a
  freshly migrated instance stayed empty. `composeApp` now runs `DefaultChannelReconciler` itself,
  before `composeModules`, so every root that mounts the resolver also guarantees the row the
  resolver falls back to. A deployment that ran its own is unaffected: the reconciler is idempotent
  and answers `no_change` when the flag is already held.

  **A 5xx `HttpError` is now logged.** `registerErrorEnvelope`'s `HttpError` branch returned before
  the `request.log.error` at the bottom of the handler, so a server fault raised as an `HttpError`
  — `NoSystemDefaultChannel`, and every `HttpError(500, …)` a module throws — answered in complete
  silence. Faults with `statusCode >= 500` now emit one `error`-level line carrying the error, the
  status and the code; 4xx stays silent, because that is the client saying something wrong and its
  own envelope already says what. Consumers filtering their logs at `error` will see lines they did
  not see before, and each one is a fault that was already happening.

- 97f9233: No published surface changes. The changeset records that
  `check:port-dependencies` gained a third composition's question
  (`instance-unsupplied`): a container name a module reads that no module
  registers, no kernel source supplies, and `composeApp` does not register
  either. It lands at zero.
- ee80d6b: `overlay/index.ts`' header no longer says the divergence renderer stays beside the two
  committed renderings it produces. It moved to `@endora-commerce/cli` with the derivation that
  feeds it: the report has a second host — a client's instance renders one over its own `apps/`
  tree — and a build-time renderer has no runtime reader that would justify a package every
  instance loads at boot carrying it. No exported value or type changes.
- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [c1d281f]
- Updated dependencies [52c2bfd]
  - @endora-commerce/contracts@0.9.0

## 0.8.0

### Minor Changes

- eb01958: Every URL `assets_library` produces is absolute, and the module resolves the public API
  origin itself (owner ruling **D-223**).

  **What an upgrader sees.** `AssetDetail.url`, `AssetSummary.url`,
  `getAssetUrlResponse.url`, a CMS embed's `url` and a product feed's image URL all carry an
  origin now. On a deployment that never set `assets.local.public_url_base` — the shipped
  default, blank — the same asset used to answer `/assets/file/<id>`:

  ```diff
  -{ "url": "/assets/file/2b1c…" }
  +{ "url": "https://api.example.com/assets/file/2b1c…" }
  ```

  Nothing breaks on the day this lands: both frontend helpers (`toAbsoluteAssetUrl` in the
  storefront and in `@endora-commerce/admin-kit`) pass an absolute URL through untouched, and
  `absolutizeMediaUrl` in `@endora-commerce/cms-components` does the same. What does change is
  any consumer that **compares** or **stores** the string — a test asserting
  `'/assets/file/…'`, a cache key, a stored HTML body diffed against a fresh render. It is a
  `major` for that reason and not because a signature moved.

  **The precedence, which an operator may rely on.** A configured base still wins:
  `assets.local.public_url_base`, `assets.s3.public_base_url` and `assets.gcs.public_base_url`
  are unchanged in meaning. Blank now means _this deployment's public API origin_ for
  local-FS, and still means _the bucket's own origin_ for S3 and GCS — pointing a bucket
  object at the API host would name a host that does not serve those bytes. A configured base
  written as a path (`/media`) is rebased onto the API origin rather than left relative.

  **Two required options** — a module composed by the kernel gets them from
  `registerModule`, so this is only a break for a caller constructing the module by hand:
  `assetsLibraryModule({ publicApiBaseUrl })` and `new AdapterRegistry({ publicApiBaseUrl })`,
  plus `publicApiBaseUrl` on each adapter's own options. Required rather than optional
  deliberately: an omitted origin is not a failure, it is a host-relative URL inside an
  e-mail, a push payload and a partner's feed.

  `legacyAssetResolver` (the `storage_backend='legacy'` resolver) is now the factory
  `createLegacyAssetResolver(publicApiBaseUrl)`. It still serves a stored absolute URL
  verbatim; a stored host-relative one is rebased.

  **`@endora-commerce/platform`**: `absolutizePublicUrl` is no longer exported from
  `@endora-commerce/platform/composition`. It existed for the two composition-root sites that
  rebased an asset URL, and those are gone — a consumer that rebases a URL the module already
  made absolute is a consumer that can disagree with it. The declaration is untouched in
  `kernel/public-api-base-url.ts` and returns to the barrel the day an application needs one.
  `./composition` is a host-internal subpath, so no module could name it.

- a6a9d30: `composeApp` is the platform's, and it takes a deployment's contributions as a callback.

  `@endora-commerce/platform/composition` gains `composeApp`, `ComposeAppOptions`,
  `ComposeAppHandle` and `ComposedAppContext`. It performs the whole assembly a deployment used
  to write out — refuse a boot with no `PUBLIC_API_BASE_URL`, open the ORM, build the container,
  register the host values, load module presence, compose the settings and sales-channel kernels,
  run `composeModules` once, open the contribution window once, install the request-scope hook,
  reconcile the settings manifests, run the boot phase once, assemble the error envelope — and
  returns a handle you pass straight to `buildServer`.

  Everything a deployment cannot share reaches it through options, and every one of them is
  optional:

  ```ts
  const composition = await composeApp({ deploymentRoot });
  ```

  is a complete composition of whatever module packages are installed. Supply
  `composition.modules` / `composition.manifests` / `composition.orm` when your build has
  compiled-in modules and committed registries, `contribute` for values only your deployment can
  supply, `values` for host names no module defaults, `buildTenantContext` for the actor mapping,
  `plugins` / `scopedPlugins` for route plugins on either side of the request scope, and
  `decorationOrder` / `declaredOmissions` for what your deployment's `divergence.ts` declares.
  Omitting `composition` entirely means "no compiled-in half", which is what an instance is: its
  modules, entities and migrations are the packages it installed.

  `contribute` runs **after** the twenty contributions the platform makes itself, so a deployment
  can still overwrite one; it runs inside the single contribution window (D-45, issue #52), so a
  contribution made after the boot phase has started still throws `ContributionWindowClosedError`.

  `AppComposition` and `AppOrmLifecycle` are exported from the module but deliberately not from
  the barrel: a caller builds those object literals without naming either type.

  `endora new instance` renders `composeApp({ deploymentRoot })` in the backend member's
  `index.ts` and `worker.ts`, with `deploymentRoot` derived from the entry point's own location —
  and renders no contribute callback, because a client's tree holds no composition root.

- 016524f: Retire the two module-package **value** imports the production composition root
  still held.

  `backend/src/composition.ts` names a module package 23 times over 21 packages.
  Nineteen of those packages are reached type-only; two were reached by value, and
  a value import does not retire by moving a type. That matters because
  `specs/110-instance-repository/` T118 moves this root's contribution wiring, ORM
  boot, request-scope hook, error-envelope options and tenant-context resolution
  into `@endora-commerce/platform`, **where a platform file may not import a
  module** (D-52, D-53). Each of the two needed a seam of its own, and they did not
  want the same one.

  **`@endora-commerce/mod-auth` — a port.** `promoteAdminActor` is no longer
  exported from `./backend`. The implementation has not moved and must not: `auth`
  reads it itself from `require-admin.ts`, and promotion is about `request.actor`
  and `request.adminActor`, two decorations this module's plugin applies. It is
  registered instead under the container name `promoteAdminActor`, which is the
  step the old export's own doc block and
  `test/contract/kernel/harness-parity.test.ts` both recorded as open — _"actor
  promotion published as a port, resolved from the container"_.

  ```diff
  -import { promoteAdminActor } from '@endora-commerce/mod-auth/backend';
  -promoteAdminActor(request);
  +import type { AdminActorPromotion } from '@endora-commerce/platform/kernel/ports/require-admin.js';
  +// resolved from the container, never captured — the gate is transient
  +const promote = container.cradle.promoteAdminActor as AdminActorPromotion;
  +promote(request);
  ```

  The module gains two things. The port, above. And **the actor types**, published
  as `Actor`, `ActorAnonymous`, `ActorCustomer`, `ActorAdmin` and `ActorApiKey`,
  because retiring the value import took something nobody had noticed it was
  carrying: `plugin.ts` holds a `declare module 'fastify'` block adding `actor` and
  `adminActor` to `FastifyRequest`, an ambient augmentation reaches a consumer only
  if the declaring file is in that consumer's program, and the value import was the
  only thing putting it there. Thirty reads of `request.actor` stopped compiling
  the moment it went. A consumer that reads `request.actor` now writes a
  **type-only** import from `./backend` and the augmentation travels with it.

  **`@endora-commerce/mod-i18n` — a relocation, and a port was structurally
  unavailable.** `buildErrorTranslationTargets`, `describeErrorCodeCollisions` and
  their five shapes are gone from `./backend`; they are
  `@endora-commerce/platform`'s now, at `kernel/i18n/error-translation.ts`, beside
  `request-language.ts` — the producer of the other `ErrorEnvelopeOptions` member a
  composition root injects.

  ```diff
  -import { buildErrorTranslationTargets } from '@endora-commerce/mod-i18n/backend';
  +// the platform's; no published subpath carries it, and no module calls it
  ```

  The line it moved across is _the routing is derived from manifests, the
  translation is a service_. `I18nService.translate` — what the envelope's
  `translateErrorMessage` closure calls — stays here and is unchanged. The
  derivation translated nothing: it read `manifest.errorCodes` off the resolved
  manifest set, which is a composition-root input, and it had **no consumer inside
  this package at all** — the barrel re-exported it and nothing here called it,
  which is T040b's criterion 8, the test `absolutizePublicUrl` moved out of `email`
  under. A port was not a design choice rejected on taste: the production root
  calls this _before_ `composeModules`, so there is no container to resolve one
  from, and moving the call after composition would move the collision warning with
  it — a diagnostic logged where it is so that an operator reads it before the
  first request that renders wrong.

  The aggregate return type is renamed `ErrorTranslationRouting`.
  `http/error-envelope.ts` declares an `ErrorTranslationTargets` of its own — the
  record this one's `targets` member is assigned to — and two types of one name in
  one package, one being the input to the other's consumer, is a confusion with a
  real cost. Nothing outside the package named the aggregate.

  **`@endora-commerce/platform`** gains both targets and publishes neither on a
  barrel: no module calls the derivation and no module resolves the promotion port,
  so `specs/080-f4-real-scope/contracts/host-package.md` §1.3 classifies both
  _unreached_, and putting a host-only name into the module-facing contract is what
  that classification exists to prevent. `AdminActorPromotion` sits in
  `kernel/ports/require-admin.ts` beside `RequireAdminFactory` and
  `RequireCustomerGuard`, which is where a Fastify-shaped port type lives —
  `@endora-commerce/contracts` declares no dependency on Fastify.

  Behaviour is unchanged. `composition.ts` computes the same map at the same point
  in the boot, logs the same collision warning, and promotes the same actor in the
  same closure; the existing composition, error-envelope and harness-parity tests
  are the assertion and none of them moved.

- fb2659a: `DemoComposition` gains an optional **foundation** phase: `applyFoundation()` runs before the
  first module's `seed`, and `withdrawFoundation()` after the last module's `reset`.

  ```ts
  const composition: DemoComposition = {
    applyFoundation: async () => ({ applied: ['the shop’s sales channels'], skipped: [] }),
    apply: async () => ({ applied: ['products joined to the channel'], skipped: [] }),
    withdraw: async () => ({ applied: ['products joined to the channel'], skipped: [] }),
    withdrawFoundation: async () => ({ applied: ['the shop’s sales channels'], skipped: [] }),
  };
  ```

  **Both methods are optional and a composition that declares neither is unchanged**, including
  the shape of the report `formatDemoReport` produces — so no caller has to do anything.

  Reach for it only for a row a module's own demo body **reads** and no module may own. The single
  after-the-modules position `apply` occupies is right for wiring, which needs both sides to
  exist, and wrong for a precondition: a module whose body enumerates sales channels and places a
  warehouse against each cannot see a channel the composition creates afterwards, and loses the
  assignment with nothing failing. A step placed in the foundation to avoid thinking about
  ordering is a step that will read an empty table.

  The withdrawal's position is forced rather than symmetric for its own sake. Taking the
  foundation away _before_ the modules' own `reset` deletes rows those modules' rows reference and
  removes them through the database's cascade instead of through the module that owns them.

  `DemoCompositionResult` also gains an optional `credentials`, merged into `DemoRunResult.
credentials` and printed by `formatDemoReport` alongside the modules' own. A composition creates
  accounts a module cannot — a tenant-scoped buyer whose `organization_id` is `NOT NULL` is
  created by the composition and by nothing else — and until now nothing could print its sign-in.

  `SEED_SCOPE_REASON` is **removed** from `@endora-commerce/platform/composition`. It was the scope
  reason of a legacy developer seed script; use `DEMO_SEED_SCOPE_REASON` or
  `DEMO_RESET_SCOPE_REASON`, which name the two commands that exist.

- 7e80824: The demo runner now resolves `demo.package`, the escape hatch a module takes when its demo data
  would be too heavy to ship in the module itself.

  Declaring the field used to record an intent and change nothing. It now answers three ways, and
  the second and third are deliberately not the same answer:

  |                               |                                                                                        |
  | ----------------------------- | -------------------------------------------------------------------------------------- |
  | resolvable, loads             | the module's demo data is the package's                                                |
  | **not resolvable**            | reported by name as _not installed_; the module contributes nothing; the run continues |
  | resolvable, **fails to load** | a failure, reported as one, naming the module                                          |

  The probe happens **before** the import and by a different mechanism — `require.resolve`, which
  answers without evaluating — so a demo package that is installed and broken cannot be reported as
  an absent one. A single `try { await import(name) } catch { … }` around both would collapse those
  two rows into one and continue quietly on a package that is there and does not work.

  **A demo package exports `demo`**: an object with a `summary` string and `seed` and `reset`
  functions. When it loads it replaces the module's declared `summary`, `seed` and `reset` — it has
  to, because the module's own sources may not name the package, so a declared body could not reach
  the data. `after` is not read from the package: ordering is decided from the declarations before
  anything is loaded. A package that loads and carries no such export is a `DemoPackageShapeError`
  naming the field to fix, rather than a `TypeError` from the first call.

  New exports: `createDemoPackageResolver`, `demoBodyFromPackage`, `DemoPackageShapeError`,
  `DemoPackageResolver`, `DemoPackageSkip`, `DemoRunSkip`.

  `RunDemoInput` gains an optional `demoPackages`. It defaults to Node's own resolution from
  `process.cwd()`, which for `endora demo seed` is the instance root — never the platform's own
  `node_modules`, where a client's demo package is not and must not be. Pass your own if you run
  from somewhere else.

  `DemoRunResult.skipped` widens from `DemoPlanSkip[]` to `DemoRunSkip[]`, which adds one member
  carrying `reason: 'demo-package-not-installed'` and the package's name. `formatDemoReport` prints
  the two reasons apart, because they ask an operator for different things: switch a module on, or
  install a package.

- e1748da: `@endora-commerce/platform/overlay` gains four functions that take the deployment root as a
  parameter: `selectedDeployment`, `overlayModulesRootFor`, `deploymentsOnDisk` and
  `activeOverlayModulesRoot`.

  The deployment root is the directory that holds `apps/`. It is now **supplied** rather than
  derived: nothing under `packages/platform/` works it out from its own `import.meta.url`, because
  in an instance the platform came out of `node_modules` and `apps/` is a sibling of the backend
  member, so any root the package could derive names a directory holding no deployment at all.

  ```diff
  -// The application computed all four itself, from one `import.meta.url`.
  -const root = activeOverlayModulesRoot(process.env);
  +import { activeOverlayModulesRoot } from '@endora-commerce/platform/overlay';
  +
  +// One expression the application still owns, handed in.
  +const deploymentRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  +const root = activeOverlayModulesRoot(deploymentRoot, process.env);
  ```

  `selectedDeployment(env)` reads `DEPLOYMENT` and names no path, so its signature is unchanged.
  The other three take the root **first**, before their existing arguments.

  `./overlay` is host-internal (D-160.14): declared by the `exports` map, carried by no published
  barrel, and named by no module. A module reaching for it is a `host-internal-subpath` finding.

- fd7db00: Added the environment-input declaration, and the four-tier input resolution every
  scaffolding command now shares.

  **`@endora-commerce/contracts`** publishes the shape:
  `EnvironmentInput`, `EnvironmentInputSchema`, `EnvironmentInputsSchema`,
  `EnvironmentConsumer` / `ENVIRONMENT_CONSUMERS`, `EnvironmentRequirement`,
  `EnvironmentInputOwner`, `LocalizedSentence`, and three predicates —
  `isReadByAnyOf`, `scopeToMembers` and `isRequiredGiven`. One entry per environment
  variable a running platform reads: what it configures, in both shipped languages;
  whether it is `required`, `requiredWhen` another input holds a value, or `optional`
  with a sentence saying **what is lost**; whether it is a secret; whether a command
  may generate it; who owns it; and which trees read it.

  There is deliberately **no `default` field**. A declaration that could carry one
  would become another home for an invented value, which is what the provenance line
  below exists to make impossible.

  **`@endora-commerce/platform`** declares the 21 inputs the host and the platform
  read, on a new `./env` subpath:

  ```ts
  import { PLATFORM_ENVIRONMENT_INPUTS } from '@endora-commerce/platform/env';
  ```

  The subpath is host-internal — declared, resolvable by a CLI and by the host, and
  nameable by no module. A module declares its **own** inputs in its manifest, and the
  shape it does so in is `@endora-commerce/contracts`'.

  **`@endora-commerce/cli`** resolves those inputs, in one fixed order that is not
  configurable: an explicit `--<input>` flag, then a `.env` already placed in the
  target directory, then an interactive prompt, then a refusal. `endora new
storefront` takes it first, and writes the answers into the copy's own `.env`.

  Three properties are contract rather than behaviour:
  - **the tool invents no value.** Every run prints one provenance line —
    `[inputs] resolved: total=5 flags=5 env-file=0 prompted=0 generated=0 defaulted=0`
    — whose `defaulted` count is the _residue_ of the four tiers rather than a counter
    nothing increments, so a value from outside them shows up in the arithmetic
    instead of disappearing;
  - **no command blocks on a question nobody can answer.** A prompt is issued only
    when stdin and stdout are both TTYs, `--non-interactive` and `--dry-run` are
    absent and no CI marker is set. Otherwise a missing required input is exit `1`
    naming **every** missing input and the flag that supplies each, in one refusal;
  - **the one class of value a command may generate is a cryptographic secret** whose
    declaration marks it `generable` — written into the target's `.env` where the
    operator can read it, named in the provenance line, and printed nowhere.

  **If you call `runNewStorefront` directly**, it now resolves inputs and will refuse
  a run that has none and cannot ask:

  ```diff
  -await runNewStorefront({ dir: target, cwd });
  +await runNewStorefront({
  +  dir: target,
  +  cwd,
  +  inputs: { NEXT_PUBLIC_API_BASE_URL: 'https://api.example.com', /* … */ },
  +});
  ```

  `MissingInputsError` is the refusal; `DeclarationLoadError` is a tree whose
  declaration could not be read, which is exit `2` rather than `1`. A target
  directory holding nothing but a `.env` is now accepted, which is what makes the
  second tier reachable for that command.

- 6521134: Make a scaffolded instance able to migrate, compose and install its own module set.

  **`@endora-commerce/cli`.** `endora new instance` wrote every root script as
  `pnpm --filter backend run <x>` while the member it delegates to is named
  `<name>-backend`: pnpm matched no project, printed `No projects matched the
filters` and exited **0**, so `migrate`, `build`, `start`, `dev` and the five
  `module:*` scripts were silent no-ops. They are now `pnpm -C backend run <x>`,
  which names the directory `pnpm-workspace.yaml` declares and exits 1 when the
  directory or the script is missing. The five generated `module:*` entry points
  now close the ORM and Redis handles they open and exit — they previously printed
  their answer and hung forever — and run inside a system scope, as the host's own
  scripts do. The next-steps block and the generated README now name
  `pnpm run build` and `pnpm run module:install --all`, the two steps a client
  needs and was not told about.

  **`@endora-commerce/platform`.**
  - `configuredEntitiesFrom` and `discoverConfiguredMigrations` now merge the
    platform's **own** six entity classes and twelve migrations, published as
    `PLATFORM_ENTITIES` and `PLATFORM_MIGRATION_ENTRIES` on `./db`. A host that
    already names them — this repository's generated registries do — is unchanged:
    the merge is an identity de-duplication over the same objects. An instance
    supplies `coreEntities: []` and `coreEntries: []` and previously therefore ran
    none of the platform's own schema.
  - `resolveManifestEntries` and `composeApp`'s default composition now contribute
    `_lifecycle`, whose sources are this package's. An instance ships no generated
    manifest index, so it composed `_lifecycle` nowhere and its boot refused with
    `not-shipped: _lifecycle`.
  - `composeApp` now contributes a default `lifecycleManifestRegistry`. Both
    composition roots in the Endora repository override it; an instance supplies
    no contribute callback, so the name resolved to nothing and the boot died in
    `_i18n`'s bundle reconcile.
  - `module:install` accepts **`--all`**: every registered module that is not
    already installed, in the dependency order `ModuleDepGraph` computes. An
    instance's modules are installed packages, whose `module_registrations` rows no
    boot writes, and the single-module command refuses on unmet dependencies —
    so there was no performable way to install a scaffolded set.
  - `PackageSchemaContribution` gains a required `dependencies` field, read from
    the package's own manifest. `configuredMigrationsFrom` used to fall back to
    `[]` for any module id the host's committed index did not carry; in an
    instance that is every module, so the per-module migration order degenerated to
    the tie-break. Construct one and you must now supply the field.
  - `CORE_MODULE_ID` is declared in `./db`'s `platform-schema.ts` and re-exported
    from its previous home unchanged.

- 74a4797: **`@endora-commerce/platform/lifecycle` gains the divergence declaration's shape rule, and only that half** (D115-3; `specs/115-lifecycle-container-move/contracts/operator-half.md` §4).

  New on the `./lifecycle` barrel: `parseDivergenceDeclaration(value, path)` and `emptyDivergenceDeclaration()`. Between them they answer _"is this a declaration, and what does an absent one say"_ — pure over `DeploymentDivergenceDeclarationSchema`, with `path` a caller-supplied string that appears in a refusal and is never composed, resolved or read. Measured on the moved code: zero reads of `DEPLOYMENT`, zero `process.env`, zero `import.meta`, zero Node builtins, zero path composition and zero disk; its only import is `@endora-commerce/contracts`.

  **The locator did not come with them, and that is the point rather than a tidy-up.** `divergencePathFor`, `declarationPathFor` and `loadDivergenceDeclaration` compose and read a path in the deployment tree, which belongs to the tree that owns `apps/`. They stay in the application, at `backend/src/overlay/divergence-loader.ts`, and `loadDivergenceDeclaration(env, root)` now takes the application source root as a parameter instead of deriving it from its own location — so the answer survives the file moving, and the application has one `import.meta.url` root derivation rather than two byte-identical ones.

  The reason is a measured defect and not a preference. That derivation was one `dirname` too high once: it composed `backend/apps/<d>/divergence.ts`, `existsSync` said no, and every deployment read as declaring nothing — with nothing able to see it, because an absent file and an empty declaration are deliberately the same answer. Three `dirname`s from `packages/platform/src/lifecycle/services/` give `packages/platform/src`, so moving the loader here would reproduce that state exactly, in the one mechanism where a wrong answer is silent.

  **Nothing became public API and nothing is removed.** `PUBLISHED_SUBPATHS` stays at five; `./lifecycle` remains host-internal, so a module naming either symbol is still a `host-internal-subpath` finding. The platform's own consumption is unchanged: `composeApp` has always received the parsed declaration as a field of `ComposeModulesOptions` and has never called the loader.

- 9a5d4d2: **`@endora-commerce/platform/lifecycle` gains the manifest-registry derivation, and takes its input as a parameter** (D115-2; `specs/115-lifecycle-container-move/contracts/operator-half.md` §3).

  New on the `./lifecycle` barrel: `coreManifestEntries(discovered)`, `resolveManifestEntries(sources)`, `ManifestPathMissingError`, and the types `DiscoveredManifestEntry`, `RegisteredManifestEntry`, `ManifestSources`, `OverlayModuleFound`, `PackageModuleFound`. Together they are the whole of _"which modules exist, where does each one live, and did two of them claim one id"_: the core entries, the `origin` field and its three construction sites, the `manifestPath` refusal, the collision assembly and the three-way merge of core ∪ overlay ∪ installed packages.

  **The generated manifest index is supplied to the platform, never reached by it.** That artefact is a fact about one repository's tree — bare core under every value of `DEPLOYMENT`, host-owned — so the platform declares the shape and the host passes the array. An instance binds three suppliers against its own answers in about twenty lines; nothing in the package names a generated file, a deployment root or a `node_modules` path.

  The module-id collision rule moves with the merge, from the application to `lifecycle/services/module-id-claims.ts`: `assertNoModuleIdCollisions`, `moduleIdCollisions`, `ModuleIdCollisionError` and the `ModuleIdClaim` / `ModuleIdCollision` types are now published on the same barrel. It is pure — no disk, no environment, no layout — and the assembly that calls it is the three-way merge, which a platform file cannot make while the rule sits in a file the platform may not name.

  **Nothing became public API and nothing is removed.** `PUBLISHED_SUBPATHS` stays at five; `./lifecycle` remains host-internal, so a module naming any of these symbols is still a `host-internal-subpath` finding.

- a655909: **`@endora-commerce/platform/lifecycle` gains the five `module:*` command bodies and the seam they take** (D115-1, D115-6, D115-7; `specs/115-lifecycle-container-move/contracts/operator-half.md` §2 and §2.1).

  New on the `./lifecycle` barrel: `runInstallCommand`, `runUninstallCommand`, `runEnableCommand`, `runDisableCommand`, `runStatusCommand` — each `(argv, rt) => Promise<number>` — and the `OperatorRuntime` and `OperatorResources` interfaces they take. Together they are the whole of what an operator's terminal does to a platform: the argv grammar, the exit-code table of `specs/018-module-lifecycle/contracts/cli-commands.md` §C-1, the orchestrator wiring, `mapError`, and every sentence a `module:install`, `module:uninstall`, `module:enable`, `module:disable` or `module:status` prints. All 827 lines of it used to sit in `backend/src`, which under D-207 a client instance never receives, so an instance that installed the platform got the orchestrator and none of the ways to drive it.

  **`OperatorRuntime` carries no container, and that is the design rather than an omission.** It is the resource thunk below, the instance-resolved manifest entries, an optional migration-ownership reader, an optional `confirm` capability and two output functions. A command that cannot reach a composition cannot run one, so D-157.2/.4's failure — composition's own reconciler marking every shipped module `installed`, whereupon `module:install X` returns `already-installed` at exit 0 having applied no migration and run no install hook — is structurally unreachable rather than remembered.

  **The resources are opened on first use** (D115-6, R2.6). `OperatorResources` — the ORM handle, the `EntityManager` factory and the Redis connection — is what only the tree that installs the platform can build, and `resources: () => Promise<OperatorResources>` is a thunk that tree memoises. The caller cannot know whether an invocation needs a database without parsing argv, and argv belongs to the body, so the knowledge of which flags need a connection stays with the grammar. Three properties follow, each of them the rule rather than a side effect: §C-1's own step order, where steps 1–2 load the manifests and resolve the id and answer above step 3's lock; `module:install --dry-run` without a database; and **exit 64 for misuse on a machine whose database is not up**, which is the one refusal an operator meets before their instance works and which an eagerly awaited ORM handle turned into an unhandled rejection and exit 1 — a code §C-1's table does not contain. `orchestratorFor` is the one place the thunk is called, at the point in each body where an eager handle would have been read, so a resource failure surfaces exactly where it always did; no call site moved, and `status` still builds its orchestrator outside its `try`. The caller closes what it opened and an invocation that never called the thunk has nothing to close.

  **A destructive step asks the caller, not `process`** (D115-7, R2.7). `confirm?: (question: string) => Promise<boolean>` is how `uninstall` learns whether this run can obtain a confirmation; **absent means it cannot ask**, and `--hard` without `--force` is refused with exit 64. It replaces a `process.stdout.isTTY` read inside the command body. That read defeated both of R2.4's reasons — _testable without a process_, and _an instance may frame the output_ — exactly as writing to a process global would: a body test had to mutate a global to reach the branch, and a deploy script, a `systemd` unit or an admin action had its destructive-write policy decided by whether _its own_ stdout happened to be a terminal, which is a fact about the wrapper and not about the operator. It was also wrong on its own terms, testing stdout alone, so `docker run -t` or any CI configuration that allocates a terminal for coloured output read as interactive and took the branch that proceeds. No file under `packages/platform/` now reads `process.stdout.isTTY`, `process.stdin` or `process.env` to decide an operator question. **Nothing supplies `confirm` yet, deliberately**: whether a terminal is asked at all — §C-2 step 6's _"or a tty prompt confirming "yes" verbatim"_, which has never been implemented — is the owner's, drafted as `D-217`, and either answer is a change to the caller and to that branch rather than to this interface.

  **Nothing became public API and nothing is removed.** `PUBLISHED_SUBPATHS` stays at five; `./lifecycle` remains host-internal, so a module naming any of these symbols is still a `host-internal-subpath` finding. The bump is `minor` rather than `major` because every symbol here is new: `0.7.0` published no `OperatorRuntime`, so the shape D115-6 and D115-7 settle has no consumer to break. That is the whole reason they ride in this release rather than the next one. In this repository the five entry points at `backend/src/lifecycle/scripts/*.ts` keep their paths and their `backend/package.json` script names, and are now the memoised resource opener, the manifest resolution and the system scope — about twenty lines each, which is what an instance writes against its own configuration.

- 1beac89: Narrowed `@endora-commerce/platform/lifecycle` to the names its consumers import, which is
  what the last nine `_lifecycle` re-export shims stopped being able to hide.

  `backend/src/lifecycle/` held nine 20-line shims — `routes.admin.ts` and eight under
  `services/` — each spelling `export * from '../../../../packages/platform/dist/lifecycle/…'`.
  A relative path into this package's build output resolves in the monorepo and in no tree
  that installs the platform, so the application was not a consumer of the package it ships.
  112 reaches across 50 files in `backend/test/**` were the only thing still holding them
  open; they now name this subpath and the shims are deleted, which empties
  `backend/src/lifecycle/services/` entirely.

  That changes what decides the barrel's contents. A shim holds its target's **whole
  namespace**, so while one existed the barrel had to carry every name the file exported or
  the reach could not retire onto it. With none left, the only rule is the one
  `./composition` has had all along — _a name here is one a consumer outside the platform
  actually imports_ — and 28 names fell to it:

  ```diff
   export {
  -  registerApiInterceptorAdminRoutes,
     registerLifecycleAdminRoutes,
  -  registerModulePresenceRoutes,
  -  type ApiInterceptorAdminDeps,
  -  type LifecycleAdminDeps,
  -  type ModulePresenceAdminDeps,
   } from './routes.admin.js';
   export {
     LifecycleError,
     ModuleLifecycleOrchestrator,
  -  type DisableResult,
  -  type EnableResult,
  -  type InstallResult,
  -  type OrchestratorDeps,
  -  type UninstallResult,
   } from './services/orchestrator.js';
  ```

  and the same for `LOCK_TTL_SECONDS`, `LOCK_REFRESH_INTERVAL_MS`, `LifecycleLeaseHandle`,
  `orderModulesByDependencies`, `AcknowledgedPortEdge`, `PresencePredicate`, `ConsequenceRow`,
  `DeactivationOutcome`, `UnassignedShape`, `collectLifecycleParticipants`, `isLoadError`,
  `loadProjectManifests`, `resolveFromFile`, `DiscoverOptions`, `LoadedModuleEntry`,
  `NeededBy`, `ReducedDeploymentFinding` and `StaticRegistryEntry`. Each is still exported
  from its own file inside the package; what it no longer has is an address outside it.

  **If you named one of the 28**, you were naming a host-internal subpath no module may name
  at all — `check:platform-surface` reports that as `host-internal-subpath`. There is no
  replacement address, deliberately: this surface drives the platform's own presence axis,
  and a module that could name it could install, uninstall, enable or disable its siblings.

- 7fb0567: Narrowed `@endora-commerce/platform/lifecycle` by six names, and made it the address the
  generated composition and manifest index use for `_lifecycle`.

  The two generated artefacts named `_lifecycle`'s `backend.ts` and `manifest.ts` through
  `../../packages/platform/dist/lifecycle/…` — a relative path into this package's build
  output, which resolves in the monorepo and in no tree that installs the platform. So the
  artefact whose whole job is to register the modules a build ships could not register
  `_lifecycle` anywhere else. They now name this subpath, which is what it was added for.

  That made `backend.ts`, `manifest.ts`, `plugin.ts` and `services/module-origin.ts` reached
  by nothing relative, so the barrel's second rule applies to them alone — _a name here is
  one a consumer outside the platform actually imports_ — and six names fell to it:

  ```diff
  -export { registerModule, type LifecycleCradle } from './backend.js';
  -export {
  -  lifecycleModule,
  -  lifecycleModuleFromStaticEntries,
  -  type LifecycleModule,
  -  type LifecycleModuleDeps,
  -  type LifecycleModuleHandle,
  -} from './plugin.js';
  +export { registerModule } from './backend.js';
  +export { lifecycleModuleFromStaticEntries } from './plugin.js';
  ```

  `OriginatedManifestEntry` leaves `./lifecycle` on the same reasoning;
  `deploymentShippedEntries` and `ModuleIdClaimOrigin` stay.

  **If you named one of the six**, you were naming a host-internal subpath no module may
  name at all — `check:platform-surface` reports that as `host-internal-subpath`. There is
  no replacement address, deliberately: this surface drives the platform's own presence axis
  and a module that could name it could install, uninstall, enable or disable its siblings.

- 304f6d8: **`@endora-commerce/platform` gains a `./lifecycle` subpath, and it is not public API** (D115-4; `specs/115-lifecycle-container-move/contracts/operator-half.md` §5).

  It carries `_lifecycle`'s operator surface — the orchestrator and its `LifecycleError`, the lifecycle lock, the dependency and gating graphs, the deactivation ledger, the manifest loader, the static registry, the presence loader, the module origin helpers, the module's own `registerModule`, `manifest` and admin routes. The set is derived rather than curated: it is exactly the fourteen platform-lifecycle files the application reaches today by relative path into `packages/platform/dist/`, so every one of those reaches has an address to be written as instead.

  **Nothing became public API.** `./kernel`, `./http`, `./tenancy`, `./commands` and `./events` are unchanged, and `PUBLISHED_SUBPATHS` stays at five. `./lifecycle` joins `./composition` and `./migrations` as **host-internal**: declared by the `exports` map, so the host, its five `module:*` entry points and the test kit resolve it, and carried by no published barrel, so `check:platform-surface` reports a module naming it as `host-internal-subpath`. **No module may name it** — this surface drives the platform's presence axis, and a module that could name it could install, uninstall, enable or disable its siblings. A symbol graduates to a public barrel in the merge request that first gives it a module-package production consumer, and leaves this one in the same merge request.

  `@endora-commerce/cli` publishes `HOST_INTERNAL_SUBPATHS` from `lib/platform-surface.js`: the host-internal class as a record of subpath → the reason it is not public API. It was a literal inside one assertion, then a bare set duplicated across two test files with the reasons in the prose of one of them. **If you enumerate the host's subpaths**, read `HostPackage.declaredSubpaths` for what the manifest declares and this record for which of them are host-internal; the published five stay `PUBLISHED_SUBPATHS`. Nothing is removed and no signature changes.

- db1ec0b: A module can declare its demo data in `manifest.ts`, and the platform can run it.

  **`@endora-commerce/contracts`** gains one optional field on `ModuleManifest`,
  `demo`, plus `ModuleDemoManifest`, `ModuleDemoContext`, `DemoSeedResult`,
  `DemoResetResult`, `DemoEntityCount`, `DemoCredential`,
  `ModuleDemoManifestSchema` and `ModuleDemoDeclarationSchema`. Three states, and
  they are `docs`': an object — this module ships demo rows for its own tables;
  `false` — it has nothing to demonstrate, deliberately; **absent** — nobody has
  decided. Write the body behind a relative `await import()`, in `cliCommands`'
  shape, so a manifest every composing process loads does not pull a service graph
  with it:

  ```ts
  const demo: ModuleDemoManifest<ModuleContext> = {
    summary: 'A demo warehouse and stock for the seeded products.',
    seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
    reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
  };
  ```

  `defineModuleManifest` refuses a malformed one, and the two `demo.after` entries
  that cannot mean anything: the declaring module itself, and the same id twice.
  `after` is **advisory** — `permissions[].requires`' shape under D-175. It puts no
  module in `dependencies`, creates no lifecycle edge and changes no migration
  order, which is what lets `megamenu`'s demo order itself after `catalog`'s
  without declaring a dependency it does not have.

  **`@endora-commerce/platform`** gains `src/demo/` — the production guard
  (relocated from `backend/src/seeds/dev-seed-guard.ts`, which is now a re-export
  shim), the scope reasons, the plan, the runner and the report. It is reached by
  the host CLI and by nothing else; it is deliberately **not** on the
  `./composition` subpath, whose 27 symbols are D-160.14's ruled set.
  `sortComponentsTopologically` and `orderModulesByDependencies` join
  `stronglyConnectedComponents` on `lifecycle/services/dep-graph.ts`, so the demo
  order and the migration order are one walk rather than two that can disagree.

  Nothing else changes: no module declares demo data yet, `seed:dev` still runs,
  and no package gains a dependency.

- f7147b0: Removed the module licence tier: `ModuleLicenseTierSchema`, the `ModuleLicenseTier` type, the
  optional `license` field on a module manifest, and the required `license` field on
  `ModuleListItem`.

  It was reserved for edition-gating and was read by nothing. D-194 removed the tier
  meta-packages it existed for, and the field survived them: no gate consulted it, no route
  branched on it, the `/platform/modules` screen never rendered it, and `module:status` never
  printed a column for it. The only two references outside its own declaration were the
  orchestrator lines copying it from the manifest onto the list item — a value carried the
  length of the system so that nobody could look at it.

  **If you declared it in a manifest**, delete the line. A Zod object is non-strict, so a
  manifest that still declares one is not refused; the key is dropped on parse. There is no
  replacement, and there is no entitlement axis to move it to — the manifest's one presence
  declaration is `activation`, which is the operator's runtime control and was always a
  different question (Constitution XVII).

  ```diff
   export const manifest = defineModuleManifest({
     id: 'my_module',
     name: 'My Module',
     version: '1.0.0',
     dependencies: [],
  -  license: 'pro',
     activation: { settingCode: 'my_module.enabled', default: true },
   });
  ```

  **If you read `ModuleListItem.license`**, the field is gone from
  `GET /api/v1/admin/modules` and from `ModuleLifecycleOrchestrator.status()`. Nothing
  replaces it. A consumer that rendered it was rendering `null` for every module in this
  repository, no manifest having ever declared a tier.

  ```diff
  -import type { ModuleLicenseTier } from '@endora-commerce/contracts';
  -const tier: ModuleLicenseTier | null = item.license;
  ```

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

- ec09593: `./cli` — the host's side of a module-declared operator command.

  Everything a `<module id> <command name>` invocation decides with no process and no
  database is the platform's now (`specs/110-instance-repository/` T117, FR-013): the
  enumeration of every command the resolved manifest set declares, the two refusals a
  declaration can earn, the lookup, the `--list` and `--help` renderings, and the
  find-gate-invoke that decides presence from the module that **declared** the command,
  first and outside every `try`. A client's copy of that is a copy that diverges the first
  time we correct ours.

  **`./cli` is a new host-internal subpath.** Declared by the `exports` map and carried by
  no published barrel (D-160.14), so `node` and `tsc` resolve it for a host and a
  composition root while a module reaching it is answered `host-internal-subpath` by
  `check:platform-surface`. The reason is `./composition`'s own, one surface over: this is
  the code that decides which command runs and whether the module that declared it is
  present at all, so a module that could name it could enumerate its siblings' operator
  commands and invoke one. A module declares its commands in its own `manifest.ts` and
  receives a `ModuleContext`; that is the whole of the surface it is entitled to.

  ```ts
  import {
    collectModuleCommands,
    findModuleCommand,
    formatCommandList,
    helpFor,
    runModuleCommand,
    InvalidCommandDeclarationError,
    UnknownCommandError,
    type CommandDeclaringEntry,
    type DeclaredCommand,
    type RunModuleCommandOptions,
  } from '@endora-commerce/platform/cli';
  ```

  **Nothing is removed and no signature changes.** `runModuleCommand` still takes the
  resolved manifest entries and the composition's own `contextFor`, so a host that already
  holds a `ComposeAppHandle` passes exactly what it passed before. What a host still writes
  itself is the **process**: reading `process.argv`, composing, opening one system scope over
  the composed container, disposing it, and turning the answer into an exit code. That is
  this repository's `backend/src/cli.ts` and an instance's own, because every one of those
  is a fact about a deployment's entry point rather than about the platform.

  **It is not the `module:*` path and must not become one.** Those five operate _on_ the
  platform, compose nothing (D-157.2/.4), and keep their own entry points over
  `@endora-commerce/platform/lifecycle`'s `commands/<verb>.ts`.

  `@endora-commerce/cli` takes a patch: `HOST_INTERNAL_SUBPATHS` gains `cli` with the reason
  it is not public API, which is what makes the estate's checks and
  `published-surface.test.ts` answer for the new subpath in both directions.

- dcface9: Complete the host-internal `./composition` barrel, and give the demo-data layer
  `./demo`.

  Both are **host-internal** subpaths (D-160.14): they are declared by the
  `exports` map, so `node` and `tsc` resolve them for a composition root, a host
  CLI and a test kit — and they are not public API, so `check:platform-surface`
  answers a _module_ that names either one with `host-internal-subpath`.
  `PUBLISHED_SUBPATHS` is unchanged at five and no published barrel gains a name.

  **`@endora-commerce/platform`**

  `./composition` gains twelve names, every one of them a symbol
  `kernel/index.ts`' own header already enumerated as excluded — _"the composition
  machinery … and the errors they raise"_:

  ```ts
  import {
    registerErrorEnvelope, // http/error-envelope.ts
    parseTrustedProxy, // http/trusted-proxy.ts
    type TrustedProxy,
    ModuleCompositionError, // kernel/compose.ts
    type ModuleEntry,
    createModuleContext, // kernel/module-context.ts
    createModuleRegistrationSink,
    type ModuleRegistrationSink,
    AmbiguousDecorationError,
    ForeignDecorationError,
    PackageDecorationNotOfferedError,
    type AdminActorPromotion, // kernel/ports/require-admin.ts
    absolutizePublicUrl, // kernel/public-api-base-url.ts
  } from '@endora-commerce/platform/composition';
  ```

  `./http` carries `HttpError`, which is what a module _raises_, and not the
  registration that attaches the envelope to an app — a module owns no app to
  attach one to. `./kernel` carries `RequireAdminFactory` and
  `PublicApiBaseUrlNotConfiguredError`, which are what a module reads; the
  promotion hook and the absolutiser are what a root _supplies_.

  `./demo` is new. It carries `runDemo`, `unwrapDemoFailure`, `formatDemoReport`,
  `mustBeNonProduction`, `TEST_DATABASE_NAME_PATTERN`, `DEMO_SEED_SCOPE_REASON`,
  `DEMO_RESET_SCOPE_REASON` and the four types those name. `packages/platform/src/demo/`
  was the one platform directory with a barrel and **no subpath at all**, so its
  consumers reached `packages/platform/dist/demo/index.js` by relative path — a
  specifier that resolves in the monorepo and in no installed instance, which for
  this directory means a demo an instance cannot run.

  **The demo barrel exports eighteen fewer names than the directory declares**, and
  under `exports` that is not a removal: none of them was reachable from outside
  the package before, because there was no subpath. `planDemoRun`,
  `classifySeedTarget`, `createDemoPackageResolver`, `DemoRunFailedError`,
  `demoBodyFromPackage`, `DemoPackageShapeError` and the plan and run-result shapes
  stay internal until something asks for one by name. Adding a name back is not a
  breaking change.

  **`@endora-commerce/cli`**

  `HOST_INTERNAL_SUBPATHS` gains a `demo` member with its reason. The record is
  what `check:platform-surface` and `test/unit/kernel/published-surface.test.ts`
  both read, so a subpath cannot join the class without a written statement of who
  may name it and why.

- 40e6e96: `./db` — the ORM configuration, the migration ordering and the bootstrap, plus the
  platform's own twelve migrations on `./migrations`.

  Everything between a committed registry and an open `MikroORM` is the platform's now
  (`specs/110-instance-repository/` T116, FR-013): a client's schema is not a client's to
  edit, and the code that decides which entity classes the ORM registers and which
  migrations run at all was in the application it now composes.

  **`./db` is a new host-internal subpath.** Declared by the `exports` map and carried by no
  published barrel (D-160.14), so `node` and `tsc` resolve it for a host and
  `check:platform-surface` answers a module's reach into it with `host-internal-subpath`. It
  carries `PluralizingNamingStrategy` / `pluralize` / `toSnakeCase`; `orderMigrations`,
  `historicalBaselineOrder`, `findModuleCycles`, `BASELINE_THROUGH`, `MigrationOrderError`
  and the ordering types; `configuredEntitiesFrom`; `configuredMigrationsFrom`,
  `migrationOwnershipOf`, `committedMigrationOwnership`, `committedModuleDependencies`,
  `discoverConfiguredMigrations` and `CORE_MODULE_ID`; `mikroOrmConfigFrom`;
  `createOrmBootstrap`; and `runMigrationCommand`.

  **Nothing on it reads a generated artefact.** The committed migration registry, the
  committed entity registry and the generated manifest index are facts about one
  repository's tree, so they arrive as parameters. For a host that used to call the
  application's own functions, the calls are:

  ```ts
  // before — the application's src/db/, which imported the registries itself
  const migrations = await configuredMigrations();
  const ownership = coreMigrationOwnership();
  const graph = coreModuleDependencies();
  const entities = await configuredEntities();
  const config = await mikroOrmConfig();

  // after — the same computations, over registries the host supplies
  import {
    committedMigrationOwnership,
    committedModuleDependencies,
    configuredEntitiesFrom,
    createOrmBootstrap,
    discoverConfiguredMigrations,
    mikroOrmConfigFrom,
  } from '@endora-commerce/platform/db';

  const sources = { coreEntries: MIGRATION_REGISTRY, manifests: DISCOVERED_MANIFESTS };
  const migrations = await discoverConfiguredMigrations(sources);
  const ownership = committedMigrationOwnership(sources);
  const graph = committedModuleDependencies(DISCOVERED_MANIFESTS);
  const entities = await configuredEntitiesFrom({ coreEntities: ALL_ENTITIES });
  const config = mikroOrmConfigFrom({ entities, migrations });
  const { initOrm, getOrm, closeOrm } = createOrmBootstrap(async () => config);
  ```

  `configuredMigrationsFrom` and `migrationOwnershipOf` keep their names and signatures.

  **`./migrations` now publishes the twelve core migration classes** beside
  `BASELINE_MIGRATIONS`. They moved unchanged — no rename, no consolidation, no re-stamping
  (R7.5) — because `mikro_orm_migrations` persists the class name, so a rename would make
  every migrated database see the migration as pending. There is no `migrations` array on
  that subpath, unlike a module package's: nothing discovers the platform, and an array here
  would be a claim nothing reads.

  **Two removals from `./lifecycle`.** `moduleDependencyCycles`,
  `sortComponentsTopologically` and `stronglyConnectedComponents` left it, and so did the
  `MigrationOwnership` type: their one consumer outside the platform was the ordering code,
  which is inside it now. A consumer that named them there takes the graph walk from
  `ModuleDepGraph` and `MigrationOwnership` from `./db`.

  **`@mikro-orm/migrations` is a new peer dependency**, on the same reasoning as
  `@mikro-orm/core`: the configuration registers the `Migrator` extension and the twelve
  migrations extend `Migration`, and a second copy of the package is a second `Migration`
  base class.

  The `@endora-commerce/cli` bump is `lib/platform-surface`'s `HOST_INTERNAL_SUBPATHS`
  gaining its `db` entry, with the reason that entry is required to carry.

- d321c67: The platform's own unit tests move into this package, beside the sources they cover
  (`specs/110-instance-repository/`, T119a) — fifty files under `packages/platform/src/**/*.test.ts`,
  run by the package's new `test` script.

  **What changes for a consumer: six names leave the host-internal `./lifecycle` subpath.**
  `acquireLifecycleLock`, `LifecycleLockError`, `LedgerInput`, `DiscoveredManifestEntry`,
  `OverlayModuleFound` and `PackageModuleFound` are no longer re-exported from
  `@endora-commerce/platform/lifecycle`. They were on that barrel only because the tests that
  name them were outside the package; those tests now import their subjects directly, and
  `published-surface.test.ts`' ratchet — _a name on this barrel that no first-party source
  outside the platform imports is surface parked against a future need_ — removes them in the
  same merge request. The declarations themselves are unchanged and still exported from their
  own modules (`lifecycle/services/lock.ts`, `lifecycle/services/deactivation-ledger.ts`,
  `lifecycle/manifest-registry.ts`).

  No module may name `./lifecycle` at all (D-160.14): it is the operator surface, and a package
  that could reach it could install, uninstall, enable or disable its siblings. `PUBLISHED_SUBPATHS`
  is untouched and stays at five, and nothing on a published barrel moved.

  `package.json` gains a `test` script and a `vitest` devDependency; `files` is unchanged, so
  nothing new ships.

- 03dec57: Two new host-internal subpaths, `./packages` and `./overlay`
  (`specs/110-instance-repository/` T113 and T114).

  `./packages` carries installed extension-package discovery: `nodeModulesRootsFor`,
  `scanNodeModulesRoots`, `discoverPackageModuleManifests`, `loadPackageModuleEntries`,
  `packageModuleEntriesUnder`, `packageModuleManifestsUnder`, `discoverPackageSchema`,
  `packageSchemaContributionsUnder`, `installedPackageModuleIdClaims` and `entityNamed`, with
  `InstalledPackage`, `InstalledPackageScan`, `SkippedPackage`, `PackageModuleManifest`,
  `PackageSchemaContribution`, `EntityClassLike`, `MigrationRegistryEntry` and
  `EntityRowTypeIsRequired`. `./overlay` carries the overlay loader:
  `listOverlayModuleDirs`, `resolveOverlay`, `resolveOverlayUnit`, `overlayModuleIdsUnder`,
  `overlayModuleManifestsUnder` and `overlayModuleEntriesUnder`, with `OverlayResolution` and
  `OverlayModuleManifest`.

  Both are **host-internal** (D-160.14): declared by the `exports` map, carried by no
  published barrel, and named by no module. `check:platform-surface` answers a module's reach
  into either with `host-internal-subpath`.

  Two behavioural notes for a composition root. `nodeModulesRootsFor` derives its search chain
  from its own location, so the chain now starts at `@endora-commerce/platform` rather than at
  the application — which is where the platform actually runs from in an instance, and is what
  `ENDORA_INSTANCE_ROOT` exists to override. And the overlay loader derives **no** path: the
  overlay root and the claims already made on a module id are parameters, because both are
  facts about the application and R7.4 says a relocated platform file receives such a thing
  rather than reaching for it. The two entry points that used to answer "the active
  deployment's" — `discoverOverlayModuleManifests(env)` and `loadOverlayModuleEntries(env)` —
  are the application's binding and are not on this subpath.

- 8249bb7: **`@endora-commerce/platform` gains a seventh subpath, `./migrations`, carrying `BASELINE_MIGRATIONS` — the frozen historical prefix of the migration order, as an ordered list of class names** (`specs/110-instance-repository/contracts/instance-migration-order.md`, R1.1/R1.5).

  The migration execution order is a frozen historical prefix, whose order is history and which the manifest dependency graph contradicts in 37 places, followed by the modules in a topological order of that graph. Membership of that prefix was `origin === 'core' && timestamp <= BASELINE_THROUGH`, which encodes _"came out of this repository's build"_ and was being used to mean _"is one of the migrations whose order is history"_. Those coincide exactly while every module is compiled into the application and come apart completely when a module is installed from a package, because a package's migrations are tagged `origin: 'external'` — deliberately. Measured over the real registry: the prefix falls from **112** entries to **11**, **181 of 182** positions move, and six migrations — three of them `core`'s — land before the migration that creates a table they touch. An instance installing the same modules could not migrate a fresh database at all.

  So membership is now by **identity**. `orderMigrations`' `baselineThrough: string` input is replaced by `baseline: readonly string[]`, the class names whose order is history, emitted in the order the list holds them; `BASELINE_THROUGH` survives as a **generation-time** rule (`migration:new` clamps a scaffolded stamp past it, and the list is rendered from what the committed core registry contributes at or below it) and no ordering decision is taken on `origin` any more.

  **No module may name `./migrations`** — it is declared by the `exports` map and carried by no published barrel, which is D-160.14's third state, and `check:platform-surface` reports a module's reach into one as `host-internal-subpath`. The reader is the host's ORM configuration, the one program that composes an execution order. A module package's own `./migrations` subpath is unaffected: it publishes that module's classes, and this publishes the order the platform applies them in.

- 5ba2e97: `request.actor` is declared by the platform, and `Actor` no longer carries the session.

  **`@endora-commerce/mod-auth` — breaking, two ways.**

  `Actor`, `ActorAnonymous`, `ActorCustomer`, `ActorAdmin` and `ActorApiKey` are no
  longer exported from `@endora-commerce/mod-auth/backend`. Import them from
  `@endora-commerce/contracts` instead:

  ```ts
  // before
  import type { Actor, ActorAdmin } from '@endora-commerce/mod-auth/backend';

  // after
  import type { Actor, ActorAdmin } from '@endora-commerce/contracts';
  ```

  And the `declare module 'fastify'` block that adds `actor` and `adminActor` to
  `FastifyRequest` is no longer in this package. If you imported from
  `@endora-commerce/mod-auth/backend` only to make `request.actor` compile — a
  type-only import whose real job was to put the ambient declaration in your
  program — the import to write now is a normal one you probably already have:

  ```ts
  // before — erased at build time, and load-bearing anyway
  import type { Actor } from '@endora-commerce/mod-auth/backend';

  // after — any import from this subpath carries the declaration
  import { HttpError } from '@endora-commerce/platform/http';
  ```

  **`ActorCustomer.session` and `ActorAdmin.session` are gone.** They were the
  `Session` ORM entity, written onto every authenticated request. If you read one,
  resolve `authSessionPort` or `authSessionReadPort` from the container: both are
  declared in `@endora-commerce/contracts` and both answer with `AuthSessionRecord`,
  a plain shape rather than an entity. Nothing else about the actor changed — the
  same four kinds, the same fields, resolved by the same `onRequest` hook.

  **`@endora-commerce/contracts`** gains `Actor` and its four members, at
  `./actor.js` and on the root barrel. It imports neither Fastify nor the ORM.

  **`@endora-commerce/platform`** gains the Fastify augmentation on its existing
  `./http` subpath — no new subpath and no new export, because the file declares
  the two request properties and exports no symbol. Any import from
  `@endora-commerce/platform/http` brings it.

- 0222f04: `@endora-commerce/platform/composition` exports `ModuleRegistration`, the entity class the
  `module_registrations` table is mapped by.

  `host-package.md` §1.3 classifies this class **A** — not public API — and that classification is
  applied here rather than revised: `./composition` is not public API either, and a consumer that may
  name it has already composed the platform. It is deliberately **not** on `./kernel`, which would let
  every module package name the row recording whether its siblings are installed.

  Why it needed an address at all: an instance's generated entity registry has to hand this class to
  MikroORM, and it was the one platform entity class no barrel carried — so the generator named all
  six of them by relative path into `packages/platform/dist/`, which resolves in the Endora checkout
  and in no client's. With this export the registry names each class by the subpath that publishes it
  (`@endora-commerce/platform/kernel` for `AuditLogEntry`, `SalesChannel`, `Setting`, `SettingGroup`
  and `SettingValue`; `@endora-commerce/platform/composition` for `ModuleRegistration`).

  For a consumer this is additive: nothing moves off a barrel, no published subpath is added, and
  `./kernel`'s surface is unchanged.

### Patch Changes

- ca43192: `EnvironmentInput` gains a required `addressOf`, and the CLI stops guessing which of a
  storefront's variables names a backend from the shape of the value.

  **Why.** Two programs ask _"which of these variables names the backend"_ — `endora new
storefront`, whose next step tells an author to point them at theirs, and that command's
  acceptance criterion, which does the pointing. Both answered it by reading
  `storefront/.env.example` for a value that looked like an absolute `http(s)` URL. That is
  right only while such a file declares no address but the backend's, and the reference
  storefront now declares its **own** public origin (`NEXT_PUBLIC_SITE_URL`) there — so the
  old predicate would have told a client, in a file they own outright and nobody revisits,
  that the shop's canonical origin "names the backend this storefront talks to".

  `addressOf` is a declaration of what a value **is**: which member of the instance it is
  the address of, or `null` where it is the address of none.

  **If you ship a declaration** — an application's `environment-inputs.mjs`, or the
  platform's — every entry needs the field. It is required rather than optional on purpose:
  an optional one is forgotten exactly once, by whoever adds the next address, in silence.
  Zod refuses a declaration without it at `loadTreeDeclaration`, so the failure is a
  sentence naming the entry rather than a variable that quietly stops being configured.

  ```diff
   {
     name: 'NEXT_PUBLIC_API_BASE_URL',
     requirement: { kind: 'required' },
     secret: false,
     generable: false,
     owner: { kind: 'application', application: 'storefront' },
     consumers: ['storefront'],
  +  addressOf: 'backend',
   },
  ```

  `null` is an answer and not an absence. A third party's address is `null` —
  `DATABASE_URL` and `REDIS_URL` are addresses, of a database and a cache, and neither is a
  member of the instance — and so is a value naming _several_ origins, `CORS_ALLOWED_ORIGINS`
  being the worked example: "the address of" is singular.

  **`@endora-commerce/contracts`** adds `addressVariablesFor(inputs, member)`, the one
  derivation both consumers take.

  **`@endora-commerce/cli`** replaces `backendAddressVariables(envExampleText)` with
  `addressVariables(declared, member)`, over a loaded declaration rather than over
  `.env.example` text. `backendAddressVariablesOf(dir)` keeps its name and its meaning and
  is now **async**, because it loads that directory's own declaration; there is a
  `storefrontAddressVariablesOf(dir)` beside it. `envExampleDeclarations` and
  `envExampleDeclarationsOf` are unchanged — the file is still the storefront's worked
  example of its _values_.

  ```diff
  -const names = backendAddressVariables(readFileSync('.env.example', 'utf8'));
  -const names = backendAddressVariablesOf(storefrontDir);
  +const names = await backendAddressVariablesOf(storefrontDir);
  ```

  `STOREFRONT_DOMAIN` also becomes a per-instance build input in
  `@endora-commerce/cli/lib/instance-build-inputs.js`, supplying the storefront build's
  `NEXT_PUBLIC_SITE_URL`. A pipeline rendered from that declaration gains one
  `--build-arg`; one that does not pass it builds a storefront whose canonicals, sitemap and
  `robots.txt` name `http://localhost:3000`.

  **`@endora-commerce/platform`** only annotates its own twenty-one declared inputs; no
  exported behaviour changes.

- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [4eeb5cd]
- Updated dependencies [9eb0cb6]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [089d2d4]
- Updated dependencies [e83be80]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [5ba2e97]
- Updated dependencies [0ab2044]
  - @endora-commerce/contracts@0.8.0

## 0.7.0

### Major Changes

- c53fef3: **`WorkerLogger` is gone; the type is `PlatformLogger`.** One structured-logger shape had
  three exported names, and two of them were the same word.

  `@endora-commerce/platform/kernel` no longer exports `WorkerLogger`. The identical interface —
  `info(obj, msg)` / `warn(obj, msg)` / `error(obj, msg)` — is exported as `PlatformLogger`,
  from the file that documents and produces it. It is the type of `ModuleContext.log`, of
  `DefineModuleWorkerOptions.logger`, and of every `log` a module is handed or holds.

  ```ts
  // before
  import type { WorkerLogger } from '@endora-commerce/platform/kernel';
  class RefundHandler {
    constructor(private readonly log: WorkerLogger) {}
  }

  // after
  import type { PlatformLogger } from '@endora-commerce/platform/kernel';
  class RefundHandler {
    constructor(private readonly log: PlatformLogger) {}
  }
  ```

  The rename is the whole migration: the shape is byte-identical, so nothing but the imported
  name changes. A `type WorkerLogger = PlatformLogger` shim in your own code compiles, but it
  re-creates the second name this release exists to remove.

  Also removed: `ModuleLifecycleLogger` from `kernel/module-context.ts`, an alias of the same
  interface that no barrel published — a module could not name it, only meet it by hovering
  `ctx.log`. Nothing importable is lost.

  **Why it was a defect and not untidiness.** `@endora-commerce/contracts` exports a
  `ModuleLifecycleLogger` of its own, and it is a _different_ shape: the install/uninstall hook
  logger, `info(msg: string)`, one argument. The platform's alias claimed the same name for the
  two-argument shape. An author who read the published contracts package — the package whose job
  is to be the published shape — and wrote `ctx.log.info('…')` got `TS2554: Expected 2
arguments, but got 1`, with two names resolving and both of them ours.

  `@endora-commerce/contracts` keeps `ModuleLifecycleLogger` unchanged. Its name was the accurate
  one: it is the logger of `ModuleLifecycleContext` and of the two lifecycle-participant events,
  all called by the orchestrator, which tags the module id so the hook author writes plain
  messages. Its doc block now says what it is not.

- a84ad28: Remove `enroll` and `verifyTotp` from the kernel barrel, and delete
  `kernel/crypto/totp` with them.

  The primitive had no caller left once the superseded `/api/v1/me/two-factor/*`
  path was deleted: `mfa` ships its own TOTP over its own `otpauth` dependency,
  and nothing else in the tree named these symbols. `otpauth` is dropped from
  the platform's and the backend's manifests and stays where it is used.

  Withdrawing a published export is `major` even though the measured consumer
  count is zero — the barrel is what a third-party module compiles against, and
  this repository cannot see who has already done so.

- 2cd9c14: `@TransitivelyScoped` chains are now walked to their end, and one that reaches no tenant is refused at boot.

  `assertTransitiveParentsResolve()` used to check each transitive entity's **immediate** parent and stop.
  It now walks the whole chain and requires it to terminate at a classification that carries a tenant key —
  `@OrgScoped` or `@CustomerScoped`. Four shapes that used to pass now throw
  `UnresolvableTenantParentError` (the same error class as before — there is deliberately no second one)
  and stop the boot:
  - a chain terminating at a `@GlobalEntity` parent;
  - a chain terminating at a `@RuleScoped` parent (a foreign key cannot evaluate a rule);
  - a cycle, `A → B → A`, which resolves at every step and grounds nowhere;
  - a run of `@TransitivelyScoped` entities that reaches none of the above.

  Each of them left the child entity reachable with no tenant predicate anywhere on its path.

  **If your package ships an entity that now fails to boot**, the message names the entity, its foreign key
  and the whole chain. Either point the chain at an ancestor that owns the tenant, or — if the entity
  genuinely has no tenant — classify it `@GlobalEntity()` itself, which is a one-word change in the same
  decorator block.

  A chain terminating at a `@CustomerScoped` parent stays legal and now emits one `info` line naming the
  chain: `customerFilterCond()` yields no predicate in `allowed-set` mode, so such a chain is unfiltered for
  an org-scoped admin.

  `assertTransitiveParentsResolve()` also takes an optional reporter — `{ info(obj, msg) }`, which a
  `PlatformLogger` satisfies — as its first argument, for that line. Existing zero-argument calls keep
  working and write to `console.info`.

- 764b379: **`customerFilterCond`'s `allowed-set` arm stops returning `{}`, and the function takes an
  argument.**

  `customerFilterCond()` is now `customerFilterCond(organizationColumn: CustomerOrganizationColumn)`,
  where `CustomerOrganizationColumn` is `'present' | 'absent'` — both exported from
  `@endora-commerce/platform/tenancy`'s `filters` module. Any direct caller must pass one:

  ```ts
  // before
  const where = customerFilterCond();
  // after — `'present'` iff the entity you are filtering carries `organizationId`
  const where = customerFilterCond('absent');
  ```

  `@CustomerScoped()` itself is source-compatible and takes no new argument. It derives the answer
  per query from the ORM's discovered metadata, so an entity that gains an `organizationId` column
  starts being filtered on it with no further change.

  **The behaviour change is confined to the `allowed-set` mode** — the mode a scoped
  (assignment-limited) administrator resolves to. It previously contributed **no predicate at all**
  to any `@CustomerScoped` entity, so such an entity behaved as if it were `@GlobalEntity` for that
  actor. It now contributes `{ organizationId: { $in: allowed } }` when the entity carries the
  column, and a predicate that matches nothing when it does not. `all`, `system` and `single-org`
  are unchanged, and a buyer resolves `single-org`.

  A surface that has already established the caller's authority by other means and reads a
  `@CustomerScoped` entity with no organization column will now read nothing under a scoped
  administrator. Cross that deliberately with `withSystemScope(reason, fn)` after the check that
  establishes the authority; do not catch.

  `@endora-commerce/mod-quick-order`'s `registerQuickOrderAdminRoutes` takes a new required dep,
  `customerAccounts: CustomerAccountReadPort`. It is the tenant boundary of the admin build route:
  `onBehalfOf` names the customer account and organization the built Cart or Quote Request is
  written to, and it arrives in the request body, where no read filter can reach it.

- 0a2bbd4: `TransitivelyScoped` names its parent aggregate by **class name** instead of by a class
  thunk, so an entity can express a tenancy chain into a module whose package publishes an
  `entities` array and no named entity class.

  ```diff
  -import { Order } from '../../orders/entities/order.entity.js';
  -
  -@TransitivelyScoped(() => Order, 'orderId')
  +@TransitivelyScoped('Order', 'orderId')
   @Entity({ tableName: 'invoices' })
   export class Invoice {}
  ```

  The thunk overload is **gone**, not deprecated: it had no remaining call site once the
  platform's own two were converted, and keeping both forms would have been two ways to say
  one thing.

  `ClassificationMeta.parent` (`() => EntityClass`) is replaced by
  `ClassificationMeta.parentClassName` (`string`). Nothing in the platform read the old field.

  **Three new exports on `tenancy/org-scoped.decorator.js`**, none of them on the `./tenancy`
  barrel — they are the host's, as `tenantClassifications` already is:
  - `resolveTransitiveParent(child)` — the parent's `ClassificationMeta`, resolved lazily
    against the registry, so a child decorated before its parent is imported resolves fine.
  - `assertTransitiveParentsResolve()` — reconciles every transitive chain at once. Call it
    where the host enumerates its entity classes, after every classification decorator has
    run and before the ORM is configured.
  - `UnresolvableTenantParentError` — thrown by both when a parent name matches no classified
    entity, or matches more than one. There is no fallback: a transitively scoped entity has
    no tenant column of its own, so a chain that stopped resolving would be an untenanted
    read.

  The class name is the key because the registry is already addressed by it and MikroORM
  refuses two entities sharing one at discovery. The schema does not change — same foreign
  key, same column, same chain.

### Minor Changes

- 4db867c: **`@endora-commerce/platform` gains a sixth subpath, `./composition`, and it is not public API** (D-160.14; `specs/080-f4-real-scope/contracts/host-package.md` §2.7).

  It carries the 27 composition symbols a composition root needs and no published barrel carries — `buildServer`, `composeModules`, `createRootContainer`, `registerOrm`, `registerValues`, `createRegistrationOwnership`, `registerRequestScopeHook`, `platformLogger`, `registryCache`, `publishStateChanged`, `activationDeclarationsFrom`, `requiredModulesFrom`, `composeSettingsKernel`, `ManifestReconciler`, `composeSalesChannelsKernel`, `DefaultChannelReconciler`, `createRequestLanguageResolver`, `AuditLogService`, `forkScopedEm`, `resolveTenantContext`, `systemTenantContext`, and the types `ModulePlugin`, `ApiInterceptorRegistry`, `KernelContainer`, `DecorationRecord`, `SettingsKernel`, `SalesChannelsKernel`.

  **Nothing became public API.** `./kernel`, `./http`, `./tenancy`, `./commands` and `./events` are unchanged. **No module may name `./composition`** — production source or test alike; a module's server-bound test composes through the test kit's `composeTestServer`, never through `composeModules`. A symbol graduates to a public barrel in the merge request that first gives it a module-package production consumer.

  `@endora-commerce/cli` learns the rule: `resolveHostSpecifier` answers a third way — `host-internal-subpath`, a subpath the host's `exports` map declares and no barrel carries — and `check:platform-surface` reports a module's reach into one as a finding of its own kind. `HostPackage` gains a required `declaredSubpaths` field, read off the host manifest's own `exports` map; a consumer constructing a `HostPackage` by hand must supply it.

- fbf1bf8: `ctx.di.decorate` now **enqueues**, and `composeModules` drains the queue after the last module
  has registered — plus a new refusal, `PackageDecorationNotOfferedError`, for a deployment's
  overlay wrapping a registration an installed extension package owns (D-176).

  **The drain.** A decoration used to write the container at the call, while the registration pass
  was still running, so array order decided whether it was possible at all: a module composed
  before the owner of the name it wraps got _"nothing is registered under that name"_ — the right
  error for the wrong reason. That is now one pass and one drain, with no sort and no dependency
  graph. Three consequences for a caller:
  - **A decoration may name any registration in the composition, whatever the order.** Nothing that
    composed before is affected: an entry that worked at the call works at the drain.
  - **`hasRegistration`'s refusal changed meaning, and its message with it.** It now means _"no
    module in this composition ever registers that name"_ — check the spelling, and that the owner
    is composed — where it used to say the owning module had to be composed first. There is no such
    order any more, so any code matching on the old wording should stop.
  - **Refusals are raised at the drain, not inside `registerModule`.** `ForeignDecorationError` and
    `AmbiguousDecorationError` are unchanged and still name every module they named. Anything else a
    wrap throws is now wrapped as `ModuleCompositionError` with a new phase, `'decorate'` — so
    `ModuleCompositionError['phase']` is `'register' | 'decorate' | 'boot'`. Narrow on it rather
    than assuming two values.

  Call order is preserved: one module decorating one name twice still wraps in the order it wrote
  the calls, which is why that case is exempt from `AmbiguousDecorationError` and why the queue is a
  queue.

  **The refusal.** `ModuleEntry` gains `installedPackage?: boolean`, set by the host that discovers
  a package and never by the package. When the owner of a decorated name carries it, `decorate`
  throws `PackageDecorationNotOfferedError` — including for a deployment's overlay module, which is
  otherwise exempt from the ownership rule. Nothing that composed before is affected: an overlay
  wrapping a core or overlay registration is unchanged, a package wrapping its own registration is
  unchanged, and a module wrapping another module's is refused exactly as it was, one error class
  more specifically where the owner is a package.

  Its reason, which the message carries in full: a package's `exports` map publishes
  `registerModule`, its entities, its migrations and `./ports`, and a container name it registers
  internally is published by none of them — so the wrap would be written against a name the package
  never offered and may rename in a patch release. The message says _not offered yet_ rather than
  _forbidden_, and names the exit: a package declaring which of its registrations are decoratable,
  `./ports` being the natural home, where changing the shape costs a major bump.

  `PackageDecorationNotOfferedError` and `createDecorationQueue` are exported from
  `kernel/compose.js` and `kernel/module-context.js` beside the errors already there.

- 7e71642: Added the deployment divergence report's shape, and gave `decorationOrder` a supply.

  **`@endora-commerce/contracts`** exports `DivergenceReport`, `DivergenceEntry`,
  `DivergenceKind`, `DivergenceDetail`, `DivergenceBoundary` and `DivergenceKey` — the shape of
  the committed record of how one deployment's tree differs from core. Nine kinds, one per seam a
  deployment can use, each entry naming what was changed, the module that changed it, the module
  that owns what was changed, the rung of the customisation ladder it sits on, and the
  deployment's own sentence.

  Two fields are nullable on purpose and a consumer has to handle both. `entry.rung` is `null`
  for `registration`, `worker` and `omission`: the ladder ranks ways of changing what _core_ does,
  and those three are a module contributing its own surface or a declaration. `detail.depth` is
  `null` on every `decoration` in a committed report, because depth is a fact about a composition
  rather than about a tree — the runtime half of the report fills it in.

  **`@endora-commerce/platform`**: `ComposeModulesOptions.decorationOrder` is read by both of
  this repository's composition roots for the first time. Nothing about the field's type or its
  semantics changed — it is still _checked, never applied_ — but a composition that passes it now
  gets the assertion it always described, and `AmbiguousDecorationError`'s message changes with
  it: it names the deployment's own declaration file and the field, and suggests the order
  composition would apply, instead of telling its reader that there is no way to declare one.

  `ForeignDecorationError`, `PackageDecorationNotOfferedError` and `DuplicateRegistrationError`
  each gained the rung they refused and the nearest lower rung that works, by mechanism. **If you
  assert on any of these four messages, they have moved.** `error.name` and the constructor
  arguments are unchanged.

  **`@endora-commerce/cli`**: one estate row, `check:divergence`, classified `repository-only` —
  a rule's subject there is a deployment, and a module package is not one.

- 4e964e0: The lifecycle subsystem now ships with the platform (D-160.11).

  `_lifecycle`'s platform-safe files moved into `packages/platform/src/lifecycle/`:
  the module's manifest, its composition entry, its admin and storefront routes,
  its activation Commands, its i18n bundles, and eight services — the
  orchestrator, the manifest loader, the static registry, the dependency graph,
  the gating graph, the deactivation ledger, the lease lock and the presence load.
  An instance that installs the platform now has the lifecycle machinery with it,
  rather than depending on a separate package it could be missing.

  Two new modules are emitted from this package and are internal:
  `lifecycle/services/migration-ownership.js` declares the `MigrationOwnership`
  shape the orchestrator consumes (the host builds the value), and
  `lifecycle/services/module-origin.js` declares `ModuleIdClaimOrigin` and
  `deploymentShippedEntries`. `lifecycle/services/dep-graph.js` gains
  `stronglyConnectedComponents` and `moduleDependencyCycles`, which are now the
  one graph walk both the install refusal and the migration order read.

  Three behaviour changes for a caller that constructs the machinery itself:
  - `ModuleLifecycleOrchestrator` no longer defaults `migrationOwnership` to the
    committed core registry. Omitting it refuses every hard uninstall, naming the
    field; pass `coreMigrationOwnership()` for the previous behaviour, or
    `(await configuredMigrations()).ownership` from a composition root.
  - `gatingGraph()` no longer falls back to the host's manifest registry on its
    own. A composed process is unaffected — the presence load installs the real
    graph — and anything else calls `provideDefaultGatingManifests(supplier)`
    first or gets a throw instead of an empty graph that refuses nothing.
  - `loadModulePresence({ em, entries })` takes `declaredOmissions` instead of
    reading the deployment's reduced-deployment declaration itself. Omitting it
    declares no omission, which is the fail-closed direction.

  No published subpath changed: the `exports` map is still the five of D-160.7.
  The package's build now copies its runtime assets, so `dist/lifecycle/i18n/`
  travels with it.

- 63be98c: A module can declare the error codes it owns, and a branded type keeps a typo out of a raise site

  Feature 090 (`specs/090-module-owned-error-codes/`), Phase 1 of D-182. Nothing routes
  differently yet — the prefix chain in `@endora-commerce/mod-i18n` is untouched and is still
  what the composition roots inject.

  **`@endora-commerce/contracts`**
  - `ModuleManifest` gains `errorCodes?: { code: string; tokens?: string[] }[]` — the codes a
    module owns. The sentence for each still lives in the module's own
    `i18n/<language>.json` under `errors.<CODE>`; there is deliberately no `message` field,
    because the raising code's own English already exists and can interpolate.
    `defineModuleManifest` refuses four things, naming the module and the code: a code that is
    not SCREAMING*SNAKE_CASE, the same code twice in one manifest, a refusal token that does not
    match `^[a-z]a-z0-9*]\*$`, and the same token twice under one code.
  - New: `defineModuleErrorCodes(['ACME_SYNC_REJECTED'])` returns each code as a branded
    `ModuleErrorCode`. This is the authoring shape for a module's own codes, and it is
    mandatory rather than a convenience — a bare string literal is assignable to neither
    `ErrorCode` nor `ModuleErrorCode`, so a typo at a raise site is a compile error. It does
    **not** make a typo in an `error.code === '…'` comparison an error; that is unchanged and
    measured.
  - New: `errorCodeRe`, `errorCodeTokenRe`, `ModuleErrorCodeDeclarationSchema`.
  - `errorEnvelopeSchema.error.code` relaxes from `z.enum(Object.values(ERROR_CODES))` to a
    regex over the same grammar, so a module-declared code validates. `ERROR_CODES` and
    `ErrorCode` are unchanged and stay closed. `ErrorEnvelope['error']['code']` is now
    `ErrorCode | ModuleErrorCode`: every value valid before is valid after, in both directions.

  **`@endora-commerce/platform`**
  - `HttpError`'s `code` parameter and field widen from `ErrorCode` to
    `ErrorCode | ModuleErrorCode`. Purely a relaxation; no call site changes.

  **`@endora-commerce/mod-i18n`**
  - New: `buildErrorTranslationTargets(manifests)`, which derives the routing map from the
    modules' own declarations, and `describeErrorCodeCollisions`. Two modules declaring one
    code routes it to **neither** and names every claimant with the file that declares it —
    there is no tie-break by origin, order or id, because each of those renders one raiser's
    condition under the other's sentence with no symptom anyone can detect. Exported but not
    yet wired: the composition roots still inject `ERROR_TRANSLATION_KEYS`.
  - `ErrorTranslationTarget['key']` widens from `errors.${ErrorCode}` to `errors.${string}`.

- 1f4475e: `InProcessCacheRegistry` now carries the platform's cross-process cache
  invalidation, so a module can drop a snapshot on a module-state change without
  naming the Redis channel that announces it (D-174).

  Two additions to `@endora-commerce/platform/kernel`, both on the already
  published `InProcessCacheRegistry`:
  - `register(namespace, layer, opts?)` takes a third argument,
    `{ invalidateOnModuleStateChange?: boolean }`, default `false`. Existing
    two-argument calls are unaffected and keep the old behaviour exactly.
  - `invalidateForModuleStateChange(): Promise<void>` drops every layer that
    opted in. Every layer is started synchronously before the first `await`, and a
    layer that throws is reported and skipped rather than propagated.

  `ModuleRegistryCache.watch` calls it on each `b2b:module:state-changed` message,
  before the PostgreSQL refresh — so the drop lands on receipt.

  Why a consumer would want it: `registryCache.presenceVersion()` is a content
  hash of the two presence axes and of nothing else, so a cache derived from what
  an install _rewrites_ — a module's command-palette rows, another module's
  translation bundles — is structurally blind to those inputs. The notification is
  the only cross-process announcement of them, and it is not something a module
  should be subscribing to itself: the channel is a transport detail and the
  payload is one the consumer does not read.

  ```ts
  import { inProcessCaches } from '@endora-commerce/platform/kernel';

  const unregister = inProcessCaches.register(
    'my_module',
    {
      invalidateAll: async () => {
        cache.clear();
        return 0;
      },
    },
    { invalidateOnModuleStateChange: true },
  );
  ```

  Opt in only where the layer's content really is derived from module state. A
  layer that owns a Redis key space clears it with SCAN+DEL, and running that in
  every API and worker process on every operator flip is a storm — which is why
  the flag exists instead of the notification dropping everything registered.

- ce1d197: New package: `@endora-commerce/platform`, the host an extension package compiles against
  (feature 080, T042a; contract `specs/080-f4-real-scope/contracts/host-package.md`, rulings
  D-160.1 and D-160.7).

  **Five enumerated subpaths, no root export and no wildcard.**

  ```ts
  import { lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
  import { HttpError } from '@endora-commerce/platform/http';
  import { GlobalEntity } from '@endora-commerce/platform/tenancy';
  import { CommandBus } from '@endora-commerce/platform/commands';
  import { EventBus } from '@endora-commerce/platform/events';
  ```

  `@endora-commerce/platform` itself, `/db`, `/overlay`, `/packages` and any deep file path are
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, and that is the contract rather than an omission: a wildcard
  map would publish all fourteen accidental-reach platform files as supported API — `db/index`
  among them, which cannot be published at all, because it reaches the ORM configuration and
  through it 219 module-owned entity references, making the host import every module. The five
  subpaths are also the boundaries a five-package split would take, so that option stays open at
  the price of one release.

  **`@mikro-orm/core`, `@mikro-orm/postgresql`, `fastify` and `zod` are peer dependencies, and
  the host is a non-optional peer of every module package** — never a `dependencies` entry.
  Measured: two copies of `@mikro-orm/core` share one metadata registry (`globalThis`, no
  version in the key) and the package's entity is registered and then **silently dropped from
  discovery** — no throw, no warning, exit 0, and a table nobody creates. Two copies of the
  _host_ are the loud case, `MetadataError: Duplicate entity names are not allowed`.

  The package emits from `backend/src`'s five platform directories, so nothing in the
  application tree moved and every existing relative specifier is untouched.

- 028d8b4: The package's sources are now its own: `kernel`, `http`, `tenancy`, `commands` and `events`
  live in `packages/platform/src/`, and `tsconfig.build.json` compiles them with
  `rootDir: "./src"`.

  **No exported symbol, subpath or type changes.** The five enumerated subpaths and their
  contents are byte-identical, and a consumer's imports need no edit:

  ```ts
  import { lazyPort, SalesChannel } from '@endora-commerce/platform/kernel';
  import { HttpError } from '@endora-commerce/platform/http';
  ```

  **What changes is identity.** The package used to emit `dist/` from
  `rootDir: ../../backend/src`, so its artefact was the application's own five directories
  _compiled a second time_. The application ran the originals; anything resolving the bare
  specifier ran the copy. Measured across the two: **59 identity-bearing exports, none of them
  shared** — `new HttpError(…) instanceof HttpError` was `false` across the boundary, so a
  packaged module's every 404 and 409 rendered as a 500; `effectiveState` and
  `getResolvedChannel` were module-scoped singletons the host never populated; and
  `MikroORM.init` over both copies of `SalesChannel` threw
  `MetadataError: Duplicate entity names are not allowed`.

  Everything the acceptance fixture took from the host was a **type**, and types are erased —
  which is why nothing had noticed, and why the criterion could be 9/9 throughout. There is now
  exactly one copy of every one of those 59 values, and
  `backend/test/unit/kernel/platform-single-copy.test.ts` fails if a second one returns.

  The package also declares `"endora": { "type": "platform" }`, the block the host's own tooling
  reads to find it — the same shape a module package uses for `{ "type": "module", "id" }`.

- 81f4b08: `defineModuleWorker` now stops a queue consumer whose module is switched off, on **both**
  presence axes and in **every** process (Constitution XVII).

  Before this, `pauseWorkersFor` was the only thing that could stop a worker, and it had two
  call sites — both on the platform-availability axis, inside the lifecycle orchestrator's
  `disable`. A business operator's deactivation refreshed the presence cache, took the module's
  routes to 503 and left the BullMQ worker consuming. `pauseWorkersFor` is also process-local:
  it iterates a registry the calling process filled, so it never reached a `BACKEND_ROLE=worker`
  process, and never reached anything at all from the `module:*` CLI, which composes no modules.

  Two gates, both reading the `ModuleRegistryCache` that every composed process already keeps
  fresh from `b2b:module:state-changed`:
  - **the fetch gate** — every presence install reconciles every registered worker to
    `effectiveState.isPresent`, pausing the absent and resuming the present. Level-triggered and
    idempotent, so a missed notification is retried by the degraded-mode refresh rather than
    lost.
  - **the work gate** — `defineModuleWorker` wraps the worker's processor, so a job already
    fetched when presence flipped does not run.

  **A refused job is left waiting**, never failed and never dropped: the work gate uses BullMQ's
  `Worker.rateLimit` + `RateLimitError`, which returns the job to the wait list with no attempt
  consumed and no `failed` event, and it drains when the module comes back.

  New API on `ModuleRegistryCache`:

  ```ts
  const stop = registryCache.onPresenceInstalled(() => reconcileMyThing());
  ```

  Called on every presence install — the pub/sub refresh, the degraded-mode refresh, the cold
  load. Use it where `presenceVersion()` is not enough because the thing you own is stateful
  rather than memoised. Listeners must be idempotent; their throws are contained and logged.

  Also exported from `kernel/lifecycle/plugin-helpers`: `reconcileModuleWorkers()` and the test
  seam `resetModuleWorkersForTesting()`.

  **One behavioural requirement on callers.** `defineModuleWorker` now **throws** when the value
  it is given carries no BullMQ processor, instead of registering a worker it cannot gate. A
  hand-written stub passed as `as unknown as Worker` must supply `processFn`, `isPaused()` and
  `on()` alongside `pause()` / `resume()`; a real `Worker` already does.

- 31975ca: `SalesChannelResolutionPort` and `SalesChannelMembershipPort` each gain one method, both
  implemented by the kernel services behind the `salesChannelResolutionPort` and
  `salesChannelMembershipPort` container names.
  - `SalesChannelResolutionPort.listAll(): Promise<CachedChannel[]>` — every channel, ordered by
    code. A consumer that needed the whole list previously had to reach the module's admin
    service or query `sales_channels` itself; both are boundary violations.
  - `SalesChannelMembershipPort.replaceChannelsForEntity(entityType, entityId, channelIds,
options?)` — replace an entity's complete membership set in one transaction. Composing
    `removeFromChannel` and `addToChannel` cannot express it: the intermediate state either
    trips the at-least-one-channel invariant or leaves the system default bound alongside the
    channel the caller actually wants. Callers are complete-record integrations, where the
    delivered record names the exact set.

  Both are additive. An existing implementation of either interface written outside this
  repository needs the new method; every implementation inside it is the kernel's own service.

- 456ffa7: A listing that a viewer's organization scope emptied now says so.

  `@endora-commerce/contracts` adds `SCOPE_NOTICE_CODES`, `scopeNoticeCodeSchema`,
  `ScopeNoticeCode`, `scopeNoticeMetaSchema`, `ScopeNoticeEnvelope` and `scopeNoticeOf`.
  The last is the reader both sides share: `meta.scopeNotice` on any successful response,
  absent when there is nothing to say.

  ```ts
  import { scopeNoticeOf } from '@endora-commerce/contracts';

  const res = await apiClient.get<ListResult>('/api/v1/admin/comparisons');
  const notice = scopeNoticeOf(res); // 'ORGANIZATION_ATTRIBUTION_PENDING' | null
  ```

  `@endora-commerce/platform` adds `TenantScopeNotices` and
  `noteOrganizationAttributionRefusal` to `./tenancy`, an optional `notices` field on
  `TenantContext`, and a `preSerialization` hook inside `registerRequestScopeHook` that puts
  the code on the envelope. **This changes what every route registered behind that hook
  answers**: a successful object body gains `meta.scopeNotice` when the `customerAccount`
  filter refused a whole table during that request. Error bodies, arrays, buffers and string
  bodies are untouched, and a viewer whose reach is not restricted never sees the key,
  because only an `allowed-set` context carries a sink for the filter to write to.

  Nothing to do to adopt it: no route sets a flag, and the notice stops being emitted for a
  table on the day that table gains an `organization_id`, because the same filter arm starts
  granting instead of refusing.

  `@endora-commerce/mod-i18n` adds the two operator-facing sentences to the `core` bundle in
  `en` and `pl`: `scopeNotice.organizationAttributionPending.title` and `.body`.

### Patch Changes

- 469a5f4: Removed `ERROR_TRANSLATION_KEYS` and `composeErrorTranslationTargets` from
  `@endora-commerce/mod-i18n/backend`. Error-code routing is now nothing but the modules' own
  `errorCodes` declarations, composed by `buildErrorTranslationTargets`, which was already
  published and is unchanged.

  `ERROR_TRANSLATION_KEYS` was a static table generated by a private prefix chain
  (`moduleIdForErrorCode`) over the closed `ERROR_CODES` enumeration, so a module written outside
  this repository could not produce a translated error at all: its code was in neither, and the
  envelope answered whatever English the raising code wrote, for ever. The chain's last line was
  `return 'core'`, so a code no rule matched was routed silently to the platform bundle and
  rendered as a raw code with nothing anywhere reporting it.

  **If you named `ERROR_TRANSLATION_KEYS`**, build the map from the manifests instead. The input is
  every registered manifest — core, this deployment's overlay modules and every installed package.

  ```diff
  -import { ERROR_TRANSLATION_KEYS } from '@endora-commerce/mod-i18n/backend';
  -const target = ERROR_TRANSLATION_KEYS[code];
  +import { buildErrorTranslationTargets } from '@endora-commerce/mod-i18n/backend';
  +const { targets, collisions } = buildErrorTranslationTargets(await resolvedManifestEntries());
  +const target = targets[code];
  ```

  **If you called `composeErrorTranslationTargets`**, call `buildErrorTranslationTargets` with the
  same argument. It was a transitional shape that laid the declarations over the chain so the
  migration could be delivered one owning module per merge request; all eighteen owners have
  declared, so there is nothing left to lay them over.

  Two behavioural differences follow, and both are the point rather than side effects. A code **no
  registered manifest declares** is now absent from the map, so the envelope answers the raising
  code's own message — there is no fall-through to the platform bundle. And a code **more than one
  module declares** is absent too, and named in `collisions` with every claimant and the file it
  was declared in: nobody wins, because routing one raiser's condition under another's sentence is
  good prose about the wrong thing, with no symptom a client can detect.

  `ErrorTranslationTarget`, `ErrorTranslationTargets`, `ErrorCodeDeclarationSource`,
  `ErrorCodeClaim`, `ErrorCodeCollision` and `describeErrorCodeCollisions` are unchanged.

  `@endora-commerce/platform` carries a documentation correction only: the
  `ErrorEnvelopeOptions.errorTranslationTargets` doc block no longer describes the injected map as
  a static table, and records that a deployment's overlay module can now own a code by declaring
  it. No emitted behaviour changes.

- ee02c59: The per-deployment declaration is `divergence`, and it is an object (D-205).

  `ReducedDeploymentDeclarationSchema` and its `ReducedDeploymentDeclaration` type
  are gone. The entry survives as `OmittedModuleSchema` / `OmittedModule`,
  unchanged in substance — a `moduleId` and a 20–800 character `reason` — and it
  now sits inside `DeploymentDivergenceDeclarationSchema`, which is what a
  deployment's `backend/src/apps/<deployment>/divergence.ts` exports as
  `divergence`.

  Before:

  ```ts
  import type { ReducedDeploymentDeclaration } from '@endora-commerce/contracts';

  export const reducedDeployment: ReadonlyArray<ReducedDeploymentDeclaration> = [
    { moduleId: 'blog', reason: '…' },
  ];
  ```

  After:

  ```ts
  import type { DeploymentDivergenceDeclaration } from '@endora-commerce/contracts';

  export const divergence: DeploymentDivergenceDeclaration = {
    omittedModules: [{ moduleId: 'blog', reason: '…' }],
    decorationOrder: {},
    reasons: {},
  };
  ```

  The file is renamed with the export, because _reduced_ encodes a direction two
  of the three new contents do not have: `decorationOrder` declares the wrapping
  order for a registration more than one of a deployment's overlay modules
  decorates, and `reasons` carries one sentence per divergence the platform
  derives, keyed by the derived entry's own key. Both parse today and are read by
  nothing yet — they are supplied and checked by later phases of
  `specs/107-override-report-and-ladder/`.

  Three details a consumer will meet:
  - Every field defaults to empty, so a declaration that leaves one out means
    "none of these" — the reading an absent file already gets.
  - The object is **strict**: a fourth field, or a misspelled one, is refused
    rather than stripped, because a stripped field reads as "this deployment
    declares nothing" for a file whose author wrote a declaration.
  - `@endora-commerce/platform`'s D-101 boot refusal is unchanged in behaviour and
    changed in wording: it names `divergence.ts` and the `omittedModules` inside
    it. `ReducedDeploymentError` keeps its name — all three of its findings are
    about a module set that is genuinely reduced.

- cc9c2f4: `registerErrorEnvelope` no longer lets a failing localisation replace the error
  it was localising.

  The `preSerialization` hook that swaps an error's written message for the
  registered sentence in the caller's language calls two host-injected callbacks —
  `resolvePreferredLanguage` and `translateErrorMessage`. Either can throw, and a
  throw there is not an ordinary failure: the hook runs while a reply Fastify is
  already treating as an error is being serialised, so Fastify cannot route it
  back through `setErrorHandler` and falls back to its own serialiser. The
  response then stops being an `ErrorEnvelope` at all — `{ statusCode, code,
error, message }`, in which `error` is the status phrase and `error.code` is
  `undefined`, so the admin's API client builds an `ApiError` reading
  `undefined: undefined`.

  Every other exit from that hook already returns the payload unchanged (no
  translation target, a `VALIDATION_FAILED` carrying a machine-readable token, a
  sentence with an unfilled placeholder). The throw now does the same: the
  untranslated envelope is served, in `LANGUAGE_FALLBACK`, and the failure is
  logged at `warn`. Nothing about a successful response passes through the guard —
  a payload that is not an error envelope never enters the decoration.

  No exported signature changes. The behavioural change is visible to a host whose
  `resolvePreferredLanguage` reads a gated port: that host now gets the envelope
  plus a `warn` line instead of a bare Fastify error body.

  `RequestLanguageDeps.adminPreferredLanguage`'s doc block is corrected in the same
  change. It asserted that the dependency is supplied by the composition root
  "rather than resolved as a port" precisely so it could not throw here; a host in
  this repository has supplied it out of a gated port since the module packaging
  work removed the named entity class it used to read. The dependency may throw,
  and the guarantee is now stated at the renderer instead.

- a47dcc8: `kernel/public-api-base-url.ts` gains `absolutizePublicUrl`, which makes an asset or API path
  absolute for a consumer that is not a browser on this host.

  It is **not** on the `./kernel` barrel and is not public API: no module reaches it, and its
  only caller is the composition root, for the PWA asset bridge and the transactional-email
  asset URL. It arrived from `backend/src/modules/email/`, where it was filed under the module
  that first needed it and had no consumer inside that module at all.

  Its default base is still `BACKEND_PUBLIC_URL ?? PUBLIC_API_BASE_URL`, deliberately rather
  than `configuredPublicApiBaseUrl` beside it: the two disagree on precedence when both
  variables name different origins, so unifying them would move a URL rather than move a file.

- aab1f32: `runWithoutTenantContext` now keeps the context cleared across an `await` on Node 22.

  It was implemented with `AsyncLocalStorage.exit(fn)`, which on every runtime before Node 24
  is `disable(); try { fn() } finally { enable() }` — a synchronous try/finally around a
  callback that may be `async`. Where the caller's context had been installed with
  `enterTenantContext` and the callback opened a nested `runWithTenantContext` of its own, the
  re-enable resurfaced the caller's context and everything after that point read it: the
  function's documented "no ambient context" ended partway through, silently. Node 24 made
  `AsyncContextFrame` the default and the same call became frame-scoped, so the defect was
  invisible on a newer local runtime and live on the 22.17 floor `engines.node` declares.

  The implementation is now `storage.run(undefined, fn)`. The contract is unchanged —
  `getTenantContext()` answers `undefined` inside, the caller's context is restored on both
  return and throw — and it holds across `await` on 22.17 and on 26 alike. Callers need no
  change; a caller that had worked around the old behaviour by re-asserting the clear after an
  await can drop the workaround.

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [b2552d5]
- Updated dependencies [cebad9c]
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
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [3c8102e]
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
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [a47dcc8]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [7f02d62]
- Updated dependencies [bbf9258]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0

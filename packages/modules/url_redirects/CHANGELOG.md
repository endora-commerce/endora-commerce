# @endora-commerce/mod-url-redirects

## 0.117.0

### Minor Changes

- fcdd0fc: URL redirects names the administrator behind a bulk deletion and a tester run, beside the id it already answered.

  - `@endora-commerce/contracts`: `urlRedirectOperationSchema` adds `requestedByName` and `urlRedirectTestRunSchema` adds `createdByName`, each a string or `null` and always present.
  - `@endora-commerce/mod-url-redirects`: `GET /operations` and every answer that carries a tester run (`GET /test-runs`, `GET /test-runs/:id`, `POST /test-runs/live`, `POST /test-runs/:id/cancel`) give the administrator's first and last name, else the e-mail, also for an account deleted since. The _Bulk deletions_ page shows that name under _Deleted by_, _You_ for the caller's own rows, and the id when there is no name. The names are read from `admin_users` once per answer; the module declares it as `degrades-without` rather than as a dependency, so without `admin_users` the names are `null` and the ids stay. The audit log keeps recording the id only.

- b138a49: Automatic redirects. When a page from a source that tracks moves gets a new address — today a CMS page — `url_redirects` leaves an exact `308` `if_not_found` rule from the former address to the page, in every channel and language the page was served in, with the origin `automatic`.

  - A change is picked up a few seconds after its event, through the new `url_redirects.reconcile` queue, and a pass every 15 minutes compares every tracked address with the one recorded in `url_redirect_known_addresses`, so a move made while a worker was stopped is still recorded. When `url_redirects` or the module owning a source is switched back on, the next pass records the current addresses first and leaves no rule for moves made while it was off.
  - No rule is written when a manual rule holds the former address on the channel or for all channels, or when `url_redirects.automatic_enabled` is off for the channel. A manual rule without a language holds it too when its source is the same browser address: the former path where the language has no prefix on the channel, `/<prefix>` followed by the former path where it has one. A move that would take the channel past its rule limit is retried on every pass, and the channel status shows the warning `automatic_overflow` until it is recorded.
  - Each page of up to 1 000 addresses is one `url_redirect.automatic.record` Command, with an audit entry when it writes a rule. A page that meets a file import holding the rules is tried again 30 seconds later.
  - A new daily `url_redirects.maintenance` queue removes, as the `url_redirect.automatic.purge` Command, the automatic rules and recorded addresses of pages that no longer exist.

- 0793f77: The undo of a bulk delete, for 180 days, on the rule list and the new **Bulk deletions** screen.

  - A bulk delete writes one row of the new `url_redirect_operations` table in the same Command, holding each deleted rule's values, hit count, last hit and creation time; its audit entry is recorded under that row's id, and `POST /rules/bulk` answers it as `operationId`.
  - `GET /operations` (`url_redirects:read`) lists the deletions still undoable; `POST /operations/:id/undo` (`url_redirects:write`) runs the new `url_redirect.operation.undo` Command. It restores each rule with its id and creation time and a recomputed natural key, and leaves out, per rule, one another rule holds now (exactly, or in other capital letters on a channel that ignores case), one a save would refuse today, one in a loop or a chain, and the newest beyond the channel's limit. A partial undo can be run again and tries only the rules not yet restored.
  - After a bulk delete the rule list offers **Undo** in its status region until the next bulk action or until the list is left; the confirmation says the deletion can be undone for 180 days.
  - The daily maintenance deletes bulk deletions past their 180 days and clears the undo state of imports older than 180 days, in batches of 500.
  - Bulk enable refuses a rule a save would refuse today — a reserved storefront area, a host no longer allowed, a page that no longer exists, a language the channel no longer offers — naming the rule.
  - New error codes `URL_REDIRECT_OPERATION_NOT_FOUND` and `URL_REDIRECT_OPERATION_ALREADY_UNDONE`, with their sentences in English and Polish. The unused placeholder page is removed.

- 9435d99: The URL redirects rule list shows the former keys products and blog keep, read-only.

  - **`GET /api/v1/admin/url-redirects/rules?origin=product`** and **`?origin=blog`** list the former keys `catalog` and `blog` keep, read through their address sources' `formerAddresses`. Each comes as a rule row: `origin` `product` or `blog`, `matchType: 'exact'`, `applies: 'if_not_found'`, `statusCode: 308`, an entity `target`, `tier: 'none'`, `health: 'kept_by_owner'`, `createdAt` and `updatedAt` from when the owner recorded the key, and a stable `id` that is no rule's, so `GET`, `PATCH` and `DELETE /rules/:id` answer `404`. The other filters apply; the rows come in the owners' order.
  - `@endora-commerce/contracts`: `URL_REDIRECT_LISTED_ORIGINS`, `urlRedirectListedOriginSchema` and `UrlRedirectListedOrigin` (the stored origins plus `product` and `blog`, marked `@extensible`: show an unknown value read-only) type a listed row's `origin`, the list query's `origin` filter, the CSV row's export-only `origin` and `UrlRedirectExportFilter.origin`; `URL_REDIRECT_ORIGINS` is unchanged. `URL_REDIRECT_HEALTH` gains `kept_by_owner`, and `UrlRedirectHealth` types it, marked `@extensible` (show an unknown value as neither in force nor a problem). `FormerAddress` gains `createdAt` (ISO 8601), which an address source's `formerAddresses` fills.
  - `catalog`'s product source and `blog`'s post and category sources fill `createdAt` on each former key.

- c0c2607: A URL redirect rule with no language and a source without a language prefix, on a sales channel whose default language has a prefix, now gets the warning `LAZY_RULE_BEHIND_LANGUAGE_REDIRECT` when it can only apply where no page is found: on a closed channel, or when its entity target is visible to only some buyers or has no address there. The storefront sends such an address on to its language first, so the rule never applies. `POST /api/v1/admin/url-redirects/rules/validate` and an import dry run answer the warning with `details.salesChannelId`, `details.prefixedSource` (the source under the default language's prefix) and `details.languageCode` (the language a language rule would take). The rule form and the import report show the sentence with both. Saving the rule still succeeds.

  `URL_REDIRECT_WARNING_CODES` in `@endora-commerce/contracts` gains `LAZY_RULE_BEHIND_LANGUAGE_REDIRECT`. A warning's sentence in the rule form and in the import report now fills its `{name}` placeholders from the warning's details.

- 6c3bd36: The not-found log and rule hit counts. The storefront reports the addresses that answered its not-found page and the redirect rules it applied; `url_redirects` keeps them per sales channel.

  - `POST /api/v1/storefront/url-redirects/telemetry` takes, for the request's channel, `{ hits: [{ ruleId, count, lastAt }], notFound: [{ path, count, firstAt, lastAt }], dropped }` — at most 2 000 hits, 1 000 paths and 64 KB, each `count` and `dropped` at most 1 000 000, 120 requests a minute per address — and answers `202` with no body. A rule's or a path's total in one request, and its dropped count, are capped at 1 000 000 after summing, and the stored counts stop at 2⁵³ − 1. A hit counts only on a rule of the channel's public map; each path is normalised again, its query dropped, and checked again with `notFoundPathAdmissible`; nothing is logged where `url_redirects.not_found_log_enabled` is off. New paths are limited per channel per five-minute window: 2 000 for a report from a trusted proxy (`TRUSTED_PROXY_*`) that carries no forwarded address, and 200 per sending address and 500 together for every other sender. Paths over a limit are counted as dropped. The log stores only the path, its counts and times.
  - Aggregates are held in Redis and written by a new five-minute `telemetry` job on the `url_redirects.maintenance` queue: rule `hit_count` and `last_hit_at` without changing the rule's version, and `url_redirect_not_found_paths` capped at 2 000 new paths per channel per run and 20 000 per channel, evicting paths requested once first and then the least recently seen. The daily maintenance run removes paths not seen within `url_redirects.not_found_retention_days`. These writes are telemetry and run outside the Command Bus.
  - `GET /api/v1/admin/url-redirects/not-found` lists one channel's entries (`channelId`, `q`, `includeDismissed`, sort by `hits` or `lastSeenAt`, cursor) with `droppedLastDay`; `POST /api/v1/admin/url-redirects/not-found/:id/dismiss` dismisses one as the `url_redirect.not_found.dismiss` Command. A rule created with `notFoundEntryId` resolves that entry in the same transaction; an entry that does not exist, or belongs to a channel the rule does not apply to, is now refused with `400 VALIDATION_FAILED` instead of `422`.
  - The admin gains a Not found tab: per channel, sorted by requests or last seen, with Create redirect, Dismiss, the include-dismissed filter and the dropped count.
  - `@endora-commerce/contracts` adds `urlRedirectTelemetryBodySchema`, `urlRedirectNotFoundQuerySchema`, `urlRedirectNotFoundEntrySchema`, `urlRedirectNotFoundListResponseSchema` with their types, and the bounds `URL_REDIRECT_TELEMETRY_BODY_LIMIT`, `URL_REDIRECT_TELEMETRY_HITS_MAX`, `URL_REDIRECT_TELEMETRY_COUNT_MAX`, `URL_REDIRECT_TELEMETRY_STORED_MAX`, `URL_REDIRECT_TELEMETRY_NOT_FOUND_MAX`, `URL_REDIRECT_TELEMETRY_WINDOW_MS`, `URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW`, `URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP`, `URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW`, `URL_REDIRECT_NOT_FOUND_PER_CHANNEL` and `URL_REDIRECT_NOT_FOUND_PATH_MAX`.

- ed3136a: A redirect rule for the cart, the checkout, the sign-in, the account and the other storefront areas a buyer cannot do without is refused on every installation, in the form, the import and an undo, and no automatic redirect starts in one. Until now they were protected only where the setting _Reserved page-slug segments_ listed them, and it is empty on a fresh installation. A source typed with its language prefix, such as `/pl/checkout`, is recognised as well, for the areas of that setting too. The refusal says why and asks for another old address.
- 5a0ebd4: The redirect tester: a list of old addresses checked against the rules or against a storefront, on the new **Tester** screen and under `/api/v1/admin/url-redirects/test-runs`.

  - **Simulate** (`url_redirects:read`) checks up to 10 000 addresses against the channel's compiled rules, rule to rule, and answers each row inline: first status, redirects followed, final address and status, and whether it is the expected one. It sends no request and saves nothing; its report downloads as a CSV built in the admin.
  - **Live** (`url_redirects:write`) requests each address from the channel's own storefront (`sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`) or a host on `url_redirects.tester_allowed_hosts`, in a run on the new `url_redirects.test_run` queue. Every redirect is checked against those two before it is followed; an allowed host goes through the platform's `outboundFetch`, which refuses private addresses not listed in `OUTBOUND_ALLOWED_CIDRS`. Requests carry no cookies, the basic credentials of `url_redirects.tester_basic_auth` go to the starting address only, and each request gets 10 seconds and 64 KiB.
  - One live run per administrator and two on the instance, at most 50 000 requests per run and five requests a second per host. Starting and stopping a run are the `url_redirect.test_run.create` and `url_redirect.test_run.cancel` Commands; runs and their rows are deleted 14 days later by the daily maintenance. `GET /test-runs/:id/results.csv` writes every cell through `csvCell`.
  - New error codes `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` and `URL_REDIRECT_TEST_LIMIT_REACHED`, with their sentences in English and Polish.

- cdb5750: The URL redirects rule list shows an entity target by its address, and no longer passes the address off as the entity's name.

  - A row of `GET /api/v1/admin/url-redirects/rules` with an entity target carries `resolvedTarget`, `[{ languageCode, location }]`: the entity's current storefront address on the rule's channel (an all-channels rule: the list's channel, else the system-default one), from its owner's address source, for the rule's language or, for a raw-path rule, each language the entity has an address in, under the language's prefix; `location` is `null` where the entity has no address there. Rows whose entity the administrator may not see carry it too; read-only former-key rows as well. `GET /rules/:id` answers an entity rule's address the same way, where it answered `null` before.
  - `targetLabel` is no longer the entity's address. It is meant to be the entity's name, which the address sources do not supply, so it is absent on every row for now.
  - `@endora-commerce/contracts`: the doc comments of `urlRedirectRuleSchema.resolvedTarget` and `targetLabel` say so; no shape changes.

- c05a398: The URL redirects rule list and the single rule read name an entity target — a product, a CMS page, a blog post or a blog category — for an administrator who may see it.

  - `@endora-commerce/contracts`: `UrlAddressSource` gains the optional `labels(ids, viewer, languageCode)`, answering the entities' names (never an address) for the ids the administrator may see under the owner's own admin read rule, the same rule as `visibleToAdmin`. `parseUrlAddressSource` refuses a `labels` that is not a method. Additive: a source without it keeps working, and its type has no `targetLabel`.
  - `@endora-commerce/mod-url-redirects`: `targetLabel` on a row of `GET /api/v1/admin/url-redirects/rules` (rule rows and read-only former-key rows) and on `GET /rules/:id` is the entity's name from its owner, asked once per entity type on a page (in chunks of at most 100 ids). The language asked for is the rule's language for a single read, and the list's `languageCode` filter for a page; otherwise the default language of the channel, else of the system-default channel. It is absent when the owner is switched off, its source supplies no names, or the entity is hidden from the caller or missing. `resolvedTarget` is unchanged. In the admin, the rule list shows the name above the target's address, and the rule form shows a stored blog post or category in its search picker by that name rather than empty.
  - `@endora-commerce/mod-catalog`: the `product` source names a product by its Global name, and answers a product visible, named or resolved from its SKU only to an administrator with `catalog:read` who sees it under the product visibility rules.
  - `@endora-commerce/mod-cms`: the `cms_page` source names a page in the language asked for (else its own name), and answers a page visible, named or resolved from its slug only to an administrator with `cms.read`. The module now declares `admin_roles` in its dependencies, whose `permissionService` answers that; `admin_roles` cannot be switched off.
  - `@endora-commerce/mod-blog`: the `blog_post` and `blog_category` sources name an entity in the language asked for (else a name it has, else its slug), and answer it visible, named or resolved from its slug only to an administrator with `blog.read`.

  Since the three sources answer `visibleToAdmin` and `resolveKeys` by those permissions, a URL redirects import naming a product, a CMS page or a blog entity by id or business key is refused, as for an entity that does not exist, for an administrator without the owner's read permission; and the export leaves out, for that administrator, the rules and kept former keys pointing at such a target.

- 0192828: `urlRedirectRuleReadPort` gains `rulesAtSources(salesChannelId, items, exceptTarget?)`, which answers, for each address asked, the redirect rules that already sit at it. Spec 214 uses it to warn when a category URL key would land on an existing rule.

  - `@endora-commerce/contracts`: the method on `UrlRedirectRuleReadPort`, and the `RuleAtSourceItem` and `RuleAtSource` types. `url_redirects` is the only module that implements the port.
  - `@endora-commerce/mod-url-redirects`: the implementation. A rule is answered when it is enabled, matches exactly, is not bound to a query, sits on the channel or on all channels, and is in the item's language or has no language. An item with no language is answered by language-neutral rules only. Paths are compared the way the channel's redirect map compares them. Rules that target `exceptTarget` are left out. Each answer gives the rule id and whether the rule applies always or only when the address is not found; it never gives a source or a target. With `url_redirects` switched off, the port answers `MODULE_DISABLED`.

- ea3b990: `GET /api/v1/admin/url-redirects/target-entity-types` (`url_redirects:read`) lists the entity types a redirect rule's entity target may name: `{ data: [{ entityType }] }`, ordered by `entityType`. They are the types registered in the address-source registry whose contributing module is switched on, so a type a later module registers is offered with no change to URL redirects, and the type of a module switched off is not. With URL redirects off the route answers `503 MODULE_DISABLED`. `@endora-commerce/contracts` adds `urlRedirectTargetEntityTypeSchema` and `urlRedirectTargetEntityTypeListResponseSchema` with their types.
- 408c11b: The admin screens for URL redirects replace the placeholder pages of the rule list and the new-rule form.

  - **Rules** (`/url-redirects`) lists the redirects with every filter of `GET /rules`, a search, a sort by source, hits, last hit or creation, and bulk turn on, turn off and delete. The filters, search and sort stay in the page address. Each row shows its health, and a rule served only to signed-in buyers who may see the target is marked so. An entity target shows its address in each language, also when the administrator may not see the entity. The rows kept by products and blog are read-only: they can be neither opened nor selected. When a health filter or the products and blog rows answer an empty page that still has more to read, the list reads on by itself, up to 20 further requests, and then offers _Search further_ rather than saying nothing matches.
  - **The rule form** (`/url-redirects/new`, `/url-redirects/:id`) checks the rule live through `POST /rules/validate`, shows a refusal about one field at that field and lists the rest with the warnings, offers to confirm hiding a live page and to flatten a chain, names a loop's rules by source and language, and saves with the rule's version. An entity target's type is one of those `GET /target-entity-types` lists, and the entity is picked with the admin kit's pickers, the global search for a type it offers, or by id.
  - **Status per channel** (`/url-redirects/status`) shows each channel's last compile, its counts against the limits and its warnings, each linking to its rule by the rule's source and language.
  - The package now declares `lucide-react` and `react-router-dom` as optional peers, beside `react`, for its admin layer.

  The not-found log and the tester keep their placeholder pages.

- 5651d98: Redirect rules now compile into a per-channel map and are answered to the storefront.

  - **Compile.** Each sales channel's rules compile into two tiers: a public map holding only what an anonymous visitor may see, and a lazy set kept in Redis and never served. A rule whose entity target is restricted, missing or unavailable is lazy, and on a channel closed to anonymous visitors every rule is lazy, so that channel's public map is empty. Rule Commands, the address sources' change events, a channel's identity, lifecycle or membership change and the settings the compile reads each ask for one delayed, de-duplicated compile per channel on the BullMQ queue `url_redirects.compile`. The map's `revision` moves only when the public map changes. `url_redirects.map.compiled.v1` is emitted when either tier changes.
  - **`GET /api/v1/storefront/url-redirects/map`** answers the request channel's public map with an `ETag` of `"<channelId>.<revision>"`, `Cache-Control: no-cache`, `Vary: x-sales-channel` and `304` on a matching `If-None-Match`.
  - **`POST /api/v1/storefront/url-redirects/resolve`** answers the lazy set for a signed-in customer on a would-be not-found page: `{ kind: 'redirect', status, location }`, `{ kind: 'gone' }` or `{ kind: 'none' }`, always `200` with `Cache-Control: private, no-store`, and never sooner than 50 ms after the request arrived. An entity target is asked of its owner with the customer's own context. An anonymous caller, no matching rule, a target the customer may not see and a spent rate limit all answer the same `none`. The limit is 60 calls a minute with a burst of 10, kept in Redis per session and, when the storefront server is listed in `TRUSTED_PROXY_ADDRESSES` or `TRUSTED_PROXY_HOPS`, per forwarded visitor address as well.
  - **`GET /api/v1/admin/url-redirects/channels`** (`url_redirects:read`) lists each channel's last compile: revision, time, rule counts, public map size, warnings and the per-channel limits in use.

  `@endora-commerce/contracts` adds `UrlRedirectMapPort` (container name `urlRedirectMapPort`: `compiledFor(salesChannelId)` and `redirectSources(salesChannelId)`, both over the public map) and `urlRedirectChannelStatusSchema` / `urlRedirectChannelStatusListResponseSchema` for the channel list.

- 3bee2d4: URL redirects can be imported and exported as a file, and an applied import can be undone.

  - `@endora-commerce/mod-url-redirects` publishes `urlRedirectRuleReadPort` (`exportRows(filter, cursor, limit)`: one page of the rules, then the former product and blog addresses as read-only rows, leaving out and counting the rules whose target the calling administrator may not see) and `urlRedirectRuleCommandPort` (`importRules(rows, { dryRun, flattenChains, fileName, language })`). Every row is validated as a save is, loops and chains are checked over the whole file and the stored rules, and a refused row is reported with its code and sentence while the other rows are applied. Each refusal and each warning is worded from the module's own bundle in the given language (English when none is given), beside its unchanged code. An apply is one `url_redirect.import` audit entry; a dry run writes nothing.
  - The import and its undo take `url_redirects:rules` alone, so a file of 50 000 rows no longer exceeds the database's lock table. Under that lock the apply re-checks what was saved since the file was checked: a redirect whose old address differs from a row's only in capital letters on a channel that ignores case, or one that takes the channel over its limit, refuses the apply; an undo leaves such a rule as a conflict. A writer that cannot take the lock within 5 s — a single save while an import is applied — answers `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`. The module now declares `_i18n`, which cannot be switched off.
  - `GET /api/v1/admin/url-redirects/imports` lists the applied imports, newest first, and `POST /api/v1/admin/url-redirects/imports/:id/revert` undoes one as one `url_redirect.import.revert` Command: created rules are deleted and changed or deleted ones put back, except rules changed since, which are answered as `conflicts`. A second undo answers `409 URL_REDIRECT_IMPORT_NOT_REVERTIBLE`.
  - The admin gains an Imports tab beside Rules and Status per channel, with the undo.
  - `@endora-commerce/contracts` adds the port interfaces `UrlRedirectRuleReadPort` and `UrlRedirectRuleCommandPort`, `UrlRedirectImportRulesOptions`, `urlRedirectImportQuerySchema`, `urlRedirectImportSummarySchema` and its list response, `urlRedirectImportRevertResultSchema`, `URL_REDIRECT_CSV_COLUMNS`, `URL_REDIRECT_IMPORT_ROWS_MAX` (100 000), `URL_REDIRECT_IMPORT_REPORT_ROWS_MAX` (5 000), an optional `message` (the refusal in the request's language) and an optional `warningMessages` (`{ code, message }` per warning) on `UrlRedirectImportReportRow`, an optional `language` on `UrlRedirectImportRulesOptions`, the error codes `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` and `URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`, and `answeringRuleIds(map, request)`, which names every rule of a compiled map that alone would answer a request.

- 20ae0f3: URL redirects: one spelling of an accented address, one answer to "is this rule on a live page", and a tester that tells its results apart (#3147, #2896, #3131).

  - **Accented letters.** An address whose accented letters are written as a base letter followed by its accent (Unicode NFD) and the same address in composed letters (NFC) are one address. Both reach the redirect, and two old addresses that differ only in this are one: the second is refused as taken, an import updates the stored rule. The same form is used by loops and chains, automatic redirects, the not-found log and the tester. A rule stored in the decomposed form matches both spellings after its channel's next compile. Targets are sent as they were typed.
  - **Live pages.** The rule form, the import, the compile and `rulesAtSources` decide by one function whether a rule is on a live page, and it follows the request-time matcher. A rule without a language at a prefixed address (`/en/lamps`) is now reported over that page when it is saved, not only on _Status per channel_. A rule at an address the storefront only redirects from is no longer reported as hiding the page; an _only if not found_ rule there does not apply while the page exists, and the form warns with the new `BEHIND_REDIRECT_TO_LIVE_PAGE`.
  - **Rule form.** It warns with the new `TARGET_NOT_A_PAGE` when no page is at the target path; the rule can still be saved. A loop is described once, a refused save does not repeat a refusal already listed, and the option for chains is named as in the import: _Point chains at their final page_.
  - **Tester.** An address without an expected one is no longer _Passed_: it is _Redirected_, _Removed (410)_, _No redirect rule_ or, in a live run, _Not redirected_. A line that is not an address is reported as such, and a live run sends no request for it.
  - `@endora-commerce/contracts`: `urlRedirectSimulateResponseSchema` adds the outcomes `redirected`, `gone`, `no_rule` and `not_an_address`, and the counts `redirected`, `gone`, `noRule` and `notAddresses`; live results add `redirected` and `not_redirected`; new exports `isTestableAddress`, `URL_REDIRECT_TEST_NOT_AN_ADDRESS` and `STOREFRONT_PAGE_SEGMENTS`.

- 7c5bfd7: New module `@endora-commerce/mod-url-redirects` (module id `url_redirects`, on by default): redirect
  rules per sales channel and language — exact, prefix and segment-pattern sources, statuses 301, 302,
  307, 308 and 410, and targets that are a storefront path, an allowed `https://` address or an entity
  (`kind: 'entity'`, resolved through the `urlAddressSourceRegistry` other modules contribute to). This
  release ships the rules themselves: the admin API under `/api/v1/admin/url-redirects/rules` with its
  validation and check-url endpoints, the `url_redirect.create`, `.update`, `.delete` and `.bulk_update` Commands, the
  `url_redirects:read` and `url_redirects:write` permissions, four command-palette actions and the
  module's settings. A source that looks like a regular expression is refused with
  `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`; patterns use `*` and a trailing `**`.

  `@endora-commerce/contracts` adds `url-redirects.ts` (the admin API, CSV row, compiled map and lazy
  resolve schemas, the `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` events and the
  `UrlAddressSource` contribution shape), the pure matcher `@endora-commerce/contracts/url-redirect-matcher`
  (`matchRedirect`, `normalizeRequestPath`, `normalizeSource`, `validateTarget`, `trailingSlashRedirect`,
  `notFoundPathAdmissible`, `looksLikeRegex`, `looksLikeSecretSegment`), the `URL_REDIRECT_*` error
  codes, and `'Signpost'` in `KnownIconNameSchema`; `@endora-commerce/admin-kit` draws it.

- 6cdd229: A URL redirects file no longer needs a `target_type` column: without it, a target beginning with `/` is read as a path and one beginning with `http://` or `https://` as a full address, with the checks a row that names the type meets. Any other target is refused for its row with `TARGET_TYPE_REQUIRED` and a sentence that names the column and its values; before, every such row was refused for its `target`. `urlRedirectCsvRowSchema` accepts a row without `target_type`, and `importRules` reads the type. An explicit `target_type` is read as before.

### Patch Changes

- 9f3494e: The compiled map marks automatic rules. The reference storefront checks its copy of the map before it follows one, and sends it with `private, no-store`: a page that returns to its former address is served there again within a few seconds, and no browser keeps the redirect that led away from it.
- 99fdac2: The rule list's bulk delete confirmation (`bulkDelete.confirm`, English and Polish) now says what the delete does: visitors to the deleted addresses stop being redirected within a minute. It still says the delete can be undone for 180 days under **Bulk deletions**.
- 517ddeb: Automatic redirects now pick up a change event for the entities that event names, not for every entity of the type. The ids come from the address source's `changedIds`. Named ids are re-checked together with the entities whose address includes theirs. An event that cannot move an address queues no re-check. A source without `changedIds`, or one that cannot say, is still re-checked in full. With CMS pages, a block, template, hook or asset edit no longer starts a pass over every page, and a page edit re-checks only that page and its descendants. The pass every 15 minutes is unchanged.
- b1cd0d5: `GET /api/v1/admin/url-redirects/channels` names the rule behind each compile warning. Each entry of a channel's `warnings` is now `{ ruleId, code, sourceDisplay, languageCode }`: the rule's source as written and its language (`null` for a raw-path rule), read from the rule as it is stored now. Both new fields are `null` on a channel-level warning, which has no rule, and for a rule deleted since the compile. `urlRedirectChannelStatusSchema` in `@endora-commerce/contracts` gains the two fields.
- 2c7a203: The name of an imported URL redirects file is cut to 255 characters without splitting one, so a long name with emoji no longer ends in a broken character.
- 8bc3c27: A redirect target whose path has a `.` or `..` segment is no longer sent or saved.

  - **Matcher.** `validateTarget` and `httpsTargetHost` refuse a path target with a `.` or `..` segment, written plainly or percent-encoded (`%2e`, `%2E`), and an `https://` target whose path has such a segment or starts with `//`. A browser resolves such a segment against the address the visitor asked for, so `/..//example.com/x` would lead to another site. `pathHasDotSegment(target)` is exported beside them. `/a/..b`, and dots in the query or fragment, are unaffected.
  - **Saving a rule.** Such a target is refused with `URL_REDIRECT_TARGET_INVALID` and `details.reason: 'dot_segment'`; an `https://` target whose path starts with `//` with `URL_REDIRECT_TARGET_OFFSITE`. A rule saved earlier with such a target is left out of the compiled map and does not answer.
  - **Reference storefront.** The middleware gives no rule answer when a location, resolved against the request's URL, is a path starting with `//` on the request's origin; the request goes on as if no rule matched. A permanent rule answer carries `Vary: X-Sales-Channel`. A rule answer to an address the language redirect would first send to a language chosen by `Accept-Language` or the language cookie carries `Vary: Accept-Language, Cookie` and `Cache-Control: private, no-store` when the channel's map holds a language rule. The lazy helper refuses the same locations. Upgrading a storefront built from the reference: take `middleware.ts` and `lib/redirects/lazy-resolve.ts`.

- 14f832c: The storefront's redirect lookup never answers sooner than its fixed minimum time: a timer that fires a fraction of a millisecond early is waited out.
- 662db51: `GET /api/v1/admin/url-redirects/rules` bounds the work of one request where a filter is applied after the rows are read.

  - **`health`** (any value but `disabled`): one request reads at most 5 000 of the rules the other filters leave, in the requested order, and reads the last compile once for the filter and the answer alike, so every row answers the health it was filtered by. A page may hold fewer rows than `limit`, or none, while `nextCursor` is not `null`; follow it to go on.
  - **`origin=product`** and **`origin=blog`**: one request asks the owners for at most 10 pages of 200 former keys, so a selective `q` or `targetEntityId` no longer reads every page at once. Here too a page may be short or empty with a `nextCursor`.

- 544f9ef: `urlRedirectRuleReadPort.rulesAtSources` now compares a rule with no language against the item's page path in the browser, which is where the storefront matches such a rule. A rule with a language is still compared against the item's logical path.

  - `@endora-commerce/mod-url-redirects`: for an item asked in a language, a rule with no language is answered when its source is that page's path in the browser. That path is the logical path under the language's prefix where the channel prefixes that language, and the logical path itself for an unprefixed default language. Take a channel that serves Polish unprefixed and English under `/en`, and an item (`en-US`, `/c/cordless`). A rule with no language at `/en/c/cordless` is now answered for that item. A rule with no language at `/c/cordless` is answered only for the Polish item (`pl-PL`, `/c/cordless`). An item with no language is compared as given. An item in a language the channel does not serve is answered by rules in its language only.
  - `@endora-commerce/contracts`: the doc comment of `UrlRedirectRuleReadPort.rulesAtSources` states which path each kind of rule is compared against. No type changes.

- a123ae8: The module page describes how redirect rules answer on the reference storefront, which now applies them.

  - **In force within about 15 seconds.** The storefront reads each channel's public map from `GET /api/v1/storefront/url-redirects/map` and asks again at most every 15 seconds, with `If-None-Match`. A rule answers before the language redirect, the sign-in page of a closed shop and the blog's own redirects, so an old address takes one redirect. A permanent answer carries `Cache-Control: public, max-age=3600`, a temporary one `private, no-store`.
  - **`410`** answers the new page `/gone` (_This page no longer exists_, English and Polish) with status `410` and `X-Robots-Tag: noindex`. Only a `410` rule reaches it; a request for `/gone` itself answers the ordinary not-found page.
  - **Trailing slash.** An address ending in `/` is matched without it, in one redirect. With no rule the storefront sends the same `308` to the address without the slash as before.
  - **Rules only some buyers may follow.** On a would-be not-found product, category, blog or CMS address, a signed-in buyer's request asks `POST /api/v1/storefront/url-redirects/resolve` once: a `301` or `308` rule answers `308`, a `302` or `307` rule `307`. Negative answers are kept for 60 seconds per channel, address and session.
  - **Off.** With the module off, or on with no rule, the storefront answers every address as it did before.

  Upgrading a storefront built from the reference: take `middleware.ts`, `lib/redirects/`, `app/gone/page.tsx`, the `content.gone` messages in `lib/i18n/messages/content.ts` and the four routes that now call `notFoundOrRedirect()` (`app/(catalog)/c/[slug]/page.tsx`, `app/(catalog)/p/[slug]/resolution.ts`, `app/(content)/[...slug]/page.tsx`, `app/blog/[[...slug]]/page.tsx`); set `skipTrailingSlashRedirect: true` and the `/cms` redirects in `next.config.js`; add `'gone'` to `RESERVED_TOP_LEVEL_SEGMENTS` and `LANGUAGE_NEUTRAL_SEGMENTS` in `app/reserved-segments.ts`, and to the deployment's `cms.reserved_slug_segments` setting if you maintain one. A CMS page whose slug is `gone` is no longer reachable at `/gone`: search each channel's CMS page list for the slug `gone` before upgrading and give such a page another slug.

- 5beb916: Redirect rules: fixes from the review of the rule core.

  - **A loop a change would put in force is refused.** If moving a rule's old address, switching a rule off or deleting it would hand an address to another rule that closes a loop, the change is refused with `409 URL_REDIRECT_LOOP`. The check walks both the rules that sent visitors to the old address and the old address itself, so a loop through a pattern rule's `$1` target or through a keep-the-rest prefix is found too. This applies to `PATCH`, bulk disable, bulk delete and `DELETE`. `details.ruleIds` and `details.sources` name every rule of the loop, each source as the operator wrote it (`sourceDisplay`) with its `languageCode`, and the sentence lists those old addresses, a language rule's followed by its language. Deleting or switching off the loop's own rules in the same bulk action clears it.
  - **The loop check also covers narrower rules the changed rule was answering for.** When a rule that answered an address ahead of a narrower one (for example a channel prefix ahead of an all-channels exact rule) is moved, switched off or deleted, the narrower rule's address is walked too, and a loop it closes is refused with `409 URL_REDIRECT_LOOP` like any other.
  - **A loop that was already in force says so.** A change that would lead visitors into a loop formed only by rules it does not change, and in force before it, is still refused with `409 URL_REDIRECT_LOOP`. The refusal now carries `details.preexisting: true` and `details.code: 'preexisting'`, which selects its own sentence (`errors.URL_REDIRECT_LOOP.preexisting`, en and pl): the loop already exists, its old addresses are listed, and it is to be fixed first.
  - **`?lang=` on a redirect target is read as the storefront reads it.** On an address without a language prefix, a `lang` parameter naming a channel language sends the visitor to that language, so the loop and chain checks and `POST /rules/check-url` now match the address in that language instead of the default or every language.
  - **The loop check stays bounded when every hop fans out over several languages.** One walk takes at most 1 000 steps across its language branches; a walk that reaches that bound is refused as `409 URL_REDIRECT_LOOP`.
  - **A keep-the-rest prefix followed by an exact or pattern rule is refused** as `409 URL_REDIRECT_CHAIN` with `details.unflattenable: 'keep_remainder'` (and `details.code: 'keep_remainder'`, which selects its own sentence), even with `flattenChains: true`. Its bare old address would take two redirects, and flattening would break every longer address. Nothing is reported when a more specific rule answers the bare address.
  - **A change that leaves a keep-the-rest prefix into an exact or pattern rule is warned about.** Moving, switching off or deleting a rule can hand a keep-the-rest prefix's bare old address, or its target, to a rule that is not a prefix. That chain is refused on a save, but a removal is refused only for a loop, so `POST /rules/validate` reports the new warning `KEEP_REMAINDER_CHAIN_LEFT` with `details.ruleId` and `details.chain` instead. `@endora-commerce/contracts` adds the code to `URL_REDIRECT_WARNING_CODES`.
  - **Turning `url_redirects.case_sensitive` off** now takes the rules' lock inside the settings write, so it can no longer race a redirect saved with a case variant. A redirect save holding that lock reads `case_sensitive` on its own transaction, past the settings cache, so it sees a value committed a moment earlier even before the cache has dropped the old one.

- 38e18fc: The module page (`docs/url-redirects.md`, English and Polish) is complete: which rule answers an address when several match, what the statuses mean, what the public rules never contain, how repeated slashes are answered and how to collapse them at an nginx proxy, the two cases that still take two redirects, that nothing is purged while the module owning the pages is off, that a rule only some buyers may follow is counted by the backend, and that `targetLabel` now carries the names of products, CMS pages, blog posts and blog categories.
- 9ee4058: The redirect form says what a rule without a language covers. The option _Any language (address as sent)_ is now _None (address exactly as sent)_, and the text under it says that `/old-page` without a language does not cover `/pl/old-page`; the help beside the field gives the whole rule and says to add one redirect per language. Which addresses a rule matches is unchanged.
- a6cbea7: An "Only if not found" redirect that waits because the storefront sends its address on to a page that exists now says so in the redirects list (issue #2896): its health is `behind_redirect_to_live_page`, "Waiting: this address leads to a page". Until now the list said _Waiting: a page lives here_ also there, while the rule form told the two states apart. Nothing changes in which redirects are in force. A client that lists the health values by name gets one more.
- beae4b4: The documentation describes the sitemap index as it ships, in English and Polish.

  - **`@endora-commerce/mod-seo`** — the SEO page describes the index and its files, their names and limits, what is listed per type and where each type's `lastmod` comes from, the channels without a sitemap, the cache headers, the storefront host check and the `x-sitemap-request-host` header, `robots.txt` and `llms.txt`, the custom-storefront routes, the log events behind the SEO screen's messages, and contributing a sitemap source. Its off-state section warns that switching SEO off withdraws every channel's sitemap and the `Sitemap:` line in `robots.txt`. The `llms.txt` example no longer lists the search page.
  - **`@endora-commerce/mod-catalog`** — the product detail's `paths.xDefault`, and when it is `null`.
  - **`@endora-commerce/mod-cms`** — switching CMS off keeps the sitemap, without CMS pages.
  - **`@endora-commerce/mod-sales-channels`** — the _Storefront URL_ setting, and that a channel without a storefront address advertises no sitemap.
  - **`@endora-commerce/mod-url-redirects`** — the sitemap files among the addresses a rule may not use, and one backend sitemap in place of two.

- 0d34baf: The `category` address source that `catalog` contributes to `url_redirects` follows the sales-channel category rule: a channel with category assignments shows a category only when it and every one of its ancestors are assigned there, and a channel with none shows every category. A category a channel does not show has no address there.

  - `@endora-commerce/mod-catalog`: `compileAddresses`, `visibleAddress`, `addressesOf` and `listAddresses` answer a category only on the channels that show it, and `classifyPaths` no longer answers `live` for the path of a category the channel does not show, so a manual rule from that path is served while the storefront answers `404` for the category. A category that a channel stops showing, or shows again, has not moved: no automatic redirect is recorded for it. The source now also names `sales_channels.membership_changed`. Its `changedIds` answers `'*'`, the whole type, for a category's membership change and for `category.deleted.v1`, because either can switch the channel between showing every category and showing only the assigned ones. It answers `[]` for another member type's membership change. `classifyCategoryPaths` takes an optional `scope`, as `listCategoryStorefrontPaths` does.
  - `@endora-commerce/mod-url-redirects`: a membership change that an address source names asks for the reconcile of that source's type, and compiles only the channel the change names, as any membership change does, rather than every channel.

- a9dda6f: A redirect rule follows the switch of the module that owns its target. A rule that points at a CMS page, a blog post or another module's entity stops applying when that module is switched off, instead of sending visitors to an address that is not found, and applies again when the module is switched back on, also when another rule was saved in between. The serving maps are dropped on each change and compiled on the next read.
- 9db008f: A module switched from the command line while no backend process runs is now noticed when the backend starts: each channel's serving copy of the redirect map records the address-source owners it was compiled with, and a process that starts drops the copies compiled with other owners than the ones switched on, so the next read compiles them (issue #3113). A rule whose target's module was switched off during an upgrade stops applying, and one whose target's module was switched back on applies again, without saving a rule. A copy written before this release is compiled once more after it. When the record cannot be read, the start goes on as before, with a log line.
- 3360bab: Links to the import centre open it at the matching card: redirects, SEO metadata and, from the home screen, stock. _Import a file_ on the list of redirect imports is shown only to a role that may import redirects (#3130).
- 6916ca9: Wordings of the admin:

  - _URL redirects_: the target type of a filter landing page is named _Filter landing page_ / _Strona filtrów_; its code was shown. The Polish Modules screen calls the module _Przekierowania URL_, as every other screen does.
  - _Import profiles_: the examples of a file locale read `en-US` and `pl-PL`. `en_US` is accepted as before.
  - Counts that read _product(s)_ or _produkt(ów)_ (undoing a bulk edit, the prompt actions panel, two messages of _Settings → Cache_) name the thing and give its number. The keys are the same, so an operator's own text for them still applies.
  - Page builder: the hint under _Scope settings_ says what it refers to, and three Polish labels are clearer.

- f859d8e: Polish: the dialog that undoes an SEO metadata import gives its counts as _Usunięte nadpisania do odtworzenia: 0_, which also reads right when there is nothing to restore. In the redirect form, the hint under _Kanał sprzedaży_ fits on a phone.
- bdcdf49: The module documentation now says that the former keys products and blog posts keep themselves, listed with the health `kept_by_owner`, do not redirect while the `seo` module is off, and that after `seo` is switched the storefront can keep the previous answer for a product's former key for a little over a minute.
- 5144b28: The page a `410` rule answers is now in the page's language: the address's language prefix, else the
  sales channel's default language, the same as the document's `lang`. Before, an address without a
  language prefix asked for with no `Accept-Language` header was answered in English under a Polish
  `lang`. The module documentation says so.
- a5ee4d5: A redirect saved without the page it points to moves the focus to the page picker, as an empty old or new address already does. The tester's message about the storefront address names `http://` beside `https://`; both were accepted.
- 0deaa37: - Saving a redirect with an empty source or target names each empty field and sends nothing. The save answered "Request failed validation." in English and named no field.
  - A live test without a complete storefront address says so at the field, and a live test that cannot start leaves the last report on screen.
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

# @endora-commerce/mod-seo

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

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

### Patch Changes

- 5a83c48: A shortened page title or description leaves no comma or dash before its ellipsis, nor half of an
  emoji.
- 79e93a5: On a phone, the sitemap table of the SEO screen fits without scrolling sideways: a channel's state and last build stand in a line under it, its address and figures in the opened row, and each file's type and figures under its name. The robots.txt and llms.txt previews offer sales channels by their names.
- 8e478cc: The question before an undone SEO import names removed overrides only when the import removed some.
- 4ada2f5: The sitemap's file list names the type of the landing pages' files, _Filter landing pages_, in the language of the panel. It showed the code `landing`.
- b89c87f: Texts that were cut off in the admin now fit, on a phone too: the product search's placeholder, shown in every product picker, and three hints of the redirect form. How the old address is normalised is now said in the help beside its label. The product picker on the SEO screen has a name for screen readers instead of its placeholder.
- d7d5ae9: A categories import that changes the name, parent, order or visibility of an existing category is now followed by the shop at once, as a save in the category editor is. Before, the category pages, the lists and the menus showed the old state for several minutes, and the search index kept it until the next full reindex. The import announces `category.updated.v1` once for each category that really changed; a file that repeats what the categories hold announces nothing. The search index, the price surface and the page directives answer the whole import once instead of once per category.
- 899b3f0: A categories import now announces `category.created.v1` once for each category it creates, as the admin panel does. When two category changes are saved at the same moment, each save is answered only once its own prices are marked and its cached pages are dropped.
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
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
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

## 0.117.0

### Minor Changes

- e43f928: The sitemap leaves out addresses that URL redirects would redirect.

  - **Filter.** With `url_redirects` present, the per-channel sitemap omits every address a public redirect rule in force on the channel would redirect or answer `410` for, in that language only. The generator asks `urlRedirectMapPort.redirectSources` once per generation. A live page that is the source of a rule whose target only some signed-in buyers may see stays listed: that rule is not in the public map and never applies to a live page.
  - **Staleness.** `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` each mark every channel's cached sitemap stale, so the next request rebuilds it.
  - **Off.** While URL redirects is off, or on an instance without it, every address is listed as before. The manifest declares the edge as `nonBindingDependencies` kind `degrades-without` on `urlRedirectMapPort`.

- 005a6a2: The products import can write the robots directive and the canonical page (spec 220). No import file has these columns yet: the file adapter that reads `SEO_PRODUCT_FILE_COLUMNS` comes with spec 216.

  - `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` has the rows `seo:robots` and `seo:canonical`, both refusing `NULL`. `readSeoPageRobotsCell(cell)` reads a robots token in any letter case.
  - `@endora-commerce/mod-seo`: a check for each column, refusing one cell at a time as `invalid_robots` or `canonical_*`. The SEO screen, the product save and a file refuse a canonical cell through the same check. `seoProductMetaWritePort` stores `robots` and `canonical` beside the five metadata fields. A product change drops the cached directives of the product's page only when its robots directive or canonical changed, not on every SEO change.
  - `@endora-commerce/mod-import-export`: the import report has a sentence for each of these refusals (English and Polish).

- 16f6eaa: The import/export files carry each page's robots directive and canonical page (specs 216 and 220).

  - `@endora-commerce/contracts`: `SEO_META_SHEET_VALUE_COLUMNS` has the rows `robots` and `canonical`, after `ogImageUrl`; both refuse `NULL`.
  - `@endora-commerce/mod-import-export`: the SEO metadata sheet exports and imports the two columns, and the products file's `seo:robots` and `seo:canonical` are documented.
  - `@endora-commerce/mod-seo`: an import of the sheet and its undo write the two values, restore them, and announce the pages they changed, with every page that names one of them as its canonical page, through `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`. An undo made while CMS is off names no key for a CMS page instead of failing.
  - `@endora-commerce/mod-seo`: the storefront is told of up to 1 000 changed pages in one call instead of 200, which shortens a large import.

- 1a230ce: Per-page robots directives and canonical overrides: stored, resolved, readable by a storefront and editable by an operator.

  `@endora-commerce/contracts`:

  - The package root now exports `seo-page-directives` and `seo-page-head`, so `resolvePageHead`, `parseSeoCanonicalOverride` and the rest are importable from `@endora-commerce/contracts` as well as through their subpaths.
  - `ERROR_CODES.SEO_CANONICAL_INVALID`, answered `422` by an admin write whose canonical override is refused; `seoCanonicalInvalidDetailsSchema` / `SeoCanonicalInvalidDetails` is its `details`: `{ reason }`, a `SeoCanonicalProblem`, `target_self` (the page names itself) or `target_missing` (the named page does not exist). The reason is `@extensible unknown values: show the cell as refused, without a reason.`: keep a default branch.
  - `upsertSeoMetaOverrideRequestSchema` accepts two optional members: `robots` (a `SeoPageRobotsToken`, `null` = inherit) and `canonical` (the override as one string: `self`, `<entityType>:<uuid>` or a storefront path; `null` = inherit). A request without them is unchanged.
  - `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)` → `seo:directives:<type>:<id>`, the tag a storefront keeps a page's directives under; `seo` revalidates it when they change.

  `@endora-commerce/mod-seo`:

  - `PUT /api/v1/admin/seo/meta/:entityType/:entityId` saves `robots` and `canonical` for a category or a CMS page beside the other fields, and refuses a malformed, unsafe, query-carrying, protected or over-long path, a page naming itself, or a named page that does not exist with `422 SEO_CANONICAL_INVALID`. A product is still saved with the product only. The audit entry's `before` / `after` carry `robots` and `canonical`.
  - `GET` on the same route answers, additively, `override.robots`, `override.canonical` and `directives: { robots, canonical, status }`, where `status` says per sales channel serving the page whether its canonical override applies there, and why not (`SeoDirectiveStatus`).
  - `GET /api/v1/storefront/seo/directives/:entityType/:entityId?language=` answers a product's, category's or CMS page's directives on the request's sales channel: the robots pair, the address of an active canonical override, and the language versions left out of the sitemap and the alternates. Its members map onto `resolvePageHead`'s `directives`. `404` for a language or a page the channel does not serve; `503 MODULE_DISABLED` while `seo` is off. The sales channel's access rule applies, as on the meta read beside it.
  - A canonical override applies when the page it names exists, is open to an anonymous visitor on the channel in that language, is not `noindex`, has no canonical override of its own and is not the source of a public URL redirect; a storefront path applies in its own language only. A page's own `noindex` always wins.
  - New admin components for the product tab and the SEO screen to place: `RobotsSelect`, `CanonicalTargetField`, `DirectiveStatusList` and `NoindexCanonicalWarning`.
  - Switching `seo` off withdraws every page's own directives too; nothing is deleted. Database migration `Migration20261222T185627SeoPageDirectives` adds five nullable columns to `seo_meta_overrides`; existing rows are unchanged.

- 4cab802: **Breaking.** `SeoProductMetaPort` gains the required method `readDirectivesScoped(productId, scope)`, and each row `listScopesForProduct` answers gains the required `directives` (an empty array for a scope with no page directive). An implementation or a test double of that port outside this repository no longer compiles until it has both; a caller needs no change.

  A product's robots directive and canonical override, at Global, a sales channel or a channel language, saved with the product.

  `@endora-commerce/contracts`:

  - `SEO_PRODUCT_DIRECTIVE_FIELDS` (`robots`, `canonical`) and `SeoProductDirectiveField`, a field set of its own beside `SEO_PRODUCT_META_FIELDS`; `PRODUCT_FIELD_SCOPE_SETS` gains `seo:robots` and `seo:canonical` (Global, Channel, Channel × language, no empty override); `FieldPath` is unchanged (the two ports that answer it carry no page directive).
  - `scopedValueChangesSchema.seo` (the product scoped-values save) accepts `robots` (a `SeoPageRobotsToken`) and `canonical` (a canonical cell, as written) in the scoped write encoding. A `null` (empty override) is refused `not_emptyable`, `{ inherit: true }` at Global `inherit_at_global`; at Global, _Index, follow_ and `self` stand for no directive.
  - `SeoProductMetaWritePort.readWithin` / `applyWithin` accept the two fields (`SeoProductWritableField`). A canonical cell with a problem, one naming the product being written, or one naming a page that does not exist is refused `422 SCOPED_VALUE_INVALID` with `details.fields[] = { field: 'seo:canonical', reason: 'invalid' }` and `details.code` `canonical_<reason>` (a `SeoCanonicalProblem`, `target_self` or `target_missing`). A row is deleted only when every column, the directives included, is empty.
  - `SeoProductMetaPort.readDirectivesScoped(productId, scope)` → `SeoProductDirectivesScoped`: the two fields' scoped views (the canonical as its cell) and the canonical override's `SeoDirectiveStatus[]` on the scope's channels.
  - `SeoProductMetaPort.listScopesForProduct` answers, additively, each row's `directives`.
  - `SeoDirectiveStatus.pageNoindex` (optional): the page's own robots directive in force there is `noindex`, so an active canonical has no effect. The editors show such a row as not applying.

  `@endora-commerce/admin-kit`:

  - `CategorySelect` and `CmsPagePicker` accept the optional `invalid` and `ariaDescribedBy`, as `ProductPicker` does, so a host can tie its error to the field.

  `@endora-commerce/mod-seo`:

  - `GET /api/v1/admin/seo/meta/product/:entityId` answers, additively, `directives: { scoped: { robots, canonical }, status }`.
  - The product editor's SEO tab has an _Indexing_ group: the robots directive and the canonical page at the editor scope, where the canonical applies per channel and language, and a warning when a `noindex` page names a canonical page.
  - `CanonicalTargetField`'s `onChange` reports `undefined` for an unfinished choice (a kind with no page picked, an emptied path), so a host keeps what it had rather than reading it as _Not set_.
  - A refused robots directive or canonical page is shown on its own field, and the status list says when it shows saved settings while a change is staged.
  - A path canonical held by a page now names that page's own address, not the path as typed: another letter case or a trailing slash no longer puts a redirecting address into the page head. The stored path is not rewritten.
  - Duplicating a product does not copy the two settings.

  `@endora-commerce/mod-catalog`:

  - The product save writes `seo.robots` and `seo.canonical` through `seo` in its one transaction and audit entry (`seo:robots@<scope>`, `seo:canonical@<scope>` cells); `product.updated.v1` names `seo`, as for the other SEO fields. With `seo` off such a save is `503 MODULE_DISABLED`.
  - The scope overview lists the two fields; `SCOPED_VALUE_INVALID` has a sentence per canonical refusal token.

- 4efdd33: The SEO screen's editor of a category or CMS page has an _Indexing_ section per language: the robots directive and the canonical page of the language row, saved with its metadata by `PUT /api/v1/admin/seo/meta/:entityType/:entityId`.

  - Only what the operator changed is sent, the metadata fields included: a save never re-checks a stored canonical, and never writes an old title or description over one somebody else has saved since.
  - A canonical refused with `422 SEO_CANONICAL_INVALID` shows its `details.reason` beside the field; an unknown reason is shown as refused, without a reason. After a refusal the screen says that nothing was saved, and the focus moves to the refused control.
  - A warning when a `noindex` page names a canonical page; where the canonical applies, per channel and language, from the `GET`'s `directives.status`, and an alert when the CMS page is the home page, whose directives have no effect; where it is the home page on some sales channels only, the alert names them. The two fields are stacked, without source badges: the screen edits one row.
  - While the form has unsaved changes the status list says it shows the saved settings; a validation refusal of `robots` is the robots select's error, worded by the screen (`directives.problem.robots_invalid`), not by the server.
  - _Use inherited_ names the two directives among what it removes. Without `catalog:write` the section is read-only.
  - New bundle keys `directives.screen.title`, `.hint`, `.home`, `.homeOn`, `.refused`, `.readOnly` (English and Polish).

  In both directive editors (this screen and the product editor's SEO tab):

  - The robots choices say what they do in plain words, with the stored token in brackets (`Keep out of search, follow links (NOINDEX, FOLLOW)`).
  - `CanonicalTargetField`: a refusal under _This page_ or _Not set_ is the kind select's error (`aria-invalid`, `aria-describedby`) rather than a paragraph beside it.
  - A kind of canonical page chosen without its page or path says that nothing is chosen yet and the saved setting stays (new key `directives.canonical.pending`).
  - The product tab's _In force here_ note names an inherited canonical page by its name (new key `directives.canonical.named`).
  - No channel id is shown while the channel names load: one placeholder row per status row, in a busy region (`DirectiveStatusSkeleton`).
  - A refused robots choice reads `directives.problem.robots_invalid` in the product tab too.
  - `CanonicalTargetField` takes `source` and shows where the canonical in force comes from, as `RobotsSelect` does. Both take `describedBy`, and both badges describe their control, as the product tab's _In force here_ notes do.
  - `DirectiveStatusList` takes `labelledBy`: the host's heading names the list instead of a second copy of its text.

  `@endora-commerce/mod-catalog`: the Polish label of the scope overview's robots field is _Dyrektywa dla robotów_, the name the SEO editors use.

  In Polish, the _Default robots_ setting is named _Domyślna dyrektywa dla robotów_ (`settingLabels.seo.default_robots.name`), and the texts that quote it follow.

- 7f4bfee: The SEO screen opens read-only with `catalog:read`, and the status list names the page a typed canonical path leads to.

  - `GET /api/v1/admin/seo/meta/:entityType/:entityId` accepts `catalog:read` or `catalog:write`. For a `cms_page` it also takes `cms.read` or `catalog:write`, because the answer carries the page's own texts, a draft's included. `PUT` and `DELETE` keep `catalog:write`.
  - The screen's route, sidebar entry and palette action follow `catalog:read`. Without `catalog:write` every field is disabled, neither Save nor _Use inherited_ is offered, one sentence says why, and the sitemap card, whose requests take `catalog:write`, is not shown.
  - In both directive editors the status list says _Resolves to <type> “<name>”_ for a typed path held by a page. Each page is asked for once however many channels and languages lead to it. While the name loads, or where it cannot be read, the sentence with the type stays.
  - `SeoDirectiveStatus.channelCode` (optional): the sales channel's code. The status list shows it to an administrator without `sales_channels:read`, who saw the channel's id before.

- 15958b1: `SitemapSource` gains the optional `entitiesAtPaths(channel, items)`: which of the source's entities holds each (language, logical path) on the channel, as its current address (`live`) or as a former key its owner still redirects (`former`), keyed by `addressClassKey`. It applies no availability and no audience. A source that does not implement it is unaffected; its paths stay unverified. The built-in `products`, `categories` and `cms` sources implement it over the same lookups their URL address sources already run for `classifyPaths`.

  SEO now checks a path canonical override against these sources every time it is evaluated. A path that is a page's current address on that channel and language is evaluated as that page, with every reason that can make it inactive. A path that is a former key reports that the target redirects. A path that no page holds stays active and unverified. Whether a path is the page's own address is now compared as the storefront router compares paths: letter case, trailing slash, percent-encoding and the default language's prefix are ignored. The stored path is never rewritten.

  The editors' status list can name the page a path resolves to. When a product, category or CMS page changes, the storefront's cached directives of every page that names it by identity are dropped at once; a change of a product's own SEO fields also drops its own.

- 328a41f: The sitemap leaves out the language versions a page's directives exclude.

  `@endora-commerce/mod-seo`:

  - A language version of a product, category or CMS page whose own robots directive is `noindex` there, or whose canonical override is in force there, is no longer listed in the channel's sitemap, and is not named as an alternate or as `x-default` of the page's other versions. The other versions stay listed. It applies to every sitemap source that declares a `seoEntityType`, whichever module registered it; a source without one is listed as before. The CMS page chosen as home is listed only as the home page, where its directives have no effect.
  - The answer is the one the storefront directives read and the admin status give, evaluated once per rendered part: one query for the part's override rows that hold a directive — the only cost of a part where none does, which renders byte for byte as before — then one owner read per target type, one `entitiesAtPaths` call per answering source and one `redirectSources` call.
  - A directive change (`seo.page_directives.changed`) marks the written page and every page naming it at the present sitemap sources of their type, on the event's channels, so their parts are rendered again within the sitemap's entity bound (2 minutes). A change of a canonical target's own address or availability is reported for the target only; the pages naming it follow at the next full build or the 6-hour refresh.
  - Switching `seo` off still serves no sitemap; once it is on, the stored directives apply again.

- 928318b: The SEO screen's sitemap card shows each channel's sitemap files, the state of its build and every problem with its fix.

  - **`@endora-commerce/mod-seo`** — a row per active channel with its index address, whether `robots.txt` names it and why not, its state (not built, queued, building, built, failed) and its files, addresses and size. Expanding a row lists the files with their type, addresses, size and last change, each with a preview and a download; a file of a module that is off is shown as withheld. _Rebuild_ answers at once, the row follows the build and the screen says how it ended — rebuilt, failed, or ended without a new sitemap; a queued rebuild is not asked for twice, a channel that lists no sitemap offers none, and a row whose state cannot be read three times is no longer followed. The index's preview and download are in the row's action menu, and a failed preview or download is said on its row. A storefront URL that is not set, a host that does not match, a failed or interrupted rebuild and two channels on one host are each shown on the row with what to do; a host nobody reported is a quiet line in the opened row. On a narrow screen the files and size move into the opened row and the actions stay in view. New admin routes: `GET /api/v1/admin/seo/sitemap/:channelCode/files`, and `?file=` on `GET /api/v1/admin/seo/sitemap/:channelCode/xml`. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` now answers `409 SITEMAP_NOT_ADVERTISED` (`details.advertised` says why) for a channel that lists no sitemap and asks for nothing, where it used to answer as if a rebuild had run. The _Open SEO_ palette action is also found by "sitemap index". While Redis is slow, the changes waiting to be marked are held as at most 10,000 ids per type; above that the whole type is marked.
  - **`@endora-commerce/mod-i18n`** — the card's strings moved into the `seo` bundle: the `seo.sitemap.*` keys of the shared `core` bundle are removed.
  - **`@endora-commerce/contracts`** — `ERROR_CODES.SITEMAP_NOT_ADVERTISED`, declared by `seo`.

- f98cfe2: **Breaking.** Every sales channel gets a sitemap index with files of about 10,000 addresses, built in the background and stored, in place of one document built in a request.

  **Breaking for custom storefronts: `GET /api/v1/catalog/sitemap.xml` answers another document.** It answered a `<urlset>` with every page; it now answers a `<sitemapindex>` that names files at the storefront's own address, such as `https://shop.example.com/sitemap-products-1.xml`. A storefront that proxies this route must also serve those files, from `GET /api/v1/storefront/seo/sitemap/files/:name`. The index does not name the file of the storefront's fixed pages: a storefront that wants it builds its index from `GET /api/v1/storefront/seo/sitemap` and serves the file from `GET /api/v1/storefront/seo/sitemap/pages?path=/&path=/catalog`. The route answers `404` for a channel that advertises no sitemap (closed to anonymous visitors, inactive, `NOINDEX`, or without a storefront address) and `503 SITEMAP_NOT_BUILT` with `Retry-After` until the first build. It answers on a channel closed to anonymous visitors as well, with that `404`.

  - **`@endora-commerce/contracts`**: `SitemapSource`, `SeoSitemapSourceRegistry`, `createSitemapChangeRelay` and the shapes they use, through which a module adds a type of page to the sitemap; an optional `SitemapSource.seoEntityType` names the SEO entity type its pages have. The schemas of the storefront and administrator sitemap reads. The storefront crawler-files response gains `sitemapUrl`, `null` when the channel advertises no sitemap. New error code `SITEMAP_NOT_BUILT`.
  - **`@endora-commerce/mod-seo`**: the registry `seoSitemapSourceRegistry`, the three storefront routes above, and administrator reads with the state of each channel's build, its last failure and its files. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` answers `202` when the rebuild is queued. `SeoMetaOverride` is joined by `SitemapChannelState`, `SitemapFile` and `SitemapChannelHostCheck`; `SitemapCache` is removed and its table dropped, its content being derived. `sitemapOptions` keeps `baseUrl`, at which a sitemap is no longer advertised, and `staleAfterMs`, which now applies only without a queue. `bullmq` and `ioredis` are new peer dependencies.
  - **`@endora-commerce/mod-seo` works without `cms`.** It no longer declares `cms` among its dependencies: with `cms` off, the sitemap leaves CMS pages out and the metadata of a CMS page answers `404`.
  - **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`**: contribute the `products`, `categories` and `cms` sources. A channel's sitemap lists the categories assigned to it, or every category when none is assigned.
  - **`@endora-commerce/mod-product-feeds`**: comments only.

- e1ed942: **Breaking.** On an instance with the SEO module on, a category or catalogue listing with two or more filters is no longer indexed: such listings leave search results. To keep them, set _Do not index filtered listings_ to _Never_ for the sales channel.

  Filtered listings can be kept out of search. The new setting _Do not index filtered listings_ (`seo.noindex_filtered_listings`, per sales channel, _Two or more filters_ by default) makes a category or catalogue listing with two or more filters `noindex, follow`, with no canonical link and no language alternates; _Never_ keeps the earlier behaviour. `GET /api/v1/storefront/seo/robots-policy` answers the rule in the optional member `listings`, and `@endora-commerce/contracts` adds its schema, `listingFilterCount`, `listingHasQuery`, `listingIsNoindex` and the shared vectors `seo-listing-robots.vectors`. In the reference storefront `/catalog?q=…` is `noindex, follow` on every instance, with no setting; the search page `/search` is a separate change. Filter landing pages stay indexable. See the 0.117.0 upgrade page.

- 09527c1: **Breaking.** Issue #2670 — the storefront serves and links every category on its effective URL key at the request's sales channel and language.

  - **`@endora-commerce/mod-catalog`**: new public route `GET /api/v1/catalog/categories/resolve/<key>` (optional `?channel=` and `?language=`). It answers `{ kind: 'category', categoryId, key, globalKey, paths: { canonical, alternates, xDefault } }` for the effective key; a `308` redirect for another current key of the category at that channel and language, a case variant of one, or a spelling the upgrade respelled; a `307` redirect for the effective key of another channel language; and `404 CATEGORY_NOT_FOUND` for a key of no reachable category (inactive, under an inactive ancestor, deleted or unknown). A respelled spelling whose redirect was switched off, or whose category is no longer reachable, answers that 404 too — never a redirect to another category that holds the same key in lower case. `?channel=` naming another channel than the one the request resolved answers `400 VALIDATION_FAILED`; a `?language=` the channel does not offer answers in the channel's default language. The route is the named parameter `:key`, and a key of up to 160 characters in any script reaches it. `GET /api/v1/catalog/categories` nodes and the product detail's `categories[]` carry `urlKey`, the effective key at the request's channel and language; `slug` stays the Global key, which `filter[category]` keeps narrowing by. Neither carries a path: a consumer builds the category's link with `categoryLogicalPath(urlKey)` from `@endora-commerce/contracts`.
  - **`@endora-commerce/contracts`**: `CategoryNode` / `categoryNodeSchema` and `productDetailSchema.categories[]` gain the required `urlKey`. `categoryLogicalPath(key)` (`/c/<encoded key>`, before the language prefix) is the way to build a category's storefront link from it; the storefront localises the result.
  - **`@endora-commerce/mod-seo`**: the sitemap lists each member category once per channel language on its effective key there, through `catalogCategoryReadPort.effectiveUrlKeys`. A member category under an inactive or deleted ancestor is no longer listed, since its key answers 404. `category.url_keys.updated.v1` and `category.updated.v1` mark every sitemap stale.
  - **`@endora-commerce/mod-megamenu`**: category links and category trees link each category on its effective key at the menu's channel and language. `category.created.v1`, `category.updated.v1`, `category.deleted.v1` and `category.url_keys.updated.v1` drop every cached menu and post the storefront revalidation. The `categories` member of `MegamenuCrossModulePorts` now also picks `effectiveUrlKeys`.
  - **`@endora-commerce/cms-components`**: the category list and grid blocks link each category on `categoryLogicalPath(urlKey)`, and on its Global key when the tree has no `urlKey`. `CmsCategoryNode` and `CatalogCategoryItem` gain an optional `urlKey`; `filterCategories` and `flattenCategories` carry it, and `categoryItemPath` builds the link. Selection by stored Global keys is unchanged.

  **Breaking change.** `CategoryNode` / `categoryNodeSchema` and `productDetailSchema.categories[]` in `@endora-commerce/contracts` gain the required `urlKey`. An integrator that builds these values by hand — a theme's fixtures, a mock, a proxy that assembles a tree — must add it, or the value no longer type-checks or parses. One that only reads them needs nothing, and builds a category's link with `categoryLogicalPath(urlKey)`. The upgrade notes are _Category reads carry each category's URL key_ and _Categories get URL keys per sales channel and language_ on the 0.117.0 upgrade page.

- 76c7bfd: SEO metadata columns in the products file (`specs/216-seo-metadata-import-export/`, PR-1 step B and the products export). Products only: no other entity gains SEO columns.

  - `@endora-commerce/mod-import-export`: a products file can carry `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription` and `seo:ogImageUrl` at every scope of the products grammar (`seo:<field>`, `seo:<field>@<channel>`, `seo:<field>@<channel>/<language>`, `seo:<field>[<locale>]`). They are imported only through a profile with `allowSeoColumns` (**Allow SEO metadata columns**). The setting defaults to `false`, and every existing profile reads `false` after the migration, so an existing profile imports no SEO value until it is switched on. Through a profile without it, the columns are ignored and the report carries one `seo_columns_ignored` warning. Through a profile with it while `seo` is off, the whole file is refused with `400 VALIDATION_FAILED`, one header issue per SEO column. Each issue carries `code: 'seo_switched_off'` and its `column` beside `path` and `issue`, and the admin import screen words the refusal in the operator's language. A refused SEO cell is a field error with its own code (`too_long`, `unsafe_url`, `inherit_at_global`, `not_supported`), and the rest of the row is imported. These are new codes for new columns: no code the API already returned changes from `invalid`. A title over 60 characters or a description over 160 characters is imported with a `seo_display_length` warning (`column`, `limit`, `rows`, `firstRows`).
  - `@endora-commerce/mod-import-export`: the products import hands rows to `catalogBulkImportPort.importProducts` in calls of at most 1 000 rows instead of one call per row. Each product is still its own transaction, so a refused row is reported on its own and the other rows are written.
  - `@endora-commerce/mod-import-export`: `GET /api/v1/admin/export/products.csv?columns=all|catalog|seo` (default `catalog`). Existing callers see no byte change: the default export is the file as before, with no SEO column and no byte order mark, whether `seo` is on or off. `all` adds the SEO columns where any product holds its own SEO value, and `seo` is `sku` plus the SEO columns only. Both start with a UTF-8 byte order mark. The Global SEO columns come after the fixed columns, and a product without a Global value gets an empty cell there, not `INHERIT`. The scoped ones come after the catalog columns. `seo` answers `400` while `seo` is off, and `all` then carries no SEO column. When the SEO columns would take the file past 500 columns, the export answers `422 IMPORT_EXPORT_TOO_MANY_COLUMNS`, `details: { columns, limit }`. `catalog` is never refused for its width.
  - `@endora-commerce/mod-import-export`: import profiles carry `allowSeoColumns: boolean` in every answer, and `POST` / `PATCH …/import-export/profiles` take it. The setting is audited like the profile's other settings.
  - `@endora-commerce/contracts`: `importProfileSchema` gains `allowSeoColumns: boolean`. `createImportProfileRequestSchema` takes it as optional, default `false`, and `updateImportProfileRequestSchema` takes it alone. Code that builds an `ImportProfile` value by hand has to add the field. New exports: `importExportImportReportSchema` and `ImportExportImportReport` for the import centre's report, `importExportReportWarningSchema` for its warning kinds (`unmapped_locale`, `url_key_shadows_redirect`, `seo_columns_ignored`, `seo_display_length`), `IMPORT_REPORT_FIRST_ROWS_MAX`, `productsExportQuerySchema`, `PRODUCTS_EXPORT_COLUMNS_MAX` (500), `importExportTooManyColumnsDetailsSchema`, and `ERROR_CODES.IMPORT_EXPORT_TOO_MANY_COLUMNS`.
  - `@endora-commerce/contracts`: `CatalogBulkImportPort.importProducts(rows, { dryRun, writeSeo })` adds the optional `writeSeo` option, and `exportScopedValues({ columns })` adds the optional `columns` option (`'all' | 'catalog' | 'seo'`). `ScopedValuesExport` gains the optional `globalColumns` and `seoScopedColumns`. Existing callers and implementations compile unchanged.
  - `@endora-commerce/contracts`: `SeoMetaOverrideReadPort` (container name `seoMetaOverrideReadPort`) with `listProductOverrides(cursor, limit)`, and `SeoProductOverrideRow`.
  - `@endora-commerce/contracts`: the product editor's save body (`scopedValueChangesSchema.seo.ogImageUrl`) uses `ogImageUrlSchema`. It now accepts a path on the site, such as `/media/drill.jpg`, and refuses writing an address with a user name or password, such as `https://user:pw@host/x`, which it accepted before. That address is refused with `400 VALIDATION_FAILED`, as other invalid values are. Only a save that writes `ogImageUrl` is checked: a value already stored like that does not block saving the product's other fields.
  - `@endora-commerce/mod-seo`: provides `seoMetaOverrideReadPort`. `listProductOverrides` pages every stored product override, own values only, in (product, channel, language) order, using a keyset cursor of at most 1 000 rows a page. Resolving it while `seo` is off throws `ModuleDisabledError`.
  - `@endora-commerce/mod-catalog`: `exportScopedValues` adds each product's own SEO values from `seoMetaOverrideReadPort` while `seo` is present. Values at a channel the product left, or in a language the channel dropped, are not exported. The new `degrades-without` edge on `seoMetaOverrideReadPort` reads: "the products export carries no SEO columns".

- 4974914: **Breaking.** `SeoProductMetaWritePort` gains a required method, `checkCells(input: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>`. A caller of the port is unaffected. A class that implements the port outside `@endora-commerce/mod-seo`, such as an overlay's or a test double, no longer compiles until it adds the method. An implementation with no checks to make answers `{ ok: true, op: cell.op }` for each cell, in order. Ruled under D-307.

  The seams for SEO columns in the products file (`specs/216-seo-metadata-import-export/`, PR-1 step A). Products only. No import or export adapter turns them on yet, so an import or an export behaves exactly as before.

  - `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` lists the products file's SEO value columns as `SeoFileColumn` rows (`field`, `column`, `position`, `displayLength`, `nullCell`): `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`. `SEO_TITLE_DISPLAY_LENGTH` (60) and `SEO_DESCRIPTION_DISPLAY_LENGTH` (160) are the lengths a title and a description are displayed at. `SeoColumnFamily` is the open `seo:${string}` family. `SeoProductCellCheck` and `SeoCellCheckAnswer` are the input and the answer of `checkCells`.
  - `@endora-commerce/contracts`: `ProductImportCell.field` accepts `FieldPath | SeoColumnFamily`. It only widens what a caller may pass. `FieldPath` is unchanged. An implementation of `CatalogBulkImportPort.importProducts` that switches exhaustively on `cell.field` needs a branch for the other `seo:` names.
  - `@endora-commerce/mod-seo`: `checkCells` answers a refusal code for each cell before anything is written, with the same codes a product save refuses with (`too_long`, `unsafe_url`, `inherit_at_global`, `invalid`) and `not_supported` for a field it does not know. It looks up whether each page exists once per page type per call, reading at most 1 000 ids at a time, and a page whose owning module (`catalog`, `cms`) is off counts as not existing. If `checkCells` itself throws, the products import call fails before anything is written. No code a product save already returns changes.
  - `@endora-commerce/mod-catalog`: the composed products import service takes `importProducts(rows, { dryRun, writeSeo })`. With `writeSeo` set and `seo` present, a row's SEO cells are checked once per call and written in the row's own `product.scoped_values.import` Command, beside its other cells and in the same audit entry (`seo:<field>@<scope>` before and after). A refused cell becomes a field error for that cell, and the rest of the row applies. A cell equal to what is stored writes nothing. Without `writeSeo`, or with `seo` off, every SEO cell is still refused `not_supported`. `CatalogBulkImportPort` itself is unchanged.
  - `@endora-commerce/mod-seo`: `readWithin` and `applyWithin` of `seoProductMetaWritePort` throw a plain `Error` for a field outside `title`, `description`, `ogTitle`, `ogDescription` and `ogImageUrl`, instead of answering it as inherited or dropping it. `applyWithin` refuses an op other than `set`, `empty` or `inherit` as `invalid` (422) instead of clearing the stored value. A caller that sends only those five fields and those three ops sees no change.
  - `@endora-commerce/mod-catalog`: `product.updated.v1`, the product Commands' audit `changedFields` and their hook data now also list `seo:<field>` for each SEO field written, beside `seo` (for example `['name', 'seo', 'seo:title']`). This applies to the editor's save and to the products import. External webhook receivers of `product.updated.v1` get the same entries. A reader that looks for `seo` keeps working. A reader that compares the whole list exactly sees the extra entries.
  - `@endora-commerce/mod-catalog`: the `seoProductMetaWritePort` absence sentence in the manifest now covers the products import.
  - `@endora-commerce/mod-search`: a `product.updated.v1` whose every changed field is `seo` or `seo:<field>` no longer re-indexes the product, because search indexes no SEO field. An event without `changedFields`, or naming any other field, re-indexes as before.

- 0520d29: The admin screens of the SEO metadata sheet of categories and CMS pages (`specs/216-seo-metadata-import-export/`, PR-4b).

  - `@endora-commerce/mod-seo`: the SEO screen gains a **Recent imports** section at `/seo#recent-imports`. It lists the 20 most recent sheet imports with the time, the file, who imported it, the created, updated and removed counts and the status. **Undo import** asks first, stating the counts it is about to undo, then lists the overrides it left as they are because they changed since the import, each linking to the SEO editor of its page, which it brings into view. A link is named by the page's key in the sheet, or by its type and id once the page is deleted. An undo that restored nothing keeps the import undoable, and its button stays. A refused undo (`409 SEO_META_IMPORT_NOT_REVERTIBLE`, or `404` for an import that is gone) closes the dialog, shows the server's sentence in the section and reads the list again. On a phone, Undo sits among each card's actions. The section needs `catalog:write` and says so to an administrator without it. It keeps working while `import_export` is off; only its link to the import centre goes. English and Polish.
  - `@endora-commerce/mod-import-export`: the import/export centre's _SEO metadata_ card imports the sheet in two steps. **Check CSV** posts the file's bytes to `POST /api/v1/admin/import/seo-meta?dryRun=true` with its name as `fileName` (trimmed, cut to 255 UTF-16 units without splitting a character, and left out when nothing remains), and the review's heading names the checked file. The report shows the overrides to create, change and remove, the unchanged and refused counts, the refused rows worded by their code (`not_found`, `ambiguous_key`, `invalid_entity_type`, `product_in_products_file`, `invalid_language`, `ambiguous_language`, `missing_identity`, `DUPLICATE_IN_FILE`), the refused cells and the warnings, `language_not_offered` and `key_differs` included. **Apply import** posts the same file again. After an apply that changed anything, a link opens Recent imports on the SEO screen. A file that is not UTF-8 is worded as on the other import screens, and a refused header names its unknown, missing and duplicate columns. The sheet's export is one plain download with no column choice. `RowErrorsTable` and `RefusedCellsTable` take an optional `title`; the sheet's lists say the refused rows and cells are left out while the rest applies. In the shared report lists a refused row carrying one of these codes is worded by it, whichever entity sends it; any other row shows its reason as before.
  - `@endora-commerce/mod-seo` and `@endora-commerce/mod-import-export`: the command palette finds the SEO screen and the import/export centre by "SEO import", "SEO export" and "meta", and in Polish by "import SEO", "eksport SEO" and "metadane".
  - `@endora-commerce/mod-seo` and `@endora-commerce/mod-import-export`: the module pages document undoing an import and the sheet's admin import steps, in English and Polish.

- faf4824: The SEO metadata of categories and CMS pages can be exported and imported as a CSV file in the import/export centre (`specs/216-seo-metadata-import-export/`, PR-3).

  - `@endora-commerce/mod-import-export`: a new entity, `seo-meta`, offered to holders of `catalog:write` while `seo` is on. `GET /api/v1/admin/export/seo-meta.csv` writes one row per override, with a UTF-8 byte order mark. `POST /api/v1/admin/import/seo-meta?dryRun=&fileName=` takes at most 10 MiB and 50 000 rows. A row names its page by `id` or `key` and its `language`; an empty cell changes nothing, `INHERIT` removes a value and `NULL` is refused. A refused row or cell does not stop the rest. The other entities' files and reports do not change.
  - `@endora-commerce/mod-import-export`: two new `degrades-without` edges on `seo`, `seoMetaOverrideReadPort` and `seoMetaOverrideCommandPort`. While `seo` is off, the entity is not offered and answers `404`.
  - `@endora-commerce/contracts`: `importExportImportReportSchema` gains the optional `outcomes`, which only this entity answers, and two warning kinds, `language_not_offered` and `key_differs`. `importId` may now be `null`, for this entity only: **code that reads `ImportExportImportReport.importId` as `string | undefined` has to handle `null`.** New exports: `seoMetaImportQuerySchema` and `SeoMetaImportQuery`.
  - `@endora-commerce/contracts`: `SeoMetaOverrideReadPort` gains `exportSheetRows(cursor, limit)`, every stored override of a category or CMS page. **A class that implements the port outside `@endora-commerce/mod-seo`, such as a test double, no longer compiles until it adds the method.** A caller is unaffected.
  - `@endora-commerce/mod-seo`: an undo of an SEO sheet import no longer inserts an override beside one of the same page that spells its language in another case; it lists a conflict. An undo that restored nothing leaves no audit entry and can be tried again. A page saved while a file is being imported is no longer counted as unchanged.

- 6f0a2f9: **Breaking.** `CmsPageReadPort` gains the required method `listBySlugs(slugs)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

  The SEO metadata sheet of categories and CMS pages, inside `seo` (`specs/216-seo-metadata-import-export/`, PR-3).

  - `@endora-commerce/contracts`: a new port, `seoMetaOverrideCommandPort` (`SeoMetaOverrideCommandPort.importOverrides(rows, { dryRun, fileName?, source? })`). It writes the title, description and Open Graph overrides of categories and CMS pages in one audited Command, `seo_meta_override.import`, or with `dryRun` answers the same report without a write. A row names its page by id or key and its language; its cells are `set` or `inherit`, keyed by a column of `SEO_META_SHEET_VALUE_COLUMNS`. A refused row or cell is in the report (`SeoMetaImportReport`, rows counted from 0) and the rest applies. More than `SEO_META_SHEET_ROWS_MAX` (50 000) rows is `400 VALIDATION_FAILED`.
  - `@endora-commerce/contracts`: `CmsPageReadPort` gains `listBySlugs(slugs)`, every existing page whose own slug is one of these.
  - `@endora-commerce/mod-seo`: `GET /api/v1/admin/seo/meta-imports` lists the 20 most recent imports, with who imported and the counts. `POST /api/v1/admin/seo/meta-imports/:id/revert` undoes one: every override goes back to its whole state before the import, except one changed since, which stays and is listed. An import already undone, or no longer among the 20 most recent, answers `409 SEO_META_IMPORT_NOT_REVERTIBLE`. Both routes need `catalog:write`.
  - `@endora-commerce/mod-seo`: an import and its undo emit `SEO_META_CHANGED_EVENT` for the pages they changed, as the SEO editor's save does, so the storefront drops its copies.
  - `@endora-commerce/mod-seo`: a migration adds two tables, `seo_meta_imports` and `seo_meta_import_items`. No existing table changes.
  - `@endora-commerce/mod-seo`: a new `degrades-without` edge on `admin_users`. While it is off, the list of imports shows no administrator name.

- 55d9e7d: `POST /api/v1/admin/seo/meta-imports/:id/revert` names each conflict's page by `key`, the Global URL key or slug the SEO metadata sheet writes, or `null` when the page is gone (`specs/216-seo-metadata-import-export/`). `seoMetaImportRevertResultSchema` requires it.

### Patch Changes

- e3c0f8e: The module page says which languages a page leaves out of its `hreflang` alternates when a public URL redirect rule covers their address, and that a category's former spellings answer whether or not the `seo` module is on.
- 648a6cb: Module pages (English and Polish) describe how they meet the URL redirects module.

  - `mod-cms`: renaming or moving a page now leaves an automatic permanent redirect from its old address, and from each nested page that moved with it, while URL redirects is on.
  - `mod-catalog`: a category slug change leaves no redirect, and a URL redirects rule keeps the old address working; a URL redirects rule on a product's old address answers before the product's own redirect, and the two are switched separately.
  - `mod-seo`: the product and blog redirects follow `seo`'s switch and the URL redirects rules do not; the two switches are independent.
  - `mod-sales-channels`: how the default-language prefix switch affects a URL redirects rule with and without a language.

- 8f69932: The storefront address service and the crawler-file preview now take the rung order and the origin rule from `pickStorefrontAddress` and `storefrontOriginOf` in `@endora-commerce/contracts`, which the URL redirects tester shares. The answers are unchanged: the same three rungs in the same order, and the same origin, refused for an address with credentials or a scheme other than `http(s)`.
- 17115c6: Undoing an import of the SEO metadata sheet reports an override whose category or CMS page was deleted since as a conflict with the reason `missing`, and leaves it, instead of counting it as restored. An undo that met only such overrides is final, and the import is no longer offered for undo. The messages of _Recent imports_ name deleted pages beside overrides changed since. The name of an imported file is cut to 255 characters without splitting one.
- 6aaabdd: A category without a description override has an empty derived description and Open Graph description, instead of the English sentence "Browse <name>." in every language (issue #2951). `GET /api/v1/admin/seo/meta/category/:entityId` answers `resolved.description` and `resolved.openGraph.description` as `""`, and the SEO screen shows an empty effective value as "—". Storefront pages never carried the sentence, and stored overrides are unchanged.
- beae4b4: The documentation describes the sitemap index as it ships, in English and Polish.

  - **`@endora-commerce/mod-seo`** — the SEO page describes the index and its files, their names and limits, what is listed per type and where each type's `lastmod` comes from, the channels without a sitemap, the cache headers, the storefront host check and the `x-sitemap-request-host` header, `robots.txt` and `llms.txt`, the custom-storefront routes, the log events behind the SEO screen's messages, and contributing a sitemap source. Its off-state section warns that switching SEO off withdraws every channel's sitemap and the `Sitemap:` line in `robots.txt`. The `llms.txt` example no longer lists the search page.
  - **`@endora-commerce/mod-catalog`** — the product detail's `paths.xDefault`, and when it is `null`.
  - **`@endora-commerce/mod-cms`** — switching CMS off keeps the sitemap, without CMS pages.
  - **`@endora-commerce/mod-sales-channels`** — the _Storefront URL_ setting, and that a channel without a storefront address advertises no sitemap.
  - **`@endora-commerce/mod-url-redirects`** — the sitemap files among the addresses a rule may not use, and one backend sitemap in place of two.

- 1dad776: The SEO module's documentation says to run a worker that builds the sitemap of a very large catalogue with a heap limit (`--max-old-space-size`), with what a build of 500 000 products takes with and without one.
- bc2c4c7: The sitemap follows changes within two minutes: only the files that hold a changed page are rendered again, and only those whose content changed are written.

  - **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`** report the changes of their products, categories and pages to the sitemap themselves, a bulk import and a changed home page included.
  - **`@endora-commerce/mod-seo`** follows the storefront address, languages, default robots and redirect rules of a channel, and the modules switched on or off. The whole sitemap is still refreshed every 6 hours, which repairs a change that was missed.

- 6c940fc: A sitemap build that cannot read the URL redirect rules now fails under its own code, `redirects_unreadable`, and the sitemap card says so in plain words. The sitemap built before stays served, the build is retried by itself, and a channel that never had a sitemap keeps answering "not built yet". The storefront's index stays available while the rules cannot be read: only the file with the storefront's own pages answers 503. With URL redirects switched off there are no rules to read, and the build succeeds.
- 6dccd07: The module description the platform modules screen shows beside the SEO switch (`manifest.description` and `module.description` in `i18n/en.json` and `i18n/pl.json`) now also says that switching SEO off withdraws every channel's sitemap and the `Sitemap:` line in `robots.txt`, so search engines lose the shop's sitemap-based discoverability.
- daaeb60: - `@endora-commerce/mod-seo`: a conflict link under **Recent imports** opens the SEO editor in the conflict's language (`/seo?entityType=…&entityId=…&language=…`). A missing or malformed language keeps the editor's default, `en-US`. Every click on such a link moves to the editor again, the same link twice and another language of the same page included. The module page says so, in English and Polish.
  - `@endora-commerce/mod-import-export`: on the products import, the refused cells of a check are titled in the future tense in Polish; after the import, in the past tense as before. The English title is unchanged.
- 69369f9: The documentation says how to bring product, category and CMS page SEO metadata over from Magento 2, with a query for each, and how to split a large file.
- 3543658: A CMS page's derived meta title and description on the SEO screen (`GET /api/v1/admin/seo/meta/cms_page/:entityId`) now come from the requested language only, as the storefront page carries them without an override: the meta title in that language, else the page's name in that language; the meta description in that language, else `""`. Before, a language without its own meta text showed another language's text as in force. Stored overrides and the storefront's output are unchanged.
- 7bf6f35: The SEO documentation says when a category or a CMS page has no description. In the reference storefront, a category, a CMS page or a blog entry without a description of its own or from an SEO override no longer carries the shop's general `<meta name="description">`, nor `og:description` with it. The home page and `/catalog` keep it.
- bad1c06: The sitemap leaves out a page's `x-default` link when a public URL redirect rule covers that address and the channel's default language carries a URL prefix, so the sitemap and the storefront's page head name the same alternates (issue #3095). The page's language versions stay listed. A rule on another language's address leaves the `x-default` in place.
- 3360bab: Links to the import centre open it at the matching card: redirects, SEO metadata and, from the home screen, stock. _Import a file_ on the list of redirect imports is shown only to a role that may import redirects (#3130).
- bd1a4d3: _Marketing → SEO_ → an override stored under another letter case of a language than the sales channels use (`en-us` beside `en-US`, typed in an earlier release) opens, is saved and can be removed under its stored spelling. It was not offered, and a save could go to another language than the one shown.

  An error at a field of the product editor is announced by screen readers when it appears. `SEO_PRODUCT_META_MAX` is the one source of the SEO field lengths.

- f859d8e: Polish: the dialog that undoes an SEO metadata import gives its counts as _Usunięte nadpisania do odtworzenia: 0_, which also reads right when there is nothing to restore. In the redirect form, the hint under _Kanał sprzedaży_ fits on a phone.
- 86bf545: `GET /api/v1/storefront/sales-channel` answers `storefrontOrigin`: the origin of the channel's **Storefront URL** setting, else of `STOREFRONT_BASE_URL`, with any path dropped. It is `null` when neither is set, or when the value that applies is not an `http(s)` address or carries credentials. This is the origin the channel's sitemap lists. `PublicSalesChannelSchema` declares the member as optional and nullable, so a storefront that ignores it keeps working unchanged. The new export `configuredStorefrontOrigin({ setting, env })` from `@endora-commerce/contracts` applies the rule. `seo` now derives the sitemap origin through the same export, and the sitemap it serves is unchanged.

  The reference storefront resolves canonical links, language alternates, `og:url`, breadcrumb, `Organization`, `ItemList` and `BlogPosting` structured data, and the `llms.txt` page links against that origin. It uses `NEXT_PUBLIC_SITE_URL` only when the channel names none, so a channel served on its own host names that host in its pages as in its sitemap. Canonical links an operator typed as absolute addresses are kept as written. Links inside a page stay relative. Where the backend's `STOREFRONT_BASE_URL` differs from the storefront's `NEXT_PUBLIC_SITE_URL`, canonical links move to the backend's value.

- ff9c21b: The sitemap host check on the SEO › Sitemap card clears once requests on the channel's configured host are seen and none on another host for an hour, instead of staying _Host header does not match_ for 24 hours after the last mismatch. A mismatch is still reported first while traffic arrives on both hosts, and stands for 24 hours when no request on the configured host follows it.
- e758bcc: The module pages (`docs/seo.md` and `docs/cms/index.md`, English and Polish) describe what the storefront now does: a page in one language names no `hreflang` alternates, neither itself nor `x-default`, as its sitemap entry names none; a page names an Open Graph image only when its address is an `http(s)` address, and a product then takes its next image; a product page carries `og:url`; a category page always carries its own Open Graph title and address; the product's structured data leaves out an empty description and names its address and images; and `llms.txt` links the fixed pages under the default language's prefix when it has one.
- 22f9651: _Marketing → SEO_ → the overrides of a category or CMS page:

  - The language is chosen from the sales channels' languages. It was typed, and a code no channel has (`pl` for `pl-PL`) was saved with a success message and never shown in the store. A language no channel uses is still offered where the page holds an override in it, marked as unused, so the override can be removed. An administrator who may not list the channels, or whose channel list cannot be read, still types it.
  - Leaving the screen, choosing another type or page, or opening an address that names another page asks about unsaved changes. The draft was dropped without a word.
  - A page opened by a link is named in the page picker, which stayed empty.
  - An Open Graph image address the server would refuse is named at its field, here on saving and in the product editor's _SEO_ tab on leaving the field. The save answered an English message that named no field. An address stored earlier does not hold back another change.
  - The text fields, here and in the product editor's _SEO_ tab, take no more characters than an override can hold (160 for titles, 400 for descriptions). A longer text refused the whole save without naming the field.

  `GET /api/v1/admin/seo/meta/:entityType/:entityId` answers `overrideLanguages` as well: the languages the page holds an override in. `SeoMetaScopeEditor` gains the optional `leaveRef`.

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

## 0.116.0

### Minor Changes

- 05addda: Issue #2688 — the storefront renders category and CMS page SEO overrides. Until now the category page titled itself with the category's name and the CMS page used its own meta fields, so an override saved in the SEO editor never reached the page head, Open Graph tags included.

  `@endora-commerce/mod-seo` adds `GET /api/v1/storefront/seo/meta/:entityType/:entityId` (`category` or `cms_page`): the overrides in force at a language, field by field — `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl` — each `null` where none is. The language is `?language=`, else the request's `Accept-Language`, each matched against the request's sales channel's languages; a named language the channel does not serve answers `404`. Only a page a shopper can open on that channel is described: a category that is not live and active or sits under an inactive or deleted ancestor, a CMS page that is not published and active or that the channel does not serve, and a product answer `404`, as does a page whose owning module (`catalog`, `cms`) is not present. Every non-null field equals the admin editor's resolved value at that language. While `seo` is off the route answers `503 MODULE_DISABLED`, like the module's other routes.

  The `seo_meta_override.upsert` and `.delete` Commands now emit `SEO_META_CHANGED_EVENT` (`seo.meta_override.changed`) on commit for a category or CMS page row, and `seo` answers it by dropping the storefront's cached read of each target through `/api/revalidate` (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`). Another writer of those rows announces through the same event: at most `SEO_META_CHANGED_MAX_TARGETS` (1 000) targets per event, split by `chunkSeoMetaChangedTargets(targets)`.

  `@endora-commerce/contracts` adds `storefrontSeoMetaEntityTypeSchema`, `storefrontSeoMetaQuerySchema`, `storefrontSeoMetaSchema`, `storefrontSeoMetaResponseSchema` and their types, `SEO_META_CHANGED_EVENT`, `SEO_META_CHANGED_MAX_TARGETS`, `seoMetaChangedEventSchema` / `SeoMetaChangedEvent` / `SeoMetaChangedTarget`, `chunkSeoMetaChangedTargets`, `channelLanguageNamed(channel, tag)` (the channel language a request names, or `undefined` — never the default), and `SEO_META_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)`.

  **Notable fix — behaviour change on upgrade.** Category and CMS page overrides that operators already saved now appear in the page head: `<title>`, the meta description and `og:title` / `og:description` / `og:image` (and the Twitter card of a CMS page); a category, which has no sharing card of its own, gets one carrying its title and canonical URL when an Open Graph field is overridden. A field without an override keeps the page's own value, and with `seo` switched off the pages render as before. A storefront built from the reference theme before this release needs `lib/api/seo-meta.ts`, `lib/seo/seo-meta-overrides.ts` and the `generateMetadata` of `app/(catalog)/c/[slug]/page.tsx`, `app/(content)/[...slug]/page.tsx` and `app/page.tsx` to render them.

### Patch Changes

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

- 82f69b9: Issue #2687 — the meta-tag resolver now reads a category's or CMS page's SEO override at the request language. Those overrides are always stored at a language (the editor's language row; naming none is `en-US`), and since feature 174 the resolver walked only a row with neither a sales channel nor a language for them, so every one was skipped: `GET /api/v1/admin/seo/meta/:entityType/:entityId` showed the saved row under `override` beside a `resolved` value and `sources` taken from the derived rule.

  The walk for a category or CMS page is now: the row at the request language (matched case-insensitively), then a row with neither half, then the derived rule. There is still no cross-language fallback: a language without a row resolves to the derived rule, never to another language's override. Product resolution is unchanged.

  **Notable fix — behaviour change on upgrade.** Category and CMS page overrides that operators already saved, and that were silently ignored, take effect: the admin editor's resolved values and `sources` now show them. Review the overrides saved since feature 174 if any were entered as an experiment.

- f0f4a70: Issue #2703 — the SEO screen's meta card picks each entity type's id with that type's own picker: a product from the product picker, a category from the category select, and a CMS page from admin-kit's `CmsPagePicker`, so a CMS page's metadata is now saved against a CMS page rather than chosen from the categories. The CMS page type is offered only while the `cms` module is present and the administrator holds `cms.read`, the permission the CMS page list needs; while `cms` is absent or switched off, neither the type select nor a `?entityType=cms_page` link reaches it. The types are shown by their labels in English and Polish (`entityType.*` in the module's bundle) instead of their codes. Stored metadata and the admin API are unchanged.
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

## 0.115.0

### Minor Changes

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

## 0.114.0

### Patch Changes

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

### Patch Changes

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

## 0.112.0

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- b2b41eb: Page headers are shorter and every page has a heading (issue #1436). Home, Profile, the products list, product create and edit, the inventory and warehouse screens and Pricing settings now draw their title as a real page heading. Page descriptions that repeated the title or described the implementation are removed (categories, bulk operations, new price book, SEO, assets library, dictionary, products list, inventory, warehouses, home, profile); the rest are one short line, in English and Polish. Longer explanations — warehouses, Pricing settings, import/export and category taxonomy revisions — moved behind an ⓘ beside the title.
- 7be07f6: Shorter copy on the catalog screens (issues #1458 and #1459, UX audit CAT-13 and CAT-14), in English and Polish.

  - **Product editor:** the sentences under Gallery, Attachments, Attributes, Categories and SEO that repeated the _Applies immediately_, _Unsaved_ and _Global only_ badges are gone, and so are the notes under _Minimum order quantity_ and the packaging units' minimum. Field notes are one clause; the longer explanation of _Status_, _Publication window_ and _Returnable_ moved behind an ⓘ beside the label. The confirmations for duplicate, archive and restore, the unsaved-changes question and the inventory and order-rules notes are shorter. The SKU field is labelled _SKU_; the create form says once, under it, that it cannot be changed later. The base-price panel explains what a base price is only while the product has none.
  - **Products list:** shorter bulk-edit hints and archive / restore confirmations.
  - **Attributes, price lists, warehouses, custom fields, product feeds, import/export, assets:** shorter help texts and notices; the product feed FTP passive mode, the only supported one, is shown as text instead of a disabled one-option select.
  - **Settings and SEO:** the descriptions of _Completeness check when switching a product on_ and of the LLM search toggle are one or two short sentences, the same English text in the manifest (what the API serves) and in the admin bundle, and so are the two notices above the robots.txt preview.

- 31b5403: The product editor has one heading outline: the page `h1`, each tab's sections as `h2`, their sub-sections as `h3`, with no level skipped (issue #1490, UX audit CAT-11).

  `@endora-commerce/mod-catalog`: the Scope map tab no longer opens with a "Scope map" `h3` that repeated the tab's name. The map is an `h2` section, _Values by channel and language_, with the help line as its description, and _No longer applies_ (an `h4` before) is the `h2` section after it. A reset still returns focus to the map's heading. A content attribute's card on the Attributes tab captions its label like the fields beside it instead of using an `h3` with no `h2` above it. A bundle slot's heading is an `EditorSection` at `h3`, styled like every other sub-section.

  `@endora-commerce/mod-seo`: the SEO tab no longer opens with an "SEO meta tags" heading. Its fields are two `h2` sections, _Search results_ (title, meta description) and _Social sharing_ (the Open Graph fields). The `productSeo.title` message is removed.

  `@endora-commerce/mod-price-lists`: the Pricing tab's _Base prices_ and _Price books pricing this product_ are `EditorSection`s divided by a rule, like the other tabs' sections, instead of headings with extra space above the second one.

- e685326: The product feeds, price lists, SEO and import/export screens now use one visual system: the admin kit's `ui/*` primitives and Tailwind utilities instead of the legacy `b2b-*` classes and inline styles (issue #1492, UX audit CAT-17). Side drawers keep their frame until the kit has a drawer.

  - Product feeds: when the operator may not download a feed or run file, _Download_ is a disabled button. Before, it was a link with clicks turned off, and the keyboard could still follow it. The sample-product picker's search box now has a name, its loading line is announced, and a failed load shows as an alert. _Export_ is a kit button. The template-editor search and the loading lines use the kit's look.
  - Price lists: the display-mode override row uses the kit `Label` and `Select`. Its help line is linked to the select, so a screen reader reads it with the select. The _show the list price_ switch is the kit `Checkbox`.
  - SEO and import/export: _Edit in the product editor_ and _Import / export_ are kit outline buttons.

- 9f37a4c: The settings and admin screens show an action's result beside the control that caused it. They no longer show it as a success banner at the top of the page (issue #1499, UX audit SALES-17; owner decision DEC-12 a). Each result is an `InlineStatus`, a polite status region that is mounted before it has any text, so screen readers announce it. Errors are still a page-level banner, and an error clears the result region.

  - Dictionaries (Languages, Currencies, Countries): "Made default", "Saved" and "Deleted" appear in the list toolbar, beside the add button.
  - E-mail branding, global search configuration, the ordering defaults panel (when it has its own Save) and the PWA screen: "Saved" appears beside Save. On the PWA screen, each action's result appears beside its own button: reset to global, icon upload, VAPID key generation, and push send. Changing the scope clears them.
  - Taxes, admin users and admin roles: the saved tax rule, the reset password and the deleted role appear beside the header's "New …" button.
  - Customer groups, payment methods and delivery methods: a save appears beside the form's title. On customer groups, a deletion is announced to screen readers only, because the deleted row is already gone from the list.
  - SEO: a regenerated sitemap appears in the sitemap card's header.
  - Webhooks: "Replay queued" appears in the deliveries card's toolbar.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- cc39507: The **SEO enabled** setting's English description says again that switching the module off also stops serving `llms.txt`, as the Polish one does: "While off, the storefront sends no default robots directive or llms.txt: a channel on noindex becomes indexable again."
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
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0

## 0.111.0

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- f78f8ea: Issue #1102 — the SEO meta editor names a language scope by its tag as stored (`de-DE`) instead of upper-cased (`DE-DE`), in the "Use inherited" and "Discard unsaved changes" dialogs. This matches the catalog admin (#501). Display only: stored locales and the API are unchanged.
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

## 0.110.0

### Minor Changes

- 3f020ba: **Breaking — product metadata has three scopes and is saved with the product (feature 174).**

  - Product SEO overrides sit at Global, Channel or Channel × language. **The `product_meta_three_levels` migration deletes every product override stored for a language without a channel** — there is no such scope any more; category and CMS page overrides are unchanged.
  - `GET /api/v1/admin/seo/meta/product/:id` is a static route on `catalog:read`, addressed by `?channelId=&languageCode=`, and answers each field's own or inherited value, the resolved metadata and its sources.
  - The generic `PUT` and `DELETE /api/v1/admin/seo/meta/product/:id` answer `422 VALIDATION_FAILED` (`reason: product_seo_saved_with_product`): product SEO is written by catalog's `PUT …/scoped-values`, through the new `seoProductMetaWritePort` (`readWithin`, `applyWithin`) on the caller's transaction.
  - `seoMetaWritePort` (`SeoMetaWritePort.upsertProductMeta`, a language-only writer) is removed. Write product SEO through catalog's save, or through the connector port where the field is supported.
  - The derived product metadata reads the effective name and description at the request's channel and language (`catalogProductAvailabilityPort.effectiveTexts`); a deliberately empty override makes the page use the derived value.

- 8ad737c: `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` and `GET /api/v1/admin/seo/sitemap/:channelCode/xml` answer `404 NOT_FOUND` for a channel code no sales channel has, as the crawler-file preview does. They answered `500` before (issue #793).

### Patch Changes

- 59239e3: The Admin robots.txt preview's "closes the site to every crawler" notice (`closesSiteToEveryCrawler`) now takes time proportional to the text. Before, a group of many consecutive `User-agent` lines was quadratic: the group's agent list was copied for every line and searched for every rule. The answer is unchanged.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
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

- bdef54c: The product editor's SEO tab ends with a new admin zone, `product.editor.seo.after` (props: the product id). `seo` contributes the link to its meta-tag editor there, shown while `seo` is on and the admin holds `catalog:write`; `catalog` no longer names `seo`. The tab's former "Page title (preview)" input, which saved nothing, is gone.
- 4cb0a7d: Product data scopes — checkpoint C/E/Q review fixes.

  - **Platform:** new `withSystemScopeActingFor(adminUserId, reason, fn)` in `@endora-commerce/platform/tenancy` — a worker's system scope acting for the admin who queued the work, so its Commands are audited with that admin.
  - **Catalog — audit:** a queued bulk Archive / Restore and a queued bulk scoped-status edit audit each product with the admin who requested the operation (it was a null actor). The API-key upsert `PUT /api/v1/catalog/products/by-sku/:sku` of an existing product is now the audited `product.update` Command, its entry naming the key (`apiKeyId` in the after-state); it is still never checked by the completeness gate.
  - **Catalog — Archive / Restore** lock the product row, so a concurrent single and bulk Archive transition the product once: one audit entry, one `product.archived.v1`.
  - **Catalog:** a composition that cannot build the completeness gate logs one warning instead of running unchecked silently.
  - **SEO:** the cached sitemaps are marked stale on a change of the global status, archive, visibility or organization list, and on `product.archived.v1`, as they already were on the scoped values and URL keys.
  - **Behaviour change for API clients (contracts, SEO):** an override's `ogImageUrl` must be an `http(s)` URL or a path starting with a single `/` (`ogImageUrlSchema`); `javascript:`, `data:` and other schemes are refused with `400 VALIDATION_FAILED`. The read shape accepts any stored string.
  - **Contracts:** `effectiveOrderRules` and `effectiveKeys` are documented as applying no availability — a buyer-facing caller filters with `filterAvailable` first.

- 62b9a1c: Search, the sitemap and product feeds follow product data scopes per sales channel and language.

  - **Search:** a channel index carries every member that is on in at least one channel language; each document gains `liveLanguages`, `publishFromMs`, `publishUntilMs` and the channel-effective `visibility` and `allowedOrganizationIds` (all filterable). A query filters on the request language, the publication window at query time and the caller's audience, so a page is cut from available hits only; hydration asks `catalog` again for every hit. On the first reindex-scheduler tick after the upgrade (about a minute after start) the worker process makes those fields filterable (and `localizedNames` searchable) on every existing channel index without a reindex, changing a setting only where it is missing, so queries keep using the index; documents indexed before the upgrade are served as before. **Upgrade step:** run one reindex per sales channel (the `search_reindex` bulk operation or the reindex CLI) so the window and per-language filters are exact. `SearchIndexerOptions` requires `availability`; `SearchQueryService` takes the availability port as its sixth argument.
  - **Sitemap:** lists a product when it is available in the channel to an anonymous visitor at generation time — on in a channel language, inside its publication window, admitted by the channel's audience rule — with one URL per live language (`?lang=<code>` outside the channel's default). A product off globally but on in the channel is listed; one switched off in the channel is not.
  - **Product feeds:** the eligibility floor is effective availability at the feed's channel and language for an anonymous reader (scoped status, publication window, channel audience) instead of the global status; the selection preview counts the same set.
  - **Search, effective names:** documents carry `localizedNames.<language>` — the Name shown at the channel in each live language (channel overrides applied) — and a query searches `localizedNames.<request language>` beside the fields it always searched. Should an index still lack `localizedNames` as a searchable field, the query is asked again without that restriction, so search keeps working.

  **Release note — after upgrading:** run one `search_reindex` per sales channel. Until then the window, per-language and effective-name parts of search are approximate (documents indexed before the upgrade are served as before). The storefront listing's name sort now follows the effective name shown in the request's channel and language instead of the product slug, so its order changes for products whose name and slug sort differently; name-sort cursors issued before the upgrade start the list again.

- 9598e15: The SEO screen's meta-tag editor loads a scope as soon as it is selected (Load refreshes it), keeps the channel and language selectors disabled while a request is in flight and ignores an answer for a scope no longer selected, so an override can only be saved to the scope on screen. Switching away from unsaved changes and **Use inherited** now ask first; for a product the editor waits for the product's sales channels. The screen opens with an entity selected when its address carries `?entityType=product&entityId=<id>`, which is where the product editor's SEO link now points; an `entityId` that is not a UUID is ignored, and the editor encodes the id in every request path it builds.
- 4de595c: The SEO meta editor routes (`GET`, `PUT`, `DELETE /api/v1/admin/seo/meta/:entityType/:entityId`) answer `404 NOT_FOUND` for an `entityId` that is not a UUID, where PostgreSQL's refusal used to surface as a 500.
- 1a6c47e: The SEO screen's meta-tag editor addresses a product override by sales channel as well as language: the channel list holds the product's own sales channels, a channel offers its own languages or the whole channel, the effective values say where each one comes from (channel and language, whole channel, language, or the product itself), and **Use inherited** removes the override at exactly the selected scope. The admin meta read answers `sources` beside `resolved`. Categories keep the language rows only.
- a76d6ee: SEO overrides per sales channel and per sales channel × language.

  - Migration `20261025T215911_seo_meta_override_channel_scope.ts` adds `seo_meta_overrides.sales_channel_id`, makes `locale` nullable (at least one of the two is set) and replaces the `(entity_type, entity_id, locale)` unique with one partial unique per scope. Existing rows are language overrides, unchanged.
  - `GET|PUT|DELETE /api/v1/admin/seo/meta/:entityType/:entityId` take an optional `channelId` (query for GET and DELETE, body for PUT) beside `locale`; naming neither is still the `en-US` row. Only a product takes a channel (`422 VALIDATION_FAILED` otherwise); a channel the product is not in, or a language the channel does not offer, is `422 SCOPE_INVALID` on PUT and allowed on DELETE. Each field resolves channel × language → channel → language → derived.
  - Writes are the Commands `seo_meta_override.upsert` and `seo_meta_override.delete`: one audit entry per request, with the full override before and after (an update's `before` is no longer `null`); deleting nothing writes no entry. `MetaTagResolverService` takes the `commandBus` instead of an audit sink.
  - New port `seoProductMetaPort` (`resolveForProduct`, `listScopesForProduct`).

- 678fed1: The sitemap lists one URL per language a product is live in, each on the product's effective URL key in that language (`catalogProductUrlKeyReadPort`), with `?lang=` off the channel's default language. A `product.updated.v1` that changes a product's scoped status, publication window, audience or URL keys marks every channel's cached sitemap stale, so the next request regenerates it.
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

## 0.108.0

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

## 0.107.0

### Patch Changes

- 248a9df: Routes a visitor reaches before signing in, or that arrive with no storefront channel, declare
  `salesChannelAccess: 'open'` and stay reachable when an operator closes a sales channel to
  anonymous visitors: administrator sign-in and sign-out, second-factor verification and set-up
  tickets and federated sign-in (both surfaces), `GET /api/v1/i18n/config`, the dictionary reads the
  registration form uses, the crawler policy, product-feed downloads by token, and the newsletter
  confirmation, unsubscribe and tracking links.
- f61fea3: `GET /api/v1/storefront/seo/crawler-files` declares `salesChannelAccess: 'open'`, so a sales
  channel closed to anonymous visitors still answers it, and the answer carries the channel's
  `anonymousAccess`. A storefront uses it to keep serving `robots.txt` and `llms.txt` on such a
  store: `robots.txt` disallows everything for every crawler and names no sitemap, and `llms.txt`
  names the store and says its content is for signed-in customers only. The custom `robots.txt`
  instructions and the additional `llms.txt` content are not served on a closed store; they are
  kept and return when the store is opened again. An open store's answer is unchanged apart from
  the new member.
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

## 0.106.0

### Minor Changes

- fc23f9e: An operator can add rules to a sales channel's `robots.txt`: **Settings → SEO → Custom robots.txt instructions**.

  The text is appended to the rules the storefront generates itself — after them, separated by one
  blank line — for all sales channels or per channel. The generated rules (the closed address
  families and the `Sitemap:` line) are unchanged and cannot be edited or removed from the Settings
  screen. With no text, `robots.txt` is byte for byte what it was. Resetting the setting removes the
  text. A saved change is served within about two minutes.

  The text is served as written: every character is kept, in order. Two things about line breaks
  are made uniform — every line break is served as a line feed (`LF`), whether it was saved as `LF`,
  `CRLF` or `CR`, and the file ends with exactly one — and one byte order mark (`U+FEFF`) at the
  very start of the text is not served, because a crawler does not recognise the line it is
  attached to. Nothing in the text is validated.

  The generated lines cannot be changed, but their effect on one crawler can: a group written for a
  crawler by name replaces the `*` group for that crawler. Repeat the generated rules in such a
  group if they should still apply to it. Indexing does not depend on it — the pages those rules
  close declare `noindex` themselves.

  **`robots.txt` does not take pages out of search results.** It controls what a crawler may fetch.
  To keep a storefront out of search use _Default robots_ = `NOINDEX`, and do not add `Disallow: /`
  on top of it: a crawler that may not fetch a page never reads its `noindex`. The setting's
  description says so, in English and in Polish.

  A text may be at most **64 KiB** (65 536 bytes of UTF-8). A larger one is refused when saved, with
  `400` `SEO_CRAWLER_TEXT_TOO_LARGE` and a message naming the limit, and the stored text is kept.

  **`/robots.txt` on the reference storefront is no longer a build-time file.** It is rendered per
  request, for the request's sales channel:

  - `200` with the generated rules and the channel's text; `Content-Type: text/plain; charset=utf-8`,
    `Cache-Control: public, max-age=60`, `Vary: X-Sales-Channel`, `X-Endora-Crawler-Files: 1`. Before,
    the file was prerendered and sent with `Cache-Control: public, max-age=0, must-revalidate` and
    `Content-Type: text/plain`;
  - the generated rules alone while the `seo` module is switched off, and against a backend that
    does not have this feature;
  - **`503` with `Retry-After: 120`** when the channel's text cannot be read and the storefront
    process has never read it — rather than a file that silently omits the operator's rules. A
    process that has read the text once goes on serving that version for as long as the backend
    cannot be reached. A storefront started while its backend is down therefore answers
    `robots.txt` with `503` until the backend is back; pages are unaffected;
  - `GET /robots.txt?part=system` answers the generated rules alone, without the route asking the
    backend, and is sent with `Cache-Control: no-store`.

  **If a reverse proxy or a CDN stands in front of a storefront that serves more than one sales
  channel**, check two things, because the file now differs per channel and the channel is named by
  the `X-Sales-Channel` request header: the proxy must set that header itself, per host, and not
  pass through a value a visitor sent; and a shared cache that ignores `Vary` on such a header must
  include it in its cache key or not cache `/robots.txt`. In nginx that is one line in the
  storefront's `location` block — `proxy_set_header X-Sales-Channel "<this host's channel code>";`
  for a multi-channel deployment, or `proxy_set_header X-Sales-Channel "";` to drop the header on a
  single-channel one, which is otherwise unaffected. The `nginx.example.conf` an instance was
  scaffolded with does not carry the line; this repository's `deploy/nginx.example.conf` now shows
  both, commented.

  The origin in the `Sitemap:` line is still `NEXT_PUBLIC_SITE_URL` as inlined at build time.

  What is new, by package:

  - `@endora-commerce/mod-seo` declares the multi-line setting `seo.robots_txt_custom` (default
    empty) with its name and description in `en` and `pl`; serves the public, channel-resolved
    `GET /api/v1/storefront/seo/crawler-files`
    (`{ "data": { "index", "follow", "robotsTxtCustom", "llmsTxtAdditional", "shop": { "name" } } }`,
    `Cache-Control: no-store`, `503` `MODULE_DISABLED` while the module is off, and `500` — never
    an empty text — when a stored value cannot be served); and declares the error code
    `SEO_CRAWLER_TEXT_TOO_LARGE`. `llmsTxtAdditional` is always `""` in this release.
  - `@endora-commerce/contracts` exports `storefrontCrawlerFilesSchema`,
    `storefrontCrawlerFilesResponseSchema`, the types `StorefrontCrawlerFiles` and
    `StorefrontCrawlerFilesResponse`, `composeCrawlerFile(base, extra)` (the join described above),
    `CRAWLER_TEXT_MAX_BYTES` and `ERROR_CODES.SEO_CRAWLER_TEXT_TOO_LARGE`. The schemas drop members
    they do not know.
  - `@endora-commerce/contracts` and `@endora-commerce/mod-settings`: `SettingWriteValidationInput`
    gains **`proposedValue`** — the value a settings write proposes, beside the per-channel
    projection it already carried. An all-channels write reaches no channel that has a value of its
    own, so on an instance where every channel has one the proposed value was in no channel's
    projection, and a validator whose rule is about the value itself could not see it. A module that
    contributes a `SettingWriteValidator` needs no change; code that _constructs_ a
    `SettingWriteValidationInput` (a test calling a validator directly) must now supply the member.
  - `@endora-commerce/cli`: the storefront that `endora new storefront` writes serves `robots.txt`
    as described above.

  **An existing storefront is not changed by upgrading, and until it is updated it ignores the
  setting**: its `robots.txt` stays the file it was built with, and the Settings screen shows a text
  nothing serves. To take the feature, apply these changes from the reference storefront to the
  storefront project, keeping any edits of your own:

  - **delete** `app/robots.ts`. It must go, and nothing will tell you if it has not: with both it
    and `app/robots.txt/route.ts` present, Next builds without a warning, goes on serving the old
    build-time file and never reaches the new route. The build's route list shows which one won —
    `○ /robots.txt` is the old file, `ƒ /robots.txt` is the new route;
  - **add** `app/robots.txt/route.ts` — the route;
  - **add** `lib/seo/robots-txt.ts` — what the route answers, and when it answers `503`;
  - **add** `lib/seo/robots-system-rules.ts` — the generated rules, moved out of `app/robots.ts`
    unchanged. **If you edited the `disallow` list in your `app/robots.ts`, carry your edits into
    `ROBOTS_SYSTEM_RULES` here**;
  - **replace** `lib/seo/crawler-policy.ts` with the new version. It now reads the crawler files as
    well as the default robots policy, and gives up a backend read that a frozen process left
    hanging instead of waiting on it for ever. If the project does not have this file yet, it has
    not taken the _Default robots_ feature either — add the file, and see that release's notes for
    `middleware.ts` and `app/layout.tsx`;
  - **edit** `app/reserved-segments.ts`: add `'robots.txt'` to `RESERVED_TOP_LEVEL_SEGMENTS`, and add
    the same entry to the deployment's `cms.reserved_slug_segments` setting if you maintain one;
  - in `test/seo/route-declarations.test.ts`, if you copied it, replace the import of
    `'../../app/robots'` with `ROBOTS_SYSTEM_RULES` and `robotsSitemapUrl` from
    `'../../lib/seo/robots-system-rules'`, as the reference's version does.

  `lib/seo/robots-txt.ts` imports `composeCrawlerFile` from `@endora-commerce/contracts/seo`, so
  **the storefront project needs `@endora-commerce/contracts` at this release or later** — unlike
  the _Default robots_ files, which needed no upgrade. `middleware.ts` and `app/layout.tsx` do not
  change in this release. Then rebuild the storefront;
  `curl -sI https://<your shop>/robots.txt | grep -i x-endora-crawler-files` shows the header once
  the new route is serving.

  The reference storefront's tests for these files (`test/seo/robots-system-rules.test.ts` with its
  fixture `test/seo/__fixtures__/robots-before.txt`, `test/seo/robots-txt-route.test.ts` and the
  additions to `test/seo/crawler-policy.test.ts`) are optional to copy. The fixture is the
  reference's own generated rules with `http://localhost:3000` as the origin; a project that edited
  its list edits the fixture to match.

- 4be4642: The storefront serves an `llms.txt` per sales channel, and an operator can add to it: **Settings → SEO → Additional llms.txt content**.

  **For an operator.** `/llms.txt` is a plain-text file that tells AI assistants what a shop is and
  where its public pages are. The storefront now serves one for each sales channel: a part it
  generates — the shop's name, links to the home page, the catalog, search, the blog and the contact
  page, and the sitemap — followed by the text you save in the new setting. The setting is empty by
  default, takes a value for all sales channels and a value per channel like any other, and holds at
  most 64 KiB, the limit of the `robots.txt` instructions. A saved change is served within about two
  minutes. The addresses in the generated part use the storefront's one public origin
  (`NEXT_PUBLIC_SITE_URL`, fixed when the storefront is built), as the sitemap does: a storefront
  that serves several sales channels names that origin in every channel's file, with each
  channel's own shop name.

  Two things to know before relying on it:

  - **A sales channel whose _Default robots_ is `NOINDEX` has no `llms.txt`.** The storefront answers
    `/llms.txt` with "not found" there, whatever the setting holds: a shop that asks search engines
    to stay away does not invite AI assistants in. The text is kept and is served again when the
    channel allows indexing. `robots.txt` is unaffected — it stays open on such a channel, as before.
  - **Switching the `seo` module off withdraws the file**, with the _Default robots_ policy and the
    custom `robots.txt` instructions. The module's description and its activation setting now say so.

  Below the field there is a preview, the same as the one beside _Custom robots.txt instructions_:
  one block that is the file, your lines marked inside it, under a heading that reads _llms.txt as
  served now_ or _llms.txt after saving_. On a `NOINDEX` channel it says _llms.txt is not served_,
  with the reason, in place of the block. The messages for a storefront that cannot be reached, has
  no address configured or did not confirm that it serves the file are the ones the `robots.txt`
  preview shows, and the request the backend makes for it is bound the same way — one `GET
<origin>/llms.txt?part=base`, no redirect followed, three seconds, 512 KiB, `text/plain` only,
  nothing of the administrator's request in it. As before, private and loopback addresses are not
  refused, and this preview tells a holder of `settings:read` slightly more about a configured
  address than the `robots.txt` one does: a `404` without the storefront's header is reported as
  "did not confirm that it serves llms.txt" rather than as "could not be reached", so an address
  where some HTTP server answers can be told from one where nothing does.

  No migration, no new environment variable, no new permission.

  The `seo` bundles also gain the name of the settings group and the name and description of the
  _SEO enabled_ setting, in English and Polish (`settingGroups.seo.name`,
  `settingLabels.seo.enabled.*`).

  **`robots.txt` no longer depends on _Default robots_ being readable.** A _Default robots_ value
  that is not one of the four choices — which takes a row written around the settings API — made
  `GET /api/v1/storefront/seo/crawler-files` answer `500`, so a storefront that had just started
  answered that channel's `robots.txt` with `503`, although the file has never depended on that
  setting. The endpoint now answers, and names what it could not read (below). Such a channel keeps
  its `robots.txt`; its `llms.txt`, which does depend on the setting, answers `503` until the value
  is repaired by saving _Default robots_ again. A storefront that has not been updated benefits
  too: its `robots.txt` is served as well.

  **In `@endora-commerce/contracts`.**

  - `storefrontCrawlerFilesSchema` gains an optional member, **`unreadable`**: the names of the
    members the backend could not read from what is stored — `CRAWLER_FILES_UNREADABLE_POLICY`
    (`'policy'`: `index` and `follow` are then both `false` and mean "not known") and
    `CRAWLER_FILES_UNREADABLE_LLMS_TXT` (`'llmsTxtAdditional'`: that member is then `''` and means
    "not known"). It is absent when everything was read. **Additive**: a consumer that does not read
    it is unaffected unless it reads `index`, `follow` or `llmsTxtAdditional` from this endpoint, in
    which case it should treat a named member as unknown rather than as its value. Unreadable
    `robots.txt` instructions still fail the whole answer with `500`.
  - `llmsTxtAdditional` now carries the channel's saved text; it was always `''`.
  - `GET /api/v1/admin/seo/crawler-files/preview?file=llms` now answers; it answered `400`. The
    `not-served` state means the storefront answered `404` **with** the `X-Endora-Crawler-Files`
    header — no file for that channel; a `404` without the header is `storefront-outdated`, with no
    `base`.

  **For a custom storefront.** To be previewed, `/llms.txt?part=base` answers the generated part
  alone, as `text/plain`, with `X-Endora-Crawler-Files: 1`; a channel with no file answers `404` with
  the same header. Answer `503` rather than a file while `unreadable` names `policy` or
  `llmsTxtAdditional`.

  **In `@endora-commerce/cli`.** The storefront that `endora new storefront` writes serves
  `/llms.txt` as described above.

  **An existing storefront is not changed by upgrading, and until it is updated it has no
  `llms.txt`**: the Settings screen shows the text, the preview says that the storefront did not
  confirm that it serves the file, and nothing serves it. To take the feature, apply these changes
  from the reference storefront to the storefront project, keeping any edits of your own. They
  assume the project has already taken the _Default robots_ and _Custom robots.txt instructions_
  changes that the other entries of this release describe — `lib/seo/crawler-policy.ts`, `lib/seo/robots-txt.ts`,
  `lib/seo/robots-system-rules.ts`, `lib/seo/robots-directive.ts` and `app/robots.txt/route.ts`
  exist, and `app/robots.ts` is deleted. If not, apply those entries first.

  - **add** `app/llms.txt/route.ts` — the route;
  - **add** `lib/seo/llms-txt.ts` — what the route answers, and when it answers `404` and `503`;
  - **add** `lib/seo/llms-txt-base.ts` — the generated part. It lists `SITEMAP_STATIC_ROUTES` from
    your `app/sitemap.ts`; **if you changed that list, give each of your routes a title in
    `LLMS_TXT_PAGE_TITLES`**, and name in `LLMS_TXT_CONDITIONAL_PAGES` any of them that can answer
    "not found";
  - **add** `lib/seo/llms-txt-pages.ts` — whether a conditional page is served right now (today:
    the blog), remembered per channel by the cache `lib/seo/crawler-policy.ts` exports;
  - **add** `lib/seo/crawler-file-response.ts` — the headers and the temporary failure the two files
    share;
  - **replace** `lib/seo/robots-txt.ts` and `lib/seo/crawler-policy.ts` with the new versions. The
    first now takes its headers from `crawler-file-response.ts`; the second reads `unreadable` and exports the channel cache the page question uses;
  - **edit** `lib/seo/robots-directive.ts`: `isDocumentPath` must answer `false` for `/llms.txt`, as
    the reference's version does. **Do not skip this one**: without it the storefront still serves
    the file, but while the backend is unreachable it answers `/llms.txt` with the outage page
    instead of the last version it knew;
  - **edit** `app/reserved-segments.ts`: add `'llms.txt'` to `RESERVED_TOP_LEVEL_SEGMENTS`, and add
    the same entry to the deployment's `cms.reserved_slug_segments` setting if you maintain one;
  - **make sure there is no `public/llms.txt`.** A file there is served instead of the route — for
    every channel, with no operator text, and on a channel set to `NOINDEX` — and neither the build
    nor the server says so. `curl -sI https://<your shop>/llms.txt | grep -i x-endora-crawler-files`
    shows the header when the route is the one answering.

  `middleware.ts` and `app/layout.tsx` do not change in this release. The new files import
  `composeCrawlerFile` from `@endora-commerce/contracts/seo`, so the storefront project needs
  `@endora-commerce/contracts` at this release — as the custom `robots.txt` instructions, another
  entry of this release, already require. Then
  rebuild the storefront — the build's route list shows `ƒ /llms.txt`.

  The reference storefront's tests for these files (`test/seo/llms-txt-base.test.ts`,
  `test/seo/llms-txt-route.test.ts`, and the additions to `test/seo/crawler-policy.test.ts`,
  `test/seo/robots-txt-route.test.ts`, `test/seo/middleware-robots.test.ts` and
  `test/seo/middleware-effect.test.ts`) are optional to copy.

- be99bb5: The Settings screen previews the `robots.txt` a sales channel's storefront serves, and a module can now contribute beside a setting it declared.

  **For an operator.** Below **Settings → SEO → Custom robots.txt instructions** there is now a
  preview of the file the selected sales channel's storefront serves, as **one block that is the
  file**: the lines the storefront generates, labelled read-only, then a blank line, then your own
  lines, marked with a bar and a label. With nothing unsaved the heading reads _robots.txt as served
  now_. As you type, the block follows the field and the heading becomes _robots.txt after saving_ —
  the file the storefront will serve once you save; until then it keeps serving the previous version.
  Under **All channels** you pick the channel to preview, and the preview names the channels that
  have a value of their own and are therefore not affected. On a channel whose _Default robots_ is
  `NOINDEX` it says that `robots.txt` stays open on purpose, and warns when your text forbids every
  crawler to fetch anything. An administrator who may read settings but not change them sees it too,
  and one who may not list sales channels is shown the system default channel. Nothing the storefront
  serves changes when you preview.

  The setting's description above the field is shorter: the preview now shows what the description
  used to explain.

  The generated rules are not copied into the backend or the Admin UI: each time, the backend asks
  the channel's storefront for them. So **the storefront must be reachable from the backend at the
  address the channel is configured with** — the channel's **Storefront URL** setting, else
  `STOREFRONT_BASE_URL`. When it is not, the preview says so and shows your text on its own; saving is
  never blocked. The three messages and what to do about each:

  - _The storefront could not be reached_ — no answer within three seconds, a refused connection,
    an error, a redirect, or an answer that is not a plain-text file. Check that the storefront runs
    and that the configured address is the one it answers at itself. The server log line
    `seo: the crawler-file preview could not show the storefront’s part` carries the reason.
  - _This sales channel has no storefront address configured_ — set **Storefront URL** for the
    channel, or `STOREFRONT_BASE_URL`.
  - _This storefront did not confirm that it supports custom instructions_ — it answered without the
    `X-Endora-Crawler-Files` header. Usually the storefront was scaffolded from a release before these
    settings existed: it serves only its generated rules and ignores both the custom instructions and
    _Default robots_. A proxy that strips the header, or a storefront updated only in part, looks the
    same. A matching notice now appears on the _Default robots_ row, so a shop is not believed to be
    out of search while its storefront may be ignoring the setting. Update the storefront's files as
    the notes of the release that introduced those settings list, and check that the header arrives.

  What the backend sends is one request per preview: `GET <origin>/robots.txt?part=system`, to the
  origin of the configured address only, with the channel's code in `X-Sales-Channel`. It follows no
  redirect, waits at most three seconds, reads at most 512 KiB, accepts only `text/plain`, sends no
  cookie or credentials, and stores nothing. A path or query in the configured address is not used.
  Private and loopback addresses are **not** refused, because an instance's own storefront is
  routinely reached at one; who may point a channel at an address is whoever holds `settings:write`,
  as before.

  No migration, no new setting, no new environment variable, no new permission.

  **For a module author: `settings.setting.after`.** `AdminZoneNameSchema` has a new member, mounted
  by the Settings screen once per setting row, below the field. Contribute to it to show what a
  setting you declared amounts to — a preview, a consequence, a warning:

  ```ts
  import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

  export const contributions: AdminContributions = {
    zones: [
      zoneComponent('settings.setting.after', () => import('./zones/FooterNotePreview.js'), {
        match: { settingCode: 'your_module.footer_note' },
        requiredPermission: 'settings:read',
      }),
    ],
  };
  ```

  The component receives `SettingsSettingAfterZoneProps`: `settingCode`, `ownerModule`,
  `channelCode` (the sales channel being edited, or `null` for the all-channels value), `draftText`
  (the text in the field **now**, saved or not, for a `string` setting; `null` for every other value
  type) and `dirty`. Narrow with `match` on `settingCode` or `ownerModule` — an unmatched
  contribution's chunk is never fetched. The props go one way: a contribution cannot change the
  value or hold up the row's save, and it should say in words when what it shows is not saved yet.
  The zone is not mounted for a `secret` setting, so a contribution never receives a secret's draft.
  A contribution vanishes with its module, and a failing one does not take the row with it.

  **If you render `SettingRowEditor` yourself.** `@endora-commerce/mod-settings`' row editor now
  mounts a zone, so it must be rendered under `AdminContributionsProvider` and the session
  providers, as every host screen that mounts a zone is. The Admin UI already does; a test that
  renders the row or `SettingsPage` on its own needs the providers around it.

  **In `@endora-commerce/contracts`.** New: `adminCrawlerFilePreviewQuerySchema`,
  `adminCrawlerFilePreviewResponseSchema`, `adminCrawlerFilePreviewSchema`,
  `adminCrawlerFilePreviewStateSchema`, `adminCrawlerFileSchema`, their inferred types, and
  `CRAWLER_FILES_CAPABILITY_HEADER` (`X-Endora-Crawler-Files`) — the response header by which a
  storefront says it serves crawler files the current way. A custom storefront that implements
  `?part=system` should send it; without it the preview treats the storefront as outdated. The
  endpoint is `GET /api/v1/admin/seo/crawler-files/preview?file=robots&salesChannelCode=<code>`,
  gated by `settings:read`. `salesChannelCode` is optional and means the system default channel; the
  answer names the channel it is about. `file=llms` is declared in the schema and answers `400` until
  `llms.txt` is served.

  `@endora-commerce/mod-seo` now declares `lucide-react` as an optional peer dependency, as the other
  module packages with an admin surface do; an application that has the Admin UI already has it.

  **In `@endora-commerce/cli`: `check:channel-resolution` no longer reports a header that is sent.**
  The rule's first signal flags every `x-sales-channel` string literal, because a module must not
  read that header from a request — the resolver does. A module that makes a request of its own to
  another server and names the sales channel in it was reported as well. The key of an object literal
  under a `headers:` property — `fetch(url, { headers: { 'X-Sales-Channel': channel.code } })` — is
  now exempt, as a CORS policy's `allowedHeaders` array already was. What stays reported: an
  element access on a headers object, a `.get(...)` argument, the name held in a constant, a
  computed key, a destructuring declaration, and a destructuring _assignment_
  (`({ headers: { 'x-sales-channel': code } } = request)`, also as the variable of a `for…of` or
  `for…in`), which has the exempted shape and is refused by its position.

- ddc9382: A sales channel's storefront can be taken out of search engines with one setting: **Settings → SEO → Default robots**.

  The setting offers `INDEX, FOLLOW` (the default), `NOINDEX, FOLLOW`, `INDEX, NOFOLLOW` and
  `NOINDEX, NOFOLLOW`, for all sales channels or per channel. For a channel whose value restricts
  something, the storefront adds the directive to what it serves for that channel: an
  `X-Robots-Tag` header on pages (not-found pages and the offline page included), on
  `/sitemap.xml`, on `/_next/image` and on the files under `public/`, and one extra
  `<meta name="robots">` in the `<head>` of the pages it renders for a request. Not-found pages
  and the statically built `/offline` page carry the header without the extra element — both
  already declare `noindex, nofollow` themselves — and redirects declared in `next.config.js`
  and the files under `/_next/static` carry neither. It only adds restrictions — a page that
  declares `noindex` for itself keeps its own tag — and `robots.txt` is not changed. With the
  default nothing is added. A saved change is in force on the storefront within a minute or two.

  **Switching the `seo` module off withdraws the directive**, so a channel set to `NOINDEX` becomes
  indexable again until the module is switched back on. The stored value is kept.

  What is new, by package:

  - `@endora-commerce/mod-seo` declares the setting `seo.default_robots`, serves the public,
    channel-resolved `GET /api/v1/storefront/seo/robots-policy` (`{ "data": { "index", "follow" } }`,
    `Cache-Control: no-store`, `503` `MODULE_DISABLED` while the module is off, and `500` — never
    a permissive answer — when the stored value is not one of the four choices), and declares two
    command-palette actions: `open-seo` (`catalog:write`) and `open-search-engine-robots`, which
    opens the Settings screen for holders of `settings:read`.
  - `@endora-commerce/contracts` exports `storefrontRobotsPolicySchema`,
    `storefrontRobotsPolicyResponseSchema` and the types `StorefrontRobotsPolicy` and
    `StorefrontRobotsPolicyResponse`. The schema drops members it does not know, so a later
    release can add one without an older consumer refusing the answer.
  - `@endora-commerce/cli`: the storefront that `endora new storefront` writes reads the policy
    and applies it. Its middleware now runs for every path except `/_next/static` (it used to skip
    public files, `/sitemap.xml`, `/robots.txt`, `/manifest.webmanifest` and `/_next/image`); for
    those paths it only adds the header. Measured on the reference storefront, that costs a public
    file about one millisecond. A storefront that already knows a channel's policy never waits
    more than a fraction of a second for a refresh; only the first read after a start is waited
    for, up to two seconds, once.

  **An existing storefront is not changed by upgrading, and until it is updated it ignores the
  setting.** `endora new storefront` copies the reference once and the project owns it afterwards.
  With an upgraded backend and an older storefront the Settings screen shows _Default robots_ and
  nothing acts on it — a channel set to `NOINDEX` stays indexable. To take the feature, copy these
  four files from the reference storefront into the storefront project, keeping any edits of your
  own. They import nothing from a package that an earlier storefront does not already have, so
  **no dependency has to be upgraded for them to build and run**:

  - `lib/seo/crawler-policy.ts` — new: reads the policy, caches it for a minute per channel, and
    keeps the last value it read while the backend cannot be reached;
  - `lib/seo/robots-directive.ts` — new: what the policy puts on a response;
  - `middleware.ts` — changed: the policy read, the response header, the request header for the
    layout, and the widened `config.matcher`;
  - `app/layout.tsx` — changed: renders the extra `<meta name="robots">` in both documents it
    returns. Do not move the directive into the layout's `metadata` export: a page's own `robots`
    replaces a layout's there, so it would be dropped on every page that declares one.

  Then rebuild the storefront. `curl -sI https://<your shop>/ | grep -i x-robots-tag` shows the
  header once a restricting value is saved.

  The reference storefront's tests for these files (`test/seo/crawler-policy.test.ts`,
  `robots-directive.test.ts`, `middleware-robots.test.ts`, `middleware-effect.test.ts`,
  `layout-robots.test.ts`, `layout-outage-render.test.tsx` and
  `test/conformance/robots-directive.spec.ts`) are optional to copy. One of them,
  `crawler-policy.test.ts`, compares the storefront's own check of the answer with the published
  schema and therefore needs `@endora-commerce/contracts` at this release or later in the
  storefront project; nothing else does.

  Two limits are stated in the module's documentation: files the backend serves (product images
  and other uploaded media) carry no `X-Robots-Tag`, and a storefront that starts while its backend
  is unreachable serves pages without the default directive until its first successful read.

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/admin-kit@0.106.0

## 0.105.0

### Patch Changes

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

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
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
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.9.8

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.9.7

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

## 0.9.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.9.5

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
  - @endora-commerce/platform@0.13.1

## 0.9.4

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

## 0.9.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.9.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2

## 0.9.1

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
  - @endora-commerce/platform@0.11.1

## 0.9.0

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

## 0.8.2

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.8.1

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

## 0.7.0

### Minor Changes

- 196fbfa: Six modules ship their admin surfaces, and the delivery-methods list becomes a zone its
  carriers contribute to.

  **New `./admin` subpath on six packages.** `@endora-commerce/mod-seo`,
  `mod-taxes`, `mod-credit-limits`, `mod-delivery-methods`, `mod-megamenu` and `mod-returns`
  each export `contributions` — an `AdminContributions` object — from
  `@endora-commerce/mod-<id>/admin`. Every component is a dynamic-import factory, so a
  consumer's bundler emits one chunk per screen. The routes are unchanged: `/seo`, `/taxes`,
  `/credit-limits`, `/delivery-methods`, `/megamenu` plus `/megamenu/:id`, and `/returns`
  plus its four sub-screens.

  Three things a consumer has to know about that half:
  - **The subpath needs a build.** `./admin` resolves at `dist/admin/index.js`, emitted by
    each package's new `tsconfig.ui.json`; a checkout that has not run
    `pnpm run build:packages` cannot resolve it.
  - **`@endora-commerce/admin-kit` and `react` become peer dependencies of all six.** The kit
    is where every screen's design-system import resolves, and `react` is peered rather than
    depended on so the application resolves one copy.
  - **Each package now ships an `i18n/` bundle carrying its own `nav.*.label`.** The sidebar
    label is module-relative — `nav.seo.label`, `nav.taxes.label`, `nav.creditLimits.label`,
    `nav.deliveryMethods.label`, `nav.megamenu.label`, `nav.returns.label` — resolved in the
    module's own namespace instead of the shared `core` one.

  **New in `@endora-commerce/contracts`:**
  - `AdminZoneNameSchema` gains `'delivery_method.list.integrations'`, the first member whose
    host is not the product editor, with `DeliveryMethodIntegrationsZoneProps` (empty: the
    host renders one card per shipping integration and has no identifier to name one by) and
    its `AdminZonePropsMap` entry.
  - `KnownIconNameSchema` gains `'Newspaper'`, which `megamenu`'s sidebar entry names now
    that it declares its own row rather than importing the glyph.

  **New in `@endora-commerce/admin-kit`:** `DeliveryMethodIntegrationsZoneProps` is re-exported
  from `./contributions`, and `resolveIcon('Newspaper')` answers.

  **`mod-dhl-parcel` and `mod-inpost` each gain a zone contribution**, on the `./admin`
  subpath they already had:

  ```ts
  zoneComponent(
    'delivery_method.list.integrations',
    () => import('./zones/DeliveryMethodIntegrationCard.js'),
    {
      weight: 100,
      requiredPermission: 'dhl_parcel:read',
    },
  );
  ```

  `delivery_methods` used to render both cards itself, with each carrier's title, description,
  route and permission code written into its own file. A third carrier now needs no edit to a
  file its author does not own, and the presence gate, the permission gate and the ordering are
  the zone renderer's.

  Nothing is removed and no existing export changes shape, so a consumer of any package's
  `./backend`, `./migrations` or root subpath is unaffected.

- 3ad96d8: Ten new packages: the first **batch** of modules to leave `backend/src/modules/`
  (feature 080, T040b). Five moved one at a time before them; these ten move together, and
  the properties below are the same ten times over.

  **One changeset, not ten, and that is a judgement rather than a shortcut.** A changeset is
  written for the consumer of a package, and for a package that did not exist a moment ago
  there is no upgrader to instruct — every one of the ten says the same thing, _"this package
  now exists, here are its subpaths, and here is what it deliberately does not export"_. Ten
  files carrying one rationale would be nine copies of a derived fact. What genuinely differs
  per package is its layer inventory, and that is the table below.

  Every subpath is compiled output (D-164); none has a root wildcard; each package's `.` is
  its `manifest.ts`, where the generated manifest index reads the module's identity, its
  `dependencies`, its permission codes, its command-palette actions, its settings and its
  activation control.

  | Package                                | Subpaths                         | Entities                          | Migrations | Ships          |
  | -------------------------------------- | -------------------------------- | --------------------------------- | ---------- | -------------- |
  | `@endora-commerce/mod-health-checks`   | `.`, `./backend`                 | —                                 | —          | `dist`         |
  | `@endora-commerce/mod-audit-logs`      | `.`, `./backend`                 | —                                 | —          | `dist`         |
  | `@endora-commerce/mod-addresses`       | `.`, `./backend`                 | `Address`                         | —          | `dist`         |
  | `@endora-commerce/mod-currencies`      | `.`, `./backend`                 | `Currency`                        | —          | `dist`         |
  | `@endora-commerce/mod-languages`       | `.`, `./backend`, `./migrations` | `Language`                        | 1          | `dist`         |
  | `@endora-commerce/mod-seo`             | `.`, `./backend`, `./migrations` | `SeoMetaOverride`, `SitemapCache` | 1          | `dist`         |
  | `@endora-commerce/mod-analytics`       | `.`, `./backend`, `./migrations` | `AnalyticsEvent`                  | 1          | `dist`         |
  | `@endora-commerce/mod-import-export`   | `.`, `./backend`                 | —                                 | —          | `dist`, `i18n` |
  | `@endora-commerce/mod-shipments`       | `.`, `./backend`, `./migrations` | `Shipment`                        | 2          | `dist`         |
  | `@endora-commerce/mod-payment-methods` | `.`, `./backend`, `./migrations` | `PaymentMethod`                   | 2          | `dist`, `i18n` |

  **`./backend` publishes `registerModule(ctx)` and an `entities` array, and no entity class by
  name** (D-168). The classes in that column are imported to build the array and are exported
  under no name, so `import type { PaymentMethod } from '@endora-commerce/mod-payment-methods/backend'`
  does not compile in a consumer's tree, whoever the consumer is. A foreign key still works —
  `shipments.order_id -> orders.id` is between two column names and needs the table, never the
  owner's class.

  **Three of the ten own no table, and say so with an empty array rather than by omission.**
  `health-checks`, `audit-logs` and `import-export` export `entities: readonly never[] = []`.
  The distinction is not cosmetic: the platform's package loader answers a _missing_ export with
  `[]`, so "this module has no table" and "somebody forgot the array" would otherwise arrive as
  one silence, whose only symptom is a query against a table nobody created.

  **`./migrations` publishes a `migrations` array plus each class by name.** The asymmetry with
  `./backend` is deliberate — `mikro_orm_migrations` persists the class name, so it is a string
  every already-migrated database holds, while an entity class name is contract to nobody.

  **Two behavioural removals, both in `./backend`, both affecting no caller in this repository.**
  `@endora-commerce/mod-currencies/backend` no longer re-exports `CURRENCY_CHANGED_EVENT` and
  `@endora-commerce/mod-languages/backend` no longer re-exports `LANGUAGE_CHANGED_EVENT`. Both
  constants live in `@endora-commerce/contracts` and have since feature 075's Phase P; the
  re-exports were that phase's compatibility shim, kept for consumers that turned out not to
  exist. Import them from `@endora-commerce/contracts`, which is where the one and only
  `dictionaries` consumer already reads them.

  ```ts
  // before — from the module barrel
  import { CURRENCY_CHANGED_EVENT } from '@endora-commerce/mod-currencies/backend';
  // after — from the contracts package, where the constant is declared
  import { CURRENCY_CHANGED_EVENT } from '@endora-commerce/contracts';
  ```

### Patch Changes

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

- 2c8635b: Fix UnoPim media downloads: a stored media path now resolves to `<baseUrl>/storage/<path>`, the address Laravel's public disk actually serves, instead of `<baseUrl>/media/<path>`, which answered 404 for every file. An absolute `http://` media address is also left as-is rather than being appended to the base URL.

  Allow local development instances to fetch UnoPim media over HTTP when the development-only environment override is enabled.

  Import UnoPim attribute and option labels per locale, split comma-separated multiselect values, and map boolean source values onto the auto-created yes/no options. `CatalogProductWritePort` now exposes `patchAttributeOption` so a later import can refresh option labels.

  The UnoPim import-run detail now includes the recorded per-record issues so the operator can see why a run finished with issues.

  Import now reads UnoPim 3 `GET /configurable-products` in addition to `GET /products`, and maps `super_attributes` / `variants` onto Endora configurable products. Previously only the simple-product list was walked, so configurable parents were created as simple products.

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
  - @endora-commerce/platform@0.7.0

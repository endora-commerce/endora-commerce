# @endora-commerce/mod-import-export

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- 4b8e9e2: Every CSV export of the import centre starts with a UTF-8 byte order mark, so a spreadsheet opens letters such as `ą` and `ż` right. Until now only the files with SEO columns had one. A program that reads `GET /api/v1/admin/export/:entity.csv` finds the mark before the first column's name, and must read the file as UTF-8 with a byte order mark. The separator stays a comma, and an exported file still imports unchanged (#3046).
- 146e19c: **Breaking.** The `stock` file names each row's warehouse, and a stock file read back changes nothing (#3792). The export has a fifth column, `warehouse_code`, with the code of the row's warehouse, the default warehouse's included; it is the last column, so the first four keep their positions. The import reads it when the file has it.

  What now fails, and how to repair the file:

  - **Two rows for the same product and variant in a file without `warehouse_code`** are both refused (`repeated_stock_row_no_warehouse`). Until now the later row replaced the earlier one, so reading back an export of a product kept in two warehouses moved stock into the default warehouse. Add a `warehouse_code` column naming each row's warehouse, or keep one row per product and variant. A file with the column refuses two rows for the same product, variant and warehouse (`repeated_stock_row`).
  - **A `warehouse_code` column was ignored until now**, and every row went to the default warehouse. It is now read: a code no warehouse has is refused (`unknown_warehouse`). A row for a switched-off warehouse is accepted, and changes nothing, when its quantity is the one stored there, 0 where no stock is stored; any other quantity is refused (`inactive_warehouse`), so switch the warehouse on before changing its stock. An empty cell still means the default warehouse.
  - **A row without `variant_id` for a product that counts stock per variant** is refused (`stock_kept_per_variant`). It used to be reported as imported while it counted in no total. Give each variant's quantity instead.

  A file without `warehouse_code` keeps its meaning: every row goes to the default warehouse. That holds for an export made before this release too: export the stock again before the first stock import after the upgrade. Each refused row is listed by its row number with its `code`, and the other rows are stored. A file read back that changes no quantity records no entry in the audit log and sends no low-stock or back-in-stock message.

- c25addc: **Breaking.** The delivery and the payment surcharge of a new order take the VAT rate of its goods (issue #904). Their prices do not change: they are gross, and the VAT is taken out of them. When the goods have several rates, each price is split in proportion to the net value of the goods at each rate. Goods sold without VAT are delivered without VAT. A promotion that makes the delivery free or cheaper now lowers the delivery itself, so there is no VAT on it.

  An order placed before the upgrade keeps both without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

  What changes in the data:

  - `taxTotal` is the order's whole VAT. It used to leave out the delivery and the surcharge, because they carried none.
  - `deliveryTotal` is what the buyer pays for the delivery, and `discountTotal` what was taken off the goods. A delivery discount used to be in `discountTotal`.
  - **Add up the net rows or the gross rows, never a mix.** `subtotal + taxTotal + deliveryTotal + paymentSurcharge - discountTotal` no longer makes `total`. `subtotal + deliveryNet + paymentSurchargeNet + taxTotal - discountTotal` does, and so does `subtotalGross + deliveryTotal + paymentSurcharge - discountTotal`.
  - Every order reply and both total previews carry `subtotalGross`, `deliveryNet`, `paymentSurchargeNet` and `vatRows`, the VAT per rate, so that a client computes none of them. `vatRows` is `null` on an order whose lines do not reproduce its VAT, one placed before 0.108.0.
  - **The orders CSV export** follows the same meaning: `tax_total` holds the VAT of the delivery and the surcharge, `delivery_total` is what was charged and `discount_total` is without the delivery discount. Adding `subtotal`, `tax_total` and `delivery_total` counts the VAT of the charges twice. The new last column `vat_method` says which rule a row follows: `per_rate_charges` for this one.
  - `appliedPromotions[].amount` still holds what each promotion took off, a free delivery included, so these amounts no longer add up to `discountTotal`.
  - When the products are free, or cost too little to take a rounding difference, a charge can be lowered by it. The previews and the order carry the lowered amount.
  - `chargeLines` holds the split of both charges as the order stored it, and `orders.vat_method` is `per_rate_charges`.
  - An invoice, a proforma or a correction can hold several lines of the kind `delivery` or `payment_surcharge`, one per rate. Every line of a correction now records its `lineKind`; its goods, price reduction and discount lines used to carry `null`.
  - `OrderRecord.vatMethod` is new and optional.
  - `OrderReturnContext.chargeLines` is new and required: an overlay that builds this context must set it. `null` says the charges carry no VAT. `OrderReturnContext.vatMethod` stays `per_rate` for the new orders.

  The checkout, the order pages and the confirmation e-mail show net rows to a buyer who sees net prices and gross rows to one who sees gross prices only, with the VAT per rate. The administration panel shows net rows. `OrderTotalsLabels` gains `subtotalGross`, `taxIncluded`, `net` and `gross`, with their `emailComponents.orderTotals.*` keys, and the `core` keys `orderCreate.summary.delivery`, `.discount`, `.paymentSurcharge`, `.subtotal`, `.tax` and `.total` are removed: the screen uses the `orderDetail.totals.*` keys.

### Patch Changes

- d7d5ae9: A categories import that changes the name, parent, order or visibility of an existing category is now followed by the shop at once, as a save in the category editor is. Before, the category pages, the lists and the menus showed the old state for several minutes, and the search index kept it until the next full reindex. The import announces `category.updated.v1` once for each category that really changed; a file that repeats what the categories hold announces nothing. The search index, the price surface and the page directives answer the whole import once instead of once per category.
- 899b3f0: A categories import now announces `category.created.v1` once for each category it creates, as the admin panel does. When two category changes are saved at the same moment, each save is answered only once its own prices are marked and its cached pages are dropped.
- 8ec73a1: The stock import stores the good rows of a file and lists the bad ones; until now one bad row refused the whole file. It says which products count stock per variant from now on, and the stock export leaves out the quantities that do not count (#3558).
- 474bb84: Shorter admin field hints: every English `…Hint` text is now at most 80 characters, and its Polish counterpart is shortened to match. The keys and their interpolation placeholders are unchanged; the longer explanations remain on the modules' documentation pages (#3583).
- d427a17: Two imports of redirects undone one after the other, the newer first, are now undone completely, and so is an import whose redirects a bulk delete removed and its undo put back. A redirect that says exactly what the import wrote no longer counts as changed since. An import applied before this release keeps the old rule. The list of redirects an undo left as they are names each by its old address instead of an id: `POST /api/v1/admin/url-redirects/imports/:id/revert` answers a `sourceDisplay` with each conflict. Once a file of redirects, product reviews or filter landing pages is applied, the counters of the import centre say _Created_ and _Changed_ instead of _To create_ and _To change_.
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

- 3bee2d4: The import/export centre offers URL redirects while `url_redirects` is present, as the `url-redirects` entity: export with `url_redirects:read`, import with `url_redirects:write`. With the module off the entity is not listed and its slug answers `404`, as an unknown one does.

  - The export takes the rule list's filters (`channelId`, `languageCode`, `origin`, `enabled`) and reports in `X-Export-Omitted-Not-Visible` how many rules it left out because the administrator may not see their target. A note beginning with `=`, `+`, `-` or `@` is written so a spreadsheet shows it as text, and the import reads every cell back, so an exported file re-imports unchanged.
  - `POST /api/v1/admin/import/url-redirects` takes `dryRun`, `flattenChains` and `fileName`, and accepts files of up to 20 MiB. A refused row does not stop the run: the report carries `summary` (created, updated, unchanged, deleted, skipped, refused), `rows` (each listed row's outcome, code, details and sentence by its spreadsheet row number, and each warning's code and sentence in `warningMessages`), `rowsTruncated` and, for an applied file, `importId`; `errors` stays empty. The sentences are in the language the request is answered in, the one the error envelope resolves; the codes are the same in every language.
  - The centre's screen checks a URL redirects file first and shows that report before "Apply", with the choice to point chains at their final page. It shows each row's sentence with its code beside it, and labels only the outcomes, the counts and the column refusal itself.
  - Entity slugs may contain a hyphen. `ImportExportService.exportFile(entity, query)` answers the file and the omitted count; `exportToCsv` is unchanged.

- 9192f49: While `product_reviews` is on, the import/export centre offers **Product reviews** (`GET /api/v1/admin/export/product-reviews.csv`, `POST /api/v1/admin/import/product-reviews`, up to 20,000 rows and 10 MiB).

  - The import is checked first and applied second. A refused row is reported with its number and reason and does not stop the others. A review with the same `source` and `external_id` is never imported twice.
  - An imported `approved` review is shown at once, without the check for links and words that hold a review. Import reviews nobody has moderated as `pending`.
  - An imported review keeps its date, has no customer account and is shown as _Verified purchase (previous shop)_ or _Imported, not verified_.
  - The export needs `product_reviews:read`; the import needs the new permission `product_reviews:import`, which only a role with every permission holds after the upgrade. An administrator limited to some products is refused both, and one limited to some organizations is refused the import with `403 PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY`.
  - `product_reviews` publishes the port `productReviewImportPort`. Each batch of 500 rows is one audited Command `product_review.import`, whose entry holds counts only.

- 005a6a2: The products import can write the robots directive and the canonical page (spec 220). No import file has these columns yet: the file adapter that reads `SEO_PRODUCT_FILE_COLUMNS` comes with spec 216.

  - `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` has the rows `seo:robots` and `seo:canonical`, both refusing `NULL`. `readSeoPageRobotsCell(cell)` reads a robots token in any letter case.
  - `@endora-commerce/mod-seo`: a check for each column, refusing one cell at a time as `invalid_robots` or `canonical_*`. The SEO screen, the product save and a file refuse a canonical cell through the same check. `seoProductMetaWritePort` stores `robots` and `canonical` beside the five metadata fields. A product change drops the cached directives of the product's page only when its robots directive or canonical changed, not on every SEO change.
  - `@endora-commerce/mod-import-export`: the import report has a sentence for each of these refusals (English and Polish).

- 16f6eaa: The import/export files carry each page's robots directive and canonical page (specs 216 and 220).

  - `@endora-commerce/contracts`: `SEO_META_SHEET_VALUE_COLUMNS` has the rows `robots` and `canonical`, after `ogImageUrl`; both refuse `NULL`.
  - `@endora-commerce/mod-import-export`: the SEO metadata sheet exports and imports the two columns, and the products file's `seo:robots` and `seo:canonical` are documented.
  - `@endora-commerce/mod-seo`: an import of the sheet and its undo write the two values, restore them, and announce the pages they changed, with every page that names one of them as its canonical page, through `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`. An undo made while CMS is off names no key for a CMS page instead of failing.
  - `@endora-commerce/mod-seo`: the storefront is told of up to 1 000 changed pages in one call instead of 200, which shortens a large import.

- 00fed78: The import/export centre offers **Filter landing pages** while that module is on: `filter_landing_pages:read` exports and `filter_landing_pages:write` imports. The file is checked before it is applied, as URL redirects are, and may be 20 MiB.
- 77e1d33: **Breaking.** Issue #2670 — the categories file carries each category's URL keys per sales channel and language, and matches rows by `id`.

  - **`@endora-commerce/mod-import-export`**: the categories export writes `id` first, then the existing columns, then one `urlKey@<channel code>` column per sales channel followed by one `urlKey@<channel code>/<language>` column per language the channel offers, channels by code. A cell holds the category's own key at that scope and is empty where the category inherits. On import the same columns are read with the products file's header grammar (channel codes and languages compared ignoring case): a key sets it, `INHERIT` removes the own key, an empty cell changes nothing and `NULL` or a key outside the grammar is a row error. An unknown channel code, a language the channel does not offer, a scope named twice, or `slug` together with `urlKey` refuses the whole file with `400 VALIDATION_FAILED`. A bare `urlKey` column is accepted as the Global key column in place of `slug`, and a refused Global key is then reported under `urlKey`. `ProductsFileError` now extends the new `ImportFileError`, which every file-level refusal of an adapter throws.
  - **`@endora-commerce/mod-catalog`**: `catalogBulkImportPort.importCategories` writes every key through the category URL-key writer, inside the file's one `catalog.categories.import` Command. A row with `id` is matched by it (an unknown id is a row error) and its `slug` renames the Global key; any other row is matched by its slug after normalisation (NFC, lower case), among live categories only. A taken Channel or Channel × language key, a rename to a taken Global key, and each new key beyond the file's 1 000th are reported in `fieldErrors` (`CATEGORY_URL_KEY_TAKEN`, `CATEGORY_SLUG_TAKEN`, `limit_reached`) and the rest of the file applies; a slug outside the key grammar, or a new category whose Global key another live category holds (`CATEGORY_SLUG_TAKEN`), is a row error and the file applies nothing. New categories are created before the file's renames and key changes. A key equal to the stored one is not written, so a file exported and imported unchanged writes no key and announces nothing. The audit entry's after-state gains `urlKeys: { written, skipped }` when the file wrote or refused a key. Each category whose keys changed emits `category.url_keys.updated.v1` once, and `category.updated.v1` too when its Global key changed. New `exportCategoryUrlKeys()` answers every live category's own Channel and Channel × language keys.
  - **`@endora-commerce/contracts`**: `CategoryImportRow` gains the optional `id` and `urlKeys` (`CategoryImportUrlKey[]`: a `CategoryUrlKeyWrite` on a channel, with the file `column` echoed in `fieldErrors`). `CatalogBulkImportPort` gains `exportCategoryUrlKeys(): Promise<CategoryUrlKeyExportRow[]>`. The doc comment of `BulkImportReport.fieldErrors` names the categories codes.

  **Breaking change.** A categories file is now held to the URL-key grammar: a `slug` that is not lower-case words joined by hyphens (at most 160 characters) after NFC and lower-casing — `akcesoria_ogrod`, `wiertarki.html` — is a row error, and the file applies nothing; rename such a row's slug in the file before importing it. A slug in another case names the existing category instead of creating a second one, and a row no longer matches a deleted category. The export has more columns than before, so a tool that reads it by position must read it by header. An implementation of `CatalogBulkImportPort` outside this repository must add `exportCategoryUrlKeys`. The upgrade note is _Categories get URL keys per sales channel and language_ on the 0.117.0 upgrade page.

- c23145e: Issue #2670 — a category URL key whose new address is where a URL redirects rule starts is asked about or reported, while the URL redirects module is on.

  - **`@endora-commerce/mod-catalog`**: before a category key write, catalog asks `urlRedirectRuleReadPort.rulesAtSources` which enabled exact-address rules start at the addresses the write gives the category (a new key at its scope, a new Global key on every channel), on that channel or on all channels, in that language or in none, leaving out rules that lead to the category itself. The admin `POST` and `PATCH …/catalog/categories` refuse such a write with `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`, `details.shadows[]` listing `{ channelId, channelCode, languageCode, key, path, ruleId, applies }`, and write nothing; the same request with the keys in `confirmRedirectShadows` saves, and its audit entry's after-state carries `confirmedRedirectShadows: [{ key, ruleIds }]`. `catalogCategoryCommandPort.setUrlKeys` writes the key and adds `warnings: [{ kind: 'shadows_redirect', ruleId, applies }]` to its outcome. The categories file writes the key and adds `{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }` to the report's `warnings`, asking once per sales channel for the whole file, in lookups of at most 1,000 addresses; in the file, a rule that leads to the row's own category is reported too. The category editor turns the refusal into a confirmation naming each address with its sales channel and whether its rule applies always or only when no page is found, and says that a rule that always redirects gives way to the category on a channel that requires signing in or when its target is not public: Cancel saves nothing, Save anyway sends the request again with the keys confirmed. The manifest declares `urlRedirectRuleReadPort` as a `degrades-without` edge on `url_redirects`: while that module is off the port is not resolved, nothing is asked and nothing is reported. The error code `CATEGORY_URL_KEY_SHADOWS_REDIRECT` has an English and a Polish message.
  - **`@endora-commerce/mod-import-export`**: a categories file that names its Global key column `urlKey` reads that column in a redirect warning too.
  - **`@endora-commerce/contracts`**: `ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT`; `categoryUrlKeyShadowsRedirectDetailsSchema` entries carry `channelCode`.

  **Behaviour change.** With URL redirects on, an admin category save whose new key lands on a redirect rule's address answers `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` until it is sent again with `confirmRedirectShadows`. An API client that saves category keys should read `details.shadows` and confirm, or choose another key.

- b0f26ca: Issue #2670 — the import screen shows the whole import report, for every entity, not only the number of imported rows.

  - **`@endora-commerce/mod-import-export`**: after a one-step import (every entity except products and URL redirects), the sentence beside the upload button says whether the file was imported, imported with warnings, imported with refused cells, had no data rows, or was rolled back. Below it the screen lists the refused rows, the refused cells (`fieldErrors`) by row, column and reason, and the warnings, each with its spreadsheet row number (the header is row 1). A warning's 0-based `index` is converted to that row number, so the same row has the same number in every list. Each list shows its first 100 entries, then how many more the whole list holds. The outcome sentence is the one thing announced to screen readers; the lists are not live regions. The categories file's refused URL keys (`CATEGORY_URL_KEY_TAKEN`, `CATEGORY_SLUG_TAKEN`, `limit_reached`) and the `url_key_shadows_redirect` warning have their own sentences, in English and Polish, on the products import too. A warning kind the screen does not know is shown with its row and column where it has them, otherwise as a generic warning; a refusal code it does not know is shown as it came. The translation keys `products.warning.generic*` and `products.fieldErrors.*` are renamed `report.warning.generic*` and `report.fieldErrors.*`.

- dd80c03: Every import refuses a file that is not UTF-8 (`specs/216-seo-metadata-import-export/`, FR-027 and FR-045). This is a change of behaviour for every entity's import, products, categories, stock and URL redirects alike, and for API callers as well as the admin. It is not part of the SEO columns.

  - `@endora-commerce/mod-import-export`: `POST /api/v1/admin/import/:entity` with a `text/csv` body decodes it as strict UTF-8. A body holding a byte that is not valid UTF-8 is refused as a whole with `400 VALIDATION_FAILED` and one detail, `{ path: 'body', issue: 'row N: not valid UTF-8', code: 'not_utf8', row: N }`. `row` is the first CSV row holding such a byte; the header is row 1, and a line break inside a quoted cell does not start a new row. The message says to save the file as "CSV UTF-8" and upload it again. Before, a Windows-1250 file was imported with its non-ASCII letters replaced. A byte order mark is still accepted. The character U+FFFD inside a cell is valid UTF-8 and is accepted, so an export of data that an earlier import left holding it imports again unchanged. A body sent as a JSON string is read as text, as before. A JSON body that is not a string is now `400 VALIDATION_FAILED`, `details: [{ path: 'body', issue: 'expected the CSV file itself as a text/csv body' }]`; before, it was a `500`.
  - `@endora-commerce/mod-import-export`: the admin import screens send the chosen file as its bytes with `Content-Type: text/csv` instead of reading it as text in the browser, and word a `not_utf8` refusal in the operator's language with its row and the remedy: save the file in Excel as "CSV UTF-8 (Comma delimited)" and upload it again.
  - `@endora-commerce/admin-kit`: `apiClient` sends a `Blob` body, a `File` included, as it is, under the content type the caller sets, instead of JSON-encoding it. Every other body is still sent as JSON.

- 5d83479: The admin screens for SEO metadata in the products file (`specs/216-seo-metadata-import-export/`, PR-4a). Products only: no other entity gains SEO columns or controls.

  - `@endora-commerce/mod-import-export`: the import profile dialog has an **Allow SEO metadata columns** checkbox with help text, saved as `allowSeoColumns`. It is off for a new profile. The profiles list shows an **SEO** badge on profiles that allow SEO columns. While `seo` is off, neither the checkbox nor the badge is shown, and saving a profile leaves out `allowSeoColumns`, so the stored setting is kept.
  - `@endora-commerce/mod-import-export`: the products export on the Import / Export screen offers **Columns to export**: **Catalog only** (preselected, sends no `columns`, the file as before), **Catalog and SEO** (`columns=all`) and **SEO only** (`columns=seo`). The two files with SEO columns are read through the admin kit's `getBlob`, so an expired session sends the operator to sign in, and they are named `products-catalog-seo-<date>.csv` and `products-seo-<date>.csv` with the local date. A `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` is shown as a sentence with buttons for the partial exports, instead of being downloaded as a file, with the column count in the language's plural form. While `seo` is off there is no choice, and the export link is the catalog file, as before.
  - `@endora-commerce/mod-import-export`: the refusal of a file with SEO columns through a profile that allows them while `seo` is off now advises removing the SEO columns from the file or switching the SEO module on. The Polish `errors.IMPORT_EXPORT_TOO_MANY_COLUMNS` sentence no longer puts the column count before a noun form that fits only some numbers.
  - `@endora-commerce/mod-import-export`: while `seo` is off, the products import report words `seo_columns_ignored` without pointing at the profile setting, which the dialog does not show then.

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

- 3360bab: An import file refused as a whole is explained in the operator's language: an empty file, missing, unknown or repeated columns, too many rows, and the `verified` column of a reviews file. The `details` of the refusal carry a `code` (`empty_file`, `missing_column`, `unknown_column`, `duplicate_column`, `too_many_rows`, `verified_not_accepted`), and a file that lacks several required columns names all of them at once. A file that names a column twice is refused with `400 VALIDATION_FAILED`; for every entity but SEO metadata it used to end in a server error. `/import-export#<entity>` opens the import centre at that entity's card (#3130).

### Patch Changes

- The URL redirects and filter landing pages imports in the admin send the chosen file as it is, with `Content-Type: text/csv`, for the check and for the apply, as the other import screens do. A file that is not UTF-8 is refused before anything is checked, and the screen names its row and asks to save the file as "CSV UTF-8". Until now these two screens read the file as text first, so such a file was checked and applied with its letters replaced.
- cd58730: **Breaking.** Issue #2670 — categories get URL keys per sales channel and language, the model products already have. A category's `slug` is its **Global key**; a new `category_url_keys` table holds its **Channel** key and its **Channel × language** keys, and the effective key at a channel and language is the narrowest one present. One writer holds the rules: a key text names at most one live category — among Global keys everywhere, among a channel's keys on that channel, and never another category's Global key. The admin create and update (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id`) accept `channelUrlKeys` (and `confirmRedirectShadows`, reserved for the URL redirects warning); `GET …/categories/:id/url-keys` answers the Global key, the own keys, the effective key and its path for every sales channel and language, and what the upgrade changed on the category; `POST …/categories/:id/former-spellings/:renameId/disable` switches off one old spelling's redirect without deleting its record. `catalogCategoryCommandPort.setUrlKeys` writes keys in integration mode (a taken key is skipped and reported, the rest written) and `catalogCategoryReadPort.effectiveUrlKeys` reads effective keys per channel language. Both are required methods: an implementation or a test double of `CatalogCategoryCommandPort` or `CatalogCategoryReadPort` outside this repository must add them. A key write emits the new internal event `category.url_keys.updated.v1`, and `category.updated.v1` as well when the Global key changed. New error codes: `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_NOT_FOUND`; `BulkImportReport.warnings` gains the `url_key_shadows_redirect` kind (see the second breaking change below). New contracts: `category-url-keys` (the key grammar, `categoryPath` and `categoryLogicalPath`, the resolve, admin and write-outcome shapes).

  **Breaking change.** A Global key is now unique among **all** live categories, not per parent: a slug equal to another live category's slug, or to one of its Channel or Channel × language keys, is refused `409 CATEGORY_SLUG_TAKEN` where a duplicate under another parent used to be accepted (the admin routes and the command port; `details.conflicts[]` names each holder, `details.slug` is kept, and **`details.parentCategoryId` is removed** — the key is no longer unique per parent, so a client that read it must read `details.conflicts[]` instead). The upgrade migration renames duplicate live slugs — the category the storefront showed at that address keeps it, every other one becomes `<parent slug>-<slug>` (then `-2`, `-3` …) — and those renamed duplicates were unreachable at their address before, since the storefront showed the first match. It also respells every live slug outside the key grammar (upper case, `_`, `.`, diacritics) with the platform's one slug builder; the old spelling keeps answering a permanent redirect to the category once the storefront resolve ships. Every change is recorded in `category_upgrade_slug_renames` (category, old and new slug, reason, whether the storefront's order between two holders was undefined) and raised as a migration `NOTICE`; after the upgrade, catalog announces each changed category once, so search, menus and sitemaps catch up. Rolling the migration back keeps the renamed slugs and the record.

  **Breaking change (ruling D-307).** The import report that `CatalogBulkImportPort.importCategories`, `CatalogBulkImportPort.importProducts` and `InventoryStockImportPort.importStockLevels` return carries its `warnings` as the new `BulkImportWarning[]`: a `kind` and the optional fields `index`, `column`, `locale`, `sourceChannel`, `products`, `key` and `ruleIds`, each kind filling the fields it names. Before, each kind was its own object type with required fields, so code that read a field after narrowing on `kind` must now handle `undefined`. The kinds gain `url_key_shadows_redirect` (a categories import wrote a URL key whose address is the exact source of an enabled URL redirects rule; it carries `index`, `column`, `key` and `ruleIds`), so a consumer switching exhaustively over the warning kinds must handle it. `BulkImportWarningKind` is now marked `@extensible`: a later release may add a kind without a break, and a consumer keeps a default branch that shows the row and column a warning names, otherwise a generic warning, and ignores fields it does not know. The admin products import screen does the same for a kind it has no sentence for. The upgrade note is _Import report warnings are one flat type with an extensible kind_ on the 0.117.0 upgrade page.

- daaeb60: - `@endora-commerce/mod-seo`: a conflict link under **Recent imports** opens the SEO editor in the conflict's language (`/seo?entityType=…&entityId=…&language=…`). A missing or malformed language keeps the editor's default, `en-US`. Every click on such a link moves to the editor again, the same link twice and another language of the same page included. The module page says so, in English and Polish.
  - `@endora-commerce/mod-import-export`: on the products import, the refused cells of a check are titled in the future tense in Polish; after the import, in the past tense as before. The English title is unchanged.
- 69369f9: The documentation says how to bring product, category and CMS page SEO metadata over from Magento 2, with a query for each, and how to split a large file.
- 302800b: Saving a category no longer waits without limit while another transaction, usually a categories file, holds the same category (#2949). Every category write waits up to 30 seconds and is then refused with `409 CATEGORY_TREE_BUSY`, whose message now covers any change of the category or the tree; nothing is changed, and the write can be repeated. URL key writes keep their shorter wait and their own codes.
- 5bb4750: The import centre accepts a CSV file whose cells are separated by semicolons, for every entity it imports: products, categories, URL redirects and the SEO metadata sheet. That is how Excel saves "CSV UTF-8 (Comma delimited)" on a Windows set to Polish, and to other languages that write a decimal comma. The header row decides: a header with semicolons and no comma is read as semicolon-separated, anything else as comma-separated, exactly as before. A leading byte order mark is skipped. In a semicolon file a comma inside a cell is plain text. The row named when a file is not UTF-8 is counted by the same separator, so a quoted line break after a semicolon no longer moves it. Exports stay comma-separated.

  `@endora-commerce/contracts` exports `delimiterOf(csv)`, beside `parseCsv`: `';'` when the file's header row holds a semicolon and no comma, else `','`. It does not read quotes, so a semicolon header holding a quoted comma answers `','`. The translations import and the URL redirect tester read the separator through it; what they accept is unchanged.

- 451f7a1: The imports of product reviews, URL redirects and filter landing pages offer no _Apply_ when the check found nothing to create, change or delete, and say why.
- 6916ca9: Wordings of the admin:

  - _URL redirects_: the target type of a filter landing page is named _Filter landing page_ / _Strona filtrów_; its code was shown. The Polish Modules screen calls the module _Przekierowania URL_, as every other screen does.
  - _Import profiles_: the examples of a file locale read `en-US` and `pl-PL`. `en_US` is accepted as before.
  - Counts that read _product(s)_ or _produkt(ów)_ (undoing a bulk edit, the prompt actions panel, two messages of _Settings → Cache_) name the thing and give its number. The keys are the same, so an operator's own text for them still applies.
  - Page builder: the hint under _Scope settings_ says what it refers to, and three Polish labels are clearer.

- 6cdd229: A URL redirects file no longer needs a `target_type` column: without it, a target beginning with `/` is read as a path and one beginning with `http://` or `https://` as a full address, with the checks a row that names the type meets. Any other target is refused for its row with `TARGET_TYPE_REQUIRED` and a sentence that names the column and its values; before, every such row was refused for its `target`. `urlRedirectCsvRowSchema` accepts a row without `target_type`, and `importRules` reads the type. An explicit `target_type` is read as before.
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

- f3c2d7c: The products export (`GET /api/v1/admin/export/products.csv`) and import (`POST /api/v1/admin/import/products`) answer `403 FORBIDDEN` to an administrator whose product visibility `product_visibility_rules` narrows (a role mapped to a visibility category, or fail-closed with no category) — the file is the whole catalogue (`specs/202-product-visibility-rules/` FR-085). With the module off or absent nothing changes; `adminProductVisibilityPort` is declared `degrades-without`.

  The stock CSV (`GET /api/v1/admin/export/stock.csv`, `POST /api/v1/admin/import/stock`) is refused the same way (owner ruling 2026-11-26): it is a whole-catalogue file of product-keyed rows. The `403` message now reads "…cannot export or import this data." for both entities.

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

- 47aeda4: The CSV codec is imported from `@endora-commerce/contracts`, where it now lives so the translations
  CSV of `mod-i18n` shares it; parsing and writing are unchanged.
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

- 1762e6f: The products import reports a field rule's refusal of a row with its `code` and `details`
  (`specs/193-admin-form-extensions/` D-300.93, D-300.95, issue #2156). The import report's row errors
  carry both, on the _Check file_ dry run as on the import. The admin screen lists each refused column
  with the rule's sentence, and labels a row error by its `code` rather than by parsing its `reason`.
  Beside the check's result it notes, in English and Polish, that the check applies field rules and
  that other modules' checks run only on import.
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

### Minor Changes

- 5518a09: `GET /api/v1/admin/import-export/channel-targets` now answers each channel's per-language `name` beside its `id`, `code` and `languages`, and `importChannelTargetSchema` requires it. Code that builds an `ImportChannelTarget` must add `name` (a record of language code to name; an empty record is valid).

  The import profile dialog labels each target as "channel name / language name", with the channel code as secondary text; a channel with no name in any language is labelled by its code, and a saved target whose channel no longer exists is listed as a missing channel.

  `MultiSelectOption` gains an optional `description`, shown muted after the option's label.

### Patch Changes

- b2b41eb: Page headers are shorter and every page has a heading (issue #1436). Home, Profile, the products list, product create and edit, the inventory and warehouse screens and Pricing settings now draw their title as a real page heading. Page descriptions that repeated the title or described the implementation are removed (categories, bulk operations, new price book, SEO, assets library, dictionary, products list, inventory, warehouses, home, profile); the rest are one short line, in English and Polish. Longer explanations — warehouses, Pricing settings, import/export and category taxonomy revisions — moved behind an ⓘ beside the title.
- cec9beb: The products list (`/catalog/products`) no longer shows controls that do nothing (issue #1455). The header's **Import** and **Export** buttons, which had no action, are replaced by one **Import / export** link to the import–export centre. `import_export` contributes the link to a new admin zone, `product.list.actions`, which the products list mounts in its header, so the link is shown only while that module is on and the operator holds `catalog:read` or `catalog:write`. The **Category** and **Channel** chips are removed because clicking them did nothing. The **Stock** chip is removed too: the list has no stock data, so choosing it always showed an empty list. Use the Inventory list to filter by stock. The always-disabled **Edit price** button and the per-row "more" icon, which opened nothing, are removed.

  The filter row is now the kit's list toolbar. It has a labelled search box and a labelled **Type** select that lists every product type, which replaces the chip that moved to the next type on each click. The clear-selection icon has an accessible name, and load and selection errors are shown as alerts.

- 7be07f6: Shorter copy on the catalog screens (issues #1458 and #1459, UX audit CAT-13 and CAT-14), in English and Polish.

  - **Product editor:** the sentences under Gallery, Attachments, Attributes, Categories and SEO that repeated the _Applies immediately_, _Unsaved_ and _Global only_ badges are gone, and so are the notes under _Minimum order quantity_ and the packaging units' minimum. Field notes are one clause; the longer explanation of _Status_, _Publication window_ and _Returnable_ moved behind an ⓘ beside the label. The confirmations for duplicate, archive and restore, the unsaved-changes question and the inventory and order-rules notes are shorter. The SKU field is labelled _SKU_; the create form says once, under it, that it cannot be changed later. The base-price panel explains what a base price is only while the product has none.
  - **Products list:** shorter bulk-edit hints and archive / restore confirmations.
  - **Attributes, price lists, warehouses, custom fields, product feeds, import/export, assets:** shorter help texts and notices; the product feed FTP passive mode, the only supported one, is shown as text instead of a disabled one-option select.
  - **Settings and SEO:** the descriptions of _Completeness check when switching a product on_ and of the LLM search toggle are one or two short sentences, the same English text in the manifest (what the API serves) and in the admin bundle, and so are the two notices above the robots.txt preview.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- e685326: The product feeds, price lists, SEO and import/export screens now use one visual system: the admin kit's `ui/*` primitives and Tailwind utilities instead of the legacy `b2b-*` classes and inline styles (issue #1492, UX audit CAT-17). Side drawers keep their frame until the kit has a drawer.

  - Product feeds: when the operator may not download a feed or run file, _Download_ is a disabled button. Before, it was a link with clicks turned off, and the keyboard could still follow it. The sample-product picker's search box now has a name, its loading line is announced, and a failed load shows as an alert. _Export_ is a kit button. The template-editor search and the loading lines use the kit's look.
  - Price lists: the display-mode override row uses the kit `Label` and `Select`. Its help line is linked to the select, so a screen reader reads it with the select. The _show the list price_ switch is the kit `Checkbox`.
  - SEO and import/export: _Edit in the product editor_ and _Import / export_ are kit outline buttons.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 98c0411: The Admin UI sidebar's _System_ section, which had 18 entries, is now two sections (issue #1519, UX audit SHELL-11, owner decision DEC-02):

  - **Access**: Users, Roles, API keys, Credentials, Audit log.
  - **Platform**: Modules, Settings, Custom fields, Import/export, Bulk operations, Webhooks, Global search, PWA, Command hooks, API description.

  Host rows are now sorted by weight together with the contributed rows. Before, they always came first, so the API description sat above Settings.

  An administrator's own two-step verification is no longer in the sidebar. It is the **Security** tab of **My profile** (`/profile/security`), opened from the avatar or from the palette's _Account security_ action, which now targets that tab. `/security` redirects there, so old bookmarks still work. With `mfa` off, the profile has no tab strip and `/profile/security` opens the profile.

  **For module authors.** `AdminNavSectionNameSchema` gains `'access'` and `'platform'`, and `AdminZoneNameSchema` gains `'profile.security'`, the body of the Profile's Security tab, with empty props. `'system'` is deprecated but still accepted: the shell puts such an entry under _Platform_, so a module that ships separately keeps its row. It will be removed in a major release.

  **Upgrade notes.**

  - An administrator who had collapsed _System_ sees both _Access_ and _Platform_ collapsed. The preference is rewritten the next time they toggle a group.
  - A pin of `/security` in the sidebar's Pinned section no longer shows, because that destination is no longer a sidebar entry. The stored pin is kept but not displayed.

- 3be9209: The products import on the Import / Export screen now shows which step the operator is on: "Step n of 3" above a numbered _Profile_, _Check file_ and _Apply_ list, the current step marked `aria-current="step"` (issue #1528). A **Manage profiles** link sits next to the profile select and opens the **Import profiles** section, which is now collapsed by default. With no profile yet, **Create a profile** opens the create dialog. If the profiles cannot be loaded, step 1 says so and offers a retry, instead of "no profile yet". Dry-run and apply results appear in a polite status region beside the import, not in a success banner. A failed Apply is shown next to Apply, and the checked file stays there for a retry. The one-shot import of the other entity types reports its success the same way, beside its button; a file that is rolled back still shows a warning banner with its row errors.
- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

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

### Minor Changes

- 877477b: An import of an export-only entity is refused with an error code of its own instead of
  `VALIDATION_FAILED`, and a sentence in English and Polish (issue #644, part of #86). **A caller
  that matches on `VALIDATION_FAILED` for this refusal now sees the specific code.** The HTTP status
  is unchanged. Until now the answer was the English _"Import is not supported for "orders"."_ in
  every language, with the entity's machine slug inside the text.

  | Route                                                                                 | Was                                                                  | Is                         | `details` |
  | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------- | --------- |
  | `POST /api/v1/admin/import/:entity` for an export-only entity (`customers`, `orders`) | `405 VALIDATION_FAILED`, _"Import is not supported for "<entity>"."_ | `405 IMPORT_NOT_SUPPORTED` | `entity`  |

  The sentence does not name the entity; the slug travels as `details.entity`. A profile of another
  entity and a products file whose shape is wrong stay `VALIDATION_FAILED`. The code is a member of
  `ERROR_CODES` in `@endora-commerce/contracts`, declared by the `import_export` manifest, and the
  module's documentation page names it. No setting, permission or migration changes.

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
- 51b4e5c: Documentation only: the page describes a sales representative's reach and the table maintenance after a products import, in English and Polish.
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

- 3f020ba: **Breaking — the products CSV addresses scopes by column, and the old per-language headers refuse the whole file (feature 174).**

  - Headers are `<field>`, `<field>@<channel code>` and `<field>@<channel code>/<language>`; cells use the write encoding: an empty cell is no change, `NULL` (whole cell) is deliberately empty, `INHERIT` removes the own value, and `\NULL` / `\INHERIT` are the literal words. Export writes the tokens; the formula guard `'` is added on export and stripped on import, on select, enum and multiselect cells too.
  - **A file with a 163 per-language header such as `name_en` or `description_pl` is refused as a whole.** Rename each to the scope it should write — `name_en` becomes `name@<channel>/en-US`, or `name` for the Global value — before importing.
  - **Import profiles** (`/api/v1/admin/import-export/profiles`, `catalog:write`) map a source file's locales and channels to scopes; `GET /api/v1/admin/import-export/channel-targets` lists the channels a mapping may target.
  - The import report is capped and carries `truncated: { errors, fieldErrors }`; the 10 MiB body limit applies to `POST /api/v1/admin/import/products` only.
  - The report's `imported` counts a row only when at least one of its cells applied: a row whose every cell was refused (a field error each) counts 0. A row error that refuses the whole product is shown by its label in the admin, never as a raw code.
  - A non-empty cell under a Page Builder content attribute's `attribute:<key>` column is refused as the field error `content_attribute`; the rest of the row is imported.

### Patch Changes

- 5303aab: A products import row that fills a column named after a Page Builder content attribute (`specs/172-product-content-attributes/`) gets a per-row error naming the attribute, and is not imported; the row's other cells are still validated. Products exports never carry content attributes.
- b2db8c3: English module names and admin sidebar labels are now sentence case, like the rest of the UI. The manifest `name` changes for 22 modules and for the platform's `_lifecycle` module ("Quote Requests" becomes "Quote requests", "API Keys" becomes "API keys", "Module Lifecycle" becomes "Module lifecycle"). The English `module.name` for Quick order, Quote requests and Shopping lists changes the same way. That string heads their permission groups on the organization role form and appears on the modules screen. The admin sidebar labels in blog ("Blog posts", "Blog categories", "Blog tags"), cms ("CMS pages", "CMS blocks", "CMS templates", "CMS hooks"), custom_fields ("Custom fields"), import_export ("Import / export"), newsletter ("Tags & fields") and transactional_emails ("Transactional emails", "Email blocks", "Email templates") change the same way. Product names (Google Analytics, Google Tag Manager, LinkedIn Ads, Meta Ads) keep their capitals. Polish strings do not change. If your code compares a manifest `name` against the old title-case string, update the comparison. Better, compare the module `id`.
- 0b64c13: English page titles, dialog titles, command-palette action labels, settings group names and
  documentation page titles now use sentence case, like the module names and sidebar labels
  before them. For example, "Quote Requests" becomes "Quote requests", "CMS Pages" becomes
  "CMS pages" and the "Quick Order" settings group becomes "Quick order". Polish strings are
  unchanged. Product names keep their capitals: Page Builder, Google Analytics, LinkedIn and
  Meta among them.

  The admin search group labels change the same way: "Quote Requests" becomes "Quote requests"
  and "Sales Opportunities" becomes "Sales opportunities". The demo megamenu's English button
  label becomes "Quick order". The demo seed does not rewrite a menu it has already created, so an
  existing demo database keeps "Quick Order" until it is seeded afresh or the label is edited on
  the megamenu screen.

  The settings group names are updated in the database the next time the settings manifest
  reconciler runs at boot. Nothing has to be migrated.

- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- cc1496f: The remaining English Page Builder block labels now use sentence case: "Simple Text" becomes
  "Simple text", "Rich Content" becomes "Rich content", "Insert Block" becomes "Insert block",
  "Insert Template" becomes "Insert template" and "Spacer / Divider" becomes "Spacer / divider".
  The quote request field in the admin search configuration becomes "Quote request number".
  The Polish import and export navigation label and page title become "Import / eksport". Other
  Polish strings are unchanged. Product names keep their capitals: Page Builder among them.

  The documentation pages that quote these labels are updated to match, and the admin search
  page now writes its group labels as "Quote requests" and "Sales opportunities", as the screen
  has shown them since the previous release.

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

### Patch Changes

- dcbd154: The products export carries one `status@<channel code>` column per sales channel and one `status@<channel code>/<language>` column per channel language — the override at that scope, empty where it inherits — and the import reads them back (an empty cell removes the override; a value that is not a status rejects the file). A file without these columns leaves every scope as it is. Adapters may answer `exportTable()` when their columns depend on the data.
- dd6deb2: "Archived" is read from the product's archived time, never from its status (the catalogue's status is now `active` | `inactive` and `inactive` no longer archives).

  - **Product import:** a `status` of `draft` or `archived` is refused per record with `invalid status: <value>`; `inactive` switches the product off without archiving it.
  - **Quick-order import:** `product_archived` is reported for an archived product whatever its status. A product merely switched off is not `product_archived`; for a buyer it is the channel's `product_not_found`.
  - **Shopping-list conversion:** an archived product is skipped as `product_archived` whatever its status; a product switched off is the availability answer's `product_not_found`.
  - **Reorder:** an archived product is reported `discontinued` and left out; a product merely switched off is seeded and left to the basket and to placement to refuse.

- c99b4cd: The command-palette actions of the commerce modules (`carts`, `catalog`, `comparisons`, `credit_limits`, `customer_accounts`, `customers`, `custom_fields`, `delivery_methods`, `dictionaries`, `document_templates`, `import_export`, `inventory`, `invoice_ledger`, `invoices`, `payment_methods`, `price_lists`, `product_feeds`, `promotions`, `quote_requests`, `sales_channels`, `taxes`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`utwórz cennik`, `wyjaśnienie ceny`, `kolejność cen`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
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

- ecd23de: Each import/export entity now requires the permission that protects the same rows on the module
  that owns them, instead of `catalog:write` for every entity.

  | Entity                   | Export           | Import            |
  | ------------------------ | ---------------- | ----------------- |
  | `products`, `categories` | `catalog:read`   | `catalog:write`   |
  | `stock`                  | `inventory:read` | `inventory:write` |
  | `customers`              | `customers:read` | —                 |
  | `orders`                 | `orders:read`    | —                 |
  - `GET /api/v1/admin/import-export/entities`, `GET /api/v1/admin/export/:entity.csv` and
    `POST /api/v1/admin/import/:entity` require one of these codes; the export and import routes
    then require the entity's own code and answer `403` without it. An import of an export-only
    entity is refused with `403` for a caller who may not export it, and with `405` otherwise.
  - The entity listing offers a caller only the entities they may export or import, and each entry
    carries `canExport` and `canImport`.
  - The admin screen and its sidebar entry open for an operator holding any of the codes above, and
    each entity card shows only the export and import controls the operator's role permits.

  **For an operator upgrading.** A role that used `catalog:write` to export customers, orders or
  stock, or to import stock, needs `customers:read`, `orders:read`, `inventory:read` or
  `inventory:write` granted on `/admin-roles`. A role holding `catalog:read` can now export
  products and categories.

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

- 4c9892c: `@endora-commerce/mod-import-export` ships an `./admin` layer: the import/export centre's screen,
  its route and its sidebar entry now live in this package instead of in the admin application.

  ```ts
  import { contributions } from '@endora-commerce/mod-import-export/admin';
  // { routes: [{ path: '/import-export', component: () => import(…), … }], nav: [ … ] }
  ```

  The entry exports data and nothing else — one route whose component is a dynamic-import factory,
  and one sidebar declaration. A host that consumes it renders `[...hostRoutes, ...registryRoutes]`
  and gates each contribution on the module's effective presence and the permission its own API
  routes enforce (`catalog:write`); it must not import the screen directly.

  The module's user-facing strings moved with it, from the platform's shared `core` i18n namespace
  into this package's own `i18n/en.json` and `i18n/pl.json` under the `import_export` namespace, and
  lost their `importExport.` prefix in the process (`importExport.page.title` → `page.title`). The
  sidebar label is `nav.importExport.label`; the platform's `appShell.nav.importExport` is gone.

  The package now emits its UI layer under `tsconfig.ui.json` (`jsx: react-jsx`, the `DOM` lib) and
  peers on `react`, `lucide-react` and `@endora-commerce/admin-kit`.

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

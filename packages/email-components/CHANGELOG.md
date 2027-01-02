# @endora-commerce/email-components

## 0.118.1

### Patch Changes

- @endora-commerce/page-builder-core@0.118.1

## 0.118.0

### Minor Changes

- cc92d64: The text part of an e-mail prints the address of every link in a rich-text block after its words (#3180). New exports: `linksAsWords`, and `strayDirectives`, which names what is written in double braces but is no directive (#3179). The address of a rich-text link or image with several parameters is no longer escaped twice.
- 36b6296: _Insert template_ (`transactional_emails.EmailInsertTemplate`) is a block of the e-mail builder with a field for the template (#3198). An item of a table block with no text of its own names itself through `metadata.pageBuilder.itemText`, so an editor can number it in the administrator's language.
- 93983c2: `withCatalogLinks`, `resolveCatalogLinks`, `catalogIdsIn` and `isAutomaticProductHref` (`tree/catalog-links`): the product and category links of an e-mail are set when it is rendered. A product card has the new optional `hrefTyped`, for a link the author typed.
- b756dc9: The _Order summary_ e-mail block shows the first lines of a long order, how many more there are, and a link to the order, when the e-mail gives it `order.firstItems`, `order.moreItemsText`, `order.moreItemsLinkText` and `order.moreItemsUrl` (#3670). An e-mail that gives only `order.items` shows every line, as before.

  An e-mail template's `{{if path}}` takes an `{{else}}`. A template that already had the text `{{else}}` inside an `{{if}}` sent it as written; now it separates the two parts.

- f430163: `newsletterLayoutTexts` and `renderWithUnsubscribeLink` hold the footer texts of a newsletter e-mail, for its sending and for the editor's preview (#3736).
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

- a3e2976: An order says how much its payment surcharge is (issue #3253). The surcharge was part of the total and shown in no row, so the rows did not add up to it.

  - `orderSchema` and `paidOrderDetailSchema` carry `paymentSurcharge`, a number: the payment method's additional price as the order stored it, `0` when there is none or when an older server does not send it. Every order reply carries it: the buyer's, the admin's, the external order API's, and the order an Organization pays for. No amount changes.
  - The admin's order page and the order confirmation e-mail show it in a row of its own when it is above zero.
  - The confirmation e-mail's summary now names the subtotal as net and the total as gross. `OrderTotalsLabels` gains `paymentSurcharge`, read from the new `core` key `emailComponents.orderTotals.paymentSurcharge`; the texts of `emailComponents.orderTotals.subtotal` and `emailComponents.orderTotals.total` change to "Subtotal net" and "Total gross". A shop's own text of either label is kept as it is.

### Patch Changes

- 601e63a: The default footer says "This is an automatic message from our store." It no longer speaks of an account, which a guest does not have (#3822). A shop set up before this release has the former default stored; it is still recognised as the default, so its e-mails get the new sentence in their language.
- Updated dependencies [cc92d64]
- Updated dependencies [36b6296]
- Updated dependencies [4c01712]
- Updated dependencies [f166b11]
  - @endora-commerce/page-builder-core@0.118.0

## 0.117.0

### Patch Changes

- 3aa2bd8: The default footer of the store's e-mails is in the language of the e-mail: a Polish e-mail no
  longer ends with an English sentence. Its words are two new `core` texts,
  `emailComponents.defaultFooter.reason` and `emailComponents.defaultFooter.unsubscribe`, so they
  follow every enabled language and can be changed under Translations. A footer that an operator has
  written is left as it is. The plain-text part starts with the shop's name instead of `[Logo]`, and
  with neither while the shop has no name. The alternative text of the default header's logo is the
  shop's name too.
- 8221ec4: A long address in the text of an e-mail breaks across lines instead of widening the whole e-mail, and the document declares the language `renderEmailHtml` is given (`language`), or none, instead of always `en`.
- 32a4c01: The e-mail editor no longer asks for a column layout for a row that is already in the e-mail when it is opened, when its language is switched, or at the first edit after either; a row the operator adds still opens the picker, and opening an e-mail still leaves it without unsaved changes. An action the editor refuses right after the e-mail has loaded is judged against the loaded e-mail, which stays as it was. Choosing a column layout with fewer columns than a row has, in the e-mail editor and in the page builder, keeps the blocks of the columns that go in the last remaining column, in order, instead of dropping them.
- Updated dependencies [789e861]
- Updated dependencies [bd1a4d3]
- Updated dependencies [6916ca9]
  - @endora-commerce/page-builder-core@0.117.0

## 0.116.0

### Minor Changes

- e5dcb66: The order labels can follow any enabled language. Every addition is optional, so existing calls render as before.

  - `ORDER_LABEL_KEYS` maps each field of `OrderSummaryColumnLabels` (`summaryColumns`) and `OrderTotalsLabels` (`totals`) to its key in the `core` bundle (`emailComponents.orderSummary.column.*`, `emailComponents.orderTotals.*`).
  - `renderEmailHtml` and `renderEmailText` accept `orderLabels: { summaryColumns?: Partial<OrderSummaryColumnLabels> }` (type `EmailOrderLabelOverrides`). A supplied column header is drawn in place of the built-in one, one field at a time. `renderEmailText` hands the labels on to the HTML it draws a contributed block's slots with.
  - `orderTotalsLabels(language, overrides?)` merges the supplied fields over the built-in labels. `sampleOrderSummaryText(language, labels?)` and `sampleOrderDiscountsText(language, labels?)` build the preview samples from them.
  - The `orders.EmailOrderTotals` entry of `EMAIL_ORDER_LABELED_FIELDS` gains `previewHintKey` (`emailComponents.previewHint.orderTotals`). New `EmailPreviewMessagesProvider` and `useEmailPreviewMessages` let an editor supply the `core` bundle of the language being edited. An order block's canvas hint shows the bundle's entry for its `previewHintKey`, and `previewHint` when the bundle has no entry.

  The built-in English and Polish labels stay as the last fallback, and they equal the `core` bundle's English and Polish.

### Patch Changes

- a202da3: The order summary block on the e-mail builder canvas draws its column captions and its totals caption in the language being edited. It reads them from the `core` messages the editor supplies through `EmailPreviewMessagesProvider`: the column keys the sent e-mail already uses (`emailComponents.orderSummary.column.sku`, `.item`, `.qty`, `.price`) and a new `emailComponents.previewHint.orderSummaryTotals` key, which the `core` bundle ships in English and Polish. A key the editor does not supply keeps the built-in English caption. An editor that supplies no messages draws the block as before.
- Updated dependencies [0493170]
- Updated dependencies [eba135e]
  - @endora-commerce/page-builder-core@0.116.0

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

- 19d9ab3: Stored rich-text html and footer text are cleaned on save. The new `cleanEmailBuilderContent` export (`@endora-commerce/email-components/tree/clean-stored-html`) returns e-mail builder content with every `EmailRichText` `html` and `EmailFooterLegal` `text` passed through `sanitizeEmailHtml`, keeping the footer's line breaks as typed. `mod-transactional-emails` applies it when an e-mail body, a template or a block is saved, and `mod-newsletter` when a campaign, an automation's steps or a block is created or updated, so the builder canvas and the sent e-mail read the same stored markup.
- 19d9ab3: The e-mail builder canvas renders a rich-text block and a footer block the same way as the sent e-mail: `EmailRichText` draws its `html` through `sanitizeEmailHtml`, and `EmailFooterLegal` draws its `text` through the new `cleanFooterLegalHtml` export, which is the footer html the renderer writes once the unsubscribe URL is set. `prepareFooterLegalHtml` — that html with the unsubscribe link wrapped in `{{if unsubscribeUrl}}` — is now exported as well.
- Updated dependencies [427d4e2]
- Updated dependencies [bfba6eb]
  - @endora-commerce/page-builder-core@0.115.0

## 0.114.0

### Patch Changes

- Updated dependencies [fe0c8a0]
- Updated dependencies [e7df7d8]
- Updated dependencies [061df61]
  - @endora-commerce/page-builder-core@0.114.0

## 0.113.0

### Patch Changes

- @endora-commerce/page-builder-core@0.113.0

## 0.112.0

### Patch Changes

- 2d6d031: `renderEmailHtml` omits the entire image row for `EmailImage` and `EmailLogo` when a standalone variable source resolves to an empty value, instead of producing `<img src="">`.
- Updated dependencies [c878440]
- Updated dependencies [7b8006e]
- Updated dependencies [ed3feda]
- Updated dependencies [99042ee]
- Updated dependencies [52d0617]
  - @endora-commerce/page-builder-core@0.112.0

## 0.111.0

### Minor Changes

- 52831b7: A button whose address is one `{{var path}}` directive and nothing else is now left out of the HTML
  and the text part while that variable is empty or unset. Before, the HTML part rendered a button
  pointing at `#`, and the text part rendered the label with no address. A button with a literal
  address, or one that only contains a variable (`https://example.com/{{var id}}`), renders as before.

  `renderEmailHtml` and `renderEmailText` apply it at render time, so a seeded template and an
  operator-edited one behave alike. `guardLoneVariableHref(href, rendered)` from
  `@endora-commerce/email-components/render/render-email-html` is the shared helper. It wraps
  `rendered` in `{{if path}}…{{/if}}` when `href` is the lone variable `path`.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- cd05402: The four packages now declare `sideEffects` in `package.json`, so a bundler can drop the modules a consumer imports through a barrel but never uses:

  - `@endora-commerce/contracts`: `false`. Its modules build Zod schemas, constants and pure helpers, and none of them does anything when it is imported.
  - `@endora-commerce/cms-components`: `["*.css"]`, so `@endora-commerce/cms-components/styles.css` imported from JavaScript is still kept.
  - `@endora-commerce/email-components`: `["*.css"]`, for the published `tailwind.css`.
  - `@endora-commerce/page-builder-admin`: `["*.css", "./dist/email/EmailEditorPane.js"]`. The e-mail editor pane imports the CMS and Puck stylesheets, so it is kept.

  The exported API does not change, and a consumer does not need to change anything. In this repository's admin build, the JavaScript loaded with the entry page shrank from 931.6 kB to 649.6 kB (gzip: 266.1 kB to 193.4 kB), and in the storefront build the first-load JavaScript of the CMS, catalogue, product and checkout pages shrank by 73 to 79 kB per page (`/` 729 kB to 650 kB, `/checkout` 271 kB to 198 kB). The stylesheets are the same.

- Updated dependencies [ed57923]
  - @endora-commerce/page-builder-core@0.111.0

## 0.110.0

### Patch Changes

- 06cf85b: Transactional e-mails no longer carry an empty Unsubscribe link (issue #520). The shared footer (`default_email_footer`) links to `{{var unsubscribeUrl}}`, a variable only newsletter sends set, so every transactional message rendered `<a href="">Unsubscribe</a>`. The `EmailFooterLegal` renderer now wraps that anchor in `{{if unsubscribeUrl}}…{{/if}}`, so it is dropped whenever the variable is empty or unset. This covers the seeded footer and any operator-edited copy, and needs no data change. Newsletter campaigns and automations, which always inject the URL, keep the link.

  The plain-text part of an `EmailFooterLegal` block no longer contains raw HTML. Its anchors are written as "label: url", or as the bare URL when the URL is its own label, and every other tag is stripped. This changes the text part of newsletter messages too: the footer line now reads `Unsubscribe: https://…` instead of `<a href="https://…">Unsubscribe</a>`. A new export, `footerLegalPlainText` (`render/render-email-html`), is that conversion.

  `defaultFooterTree()` is unchanged.

- @endora-commerce/page-builder-core@0.110.0

## 0.109.0

### Patch Changes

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
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [eeed924]
  - @endora-commerce/page-builder-core@0.109.0

## 0.108.0

### Patch Changes

- @endora-commerce/page-builder-core@0.108.0

## 0.107.0

### Patch Changes

- ad55813: `sanitizeEmailHtml` reads its input in one left-to-right scan: every `<` either starts a tag that is rebuilt from the allowlist or dropped, or is written out as `&lt;`. Removing a tag can no longer join the surrounding text into a new tag, and HTML comments are dropped.
- Updated dependencies [dd939be]
  - @endora-commerce/page-builder-core@0.107.0

## 0.106.0

### Patch Changes

- @endora-commerce/page-builder-core@0.106.0

## 0.105.0

### Patch Changes

- @endora-commerce/page-builder-core@0.105.0

## 0.104.0

### Patch Changes

- @endora-commerce/page-builder-core@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/page-builder-core@0.103.1

## 0.103.0

### Minor Changes

- d0e76fd: `renderEmailHtml` and `renderEmailText` accept `blockRenderers` and `onBlockError`: renderers a module contributes for its own e-mail blocks, consulted only for a name no first-party block answers, so a first-party block is never overridable. A renderer that throws contributes nothing and is reported; its `defaultProps` are merged under the stored props; a renderer without `text` has its text derived from its HTML. New exports from `render/block-renderers`: `EmailBlockRenderer`, `EmailBlockRenderers`, `EmailBlockRenderContext`, `EmailBlockRenderingOptions`, `EmailBlockErrorHandler`, `EmailBlockFailure`, `EmailBlockFailureReporter`, `renderContributedBlock` and `emailBlockRendering`. `renderEmailText` also accepts `language` and `accentColor`, which it hands to contributed renderers. Without the new options both functions render exactly as before.

### Patch Changes

- Updated dependencies [d0e76fd]
  - @endora-commerce/page-builder-core@0.103.0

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

- Updated dependencies [255b60b]
  - @endora-commerce/page-builder-core@0.102.0

## 0.101.1

### Patch Changes

- @endora-commerce/page-builder-core@0.101.1

## 0.101.0

### Patch Changes

- @endora-commerce/page-builder-core@0.101.0

## 0.100.2

### Patch Changes

- @endora-commerce/page-builder-core@0.100.2

## 0.100.1

### Patch Changes

- @endora-commerce/page-builder-core@0.100.1

## 0.9.5

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- Updated dependencies [32fdf20]
  - @endora-commerce/page-builder-core@0.9.5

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

- Updated dependencies [8f61a6b]
  - @endora-commerce/page-builder-core@0.9.1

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

- Updated dependencies [0eeb9b5]
  - @endora-commerce/page-builder-core@0.9.0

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

- Updated dependencies [e27bf6c]
  - @endora-commerce/page-builder-core@0.8.0

## 0.7.0

### Major Changes

- f66359f: Page Builder block names are namespaced. **Every renderer map is re-keyed.**

  `defaultPageBuilderConfig` and `defaultEmailBuilderConfig` stop being `Config` objects
  keyed by bare names (`Row`, `EmailHeading`) and become renderer maps keyed by the
  persisted, namespaced name (`cms.Row`, `transactional_emails.EmailHeading`). The
  `categories` block is **deleted** from both: a palette section is declared by the module
  whose blocks occupy it and is served, merged across the effectively present modules, by
  `GET /api/v1/admin/cms/page-builder/config`.

  ```diff
  -import { defaultPageBuilderConfig } from '@endora-commerce/cms-components';
  -const row = defaultPageBuilderConfig.components?.Row;
  -const layout = defaultPageBuilderConfig.categories?.layout;
  +import { defaultPageBuilderConfig, buildPaletteCategories } from '…';
  +const row = defaultPageBuilderConfig.components?.['cms.Row'];
  +// Sections come from the descriptor, merged per (key, context):
  +const layout = buildPaletteCategories(descriptor.components, descriptor.categories, 'cms', {
  +  title: (section) => t(section.ownerModule, section.titleKey),
  +  renderable: new Set(Object.keys(config.components ?? {})),
  +});
  ```

  `@endora-commerce/email-components` additionally re-keys `EMAIL_SAFE_COMPONENT_NAMES`,
  `EMAIL_COMPONENT_REQUIRED_VARIABLES` and `EMAIL_ORDER_LABELED_FIELDS`, and its 28 renderer
  `case` labels in `render-email-html` / `render-email-text`. `emailContexts` is gone: every
  entry now declares `contexts: ['email']`, and the newsletter palette is served by the
  `email → newsletter` admission rather than by a widened declaration.

  `@endora-commerce/page-builder-core` gains two things and breaks nothing:
  - `buildPaletteCategories(blocks, sections, context, options)` — the one implementation of
    "which sections does the palette for this context have, and what is in them". It applies
    `contextAdmits` to blocks **and** to sections, which is what keeps the newsletter palette
    sectioned rather than 28 entries in Puck's _Other_ drawer.
  - a `./migration` subpath exporting `FROZEN_BLOCK_RENAMES`, its inverse, the structural
    walk (`renameBlockNames`, `countBlockNames`, `mapBlockNames`) and the SQL builders the
    five rename migrations use. **It is not a runtime path** — the map is a frozen historical
    constant, not an alias table, and the difference is only real while nothing resolves
    through it.

  `@endora-commerce/contracts` extends `cmsPageBuilderDescriptorSchema.categories` additively
  with `ownerModule`: the module whose declaration won the merge, derived and never declared.

- 11fc9f3: Renamed from `@b2b/email-components` to `@endora-commerce/email-components`. Nothing else
  about the package changed — same components, same `exports` subpaths.

  Update the dependency and every specifier, root and subpath alike:

  ```diff
  -"@b2b/email-components": "workspace:^"
  +"@endora-commerce/email-components": "workspace:^"
  ```

  ```diff
  -import { renderEmailHtml } from '@b2b/email-components/render/render-email-html';
  -import { walkEmbeds } from '@b2b/email-components/tree/walk-embeds';
  +import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
  +import { walkEmbeds } from '@endora-commerce/email-components/tree/walk-embeds';
  ```

  Its peer `@endora-commerce/page-builder-core` is renamed in the same release; both
  specifiers must move together, or the application resolves two copies of the Page Builder
  runtime and its React context reads `null`.

- f66ce9b: `@endora-commerce/email-components` now ships compiled JavaScript and declarations. `main`, `types`
  and every `exports` subpath resolve under `./dist`; `files` is `["dist"]`.

  **What changes for you.** No import statement moves. The three maps keep their names and
  reach the same modules, one directory over:

  ```
  '.'                → ./dist/index.js
  './*'              → ./dist/*.js            e.g. schema/envelope, render/render-email-html
  './components/*'   → ./dist/components/*.js  (was ./src/components/*.tsx)
  ```

  What can go is the `transpilePackages` entry, loader or bundler plugin you needed to
  compile the source. `renderEmailHtml`, `renderEmailText`, `walkEmbeds`, `simpleEmailBody`
  and the rest keep their names and shapes.

  **The React/pure split still holds and is now enforced by the emit rather than by
  convention.** `render/*`, `directives/*`, `tree/*`, `schema/*` and `defaults/*` compile to
  JavaScript that imports no React, so a backend send path can keep importing them without
  pulling the editor in; `components/*` and `config` are the React half. React,
  `react-dom`, `@measured/puck` and `@endora-commerce/page-builder-core` remain optional peer
  dependencies for that reason.

  **Test files are no longer part of the package.** They never were meant to be; the build
  excludes them explicitly, so no `*.test.js` importing `vitest` — a devDependency, and
  therefore an unresolvable specifier in your install — reaches `dist`.

### Patch Changes

- a92d972: Comments only — no exported symbol, type or behaviour changes.

  Four `ComponentConfig.render` functions gain an `eslint-disable-next-line
react-hooks/rules-of-hooks` and the sentence explaining it: Puck mounts `render` as a React
  component, so the hook call inside it obeys the rules of hooks, and the linter objects to the
  field's name rather than to the call. It is recorded here because `tsc` does not strip
  comments, so the emitted `dist` differs.

- Updated dependencies [5fc0550]
- Updated dependencies [727cbf5]
- Updated dependencies [f66359f]
- Updated dependencies [b9d15af]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [e1465e0]
  - @endora-commerce/page-builder-core@0.7.0

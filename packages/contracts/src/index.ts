// @endora-commerce/contracts — source-of-truth Zod schemas for every API boundary of the B2B platform.
//
// Per Principle V of the constitution, this package is the ONLY place where request/response
// shapes are defined. The backend regenerates its live OpenAPI document from here at startup
// (see research.md R-05). TypeScript types consumed by the backend, storefront, and admin are
// inferred from these schemas via `z.infer`; they are not maintained by hand.
//
// Module-specific schemas are added by each user-story phase in tasks.md
// (catalog.ts, quote-requests.ts, organizations.ts, orders.ts, credit-limits.ts, …).

export * from './errors.js';
export * from './capabilities.js';
export * from './envelopes.js';
export * from './pagination.js';
export * from './common.js';
export * from './scope-notice.js';
export * from './catalog.js';
// Feature 155 — the minimum-order rule (specs/155-catalog-order-constraints/).
export * from './order-minimums.js';
// Issue #3558 — the rule for the variant a line names.
export * from './line-variants.js';
export * from './order-line-names.js';
// Issue #351 — the line quantity and line count bounds every line-carrying request shares.
export * from './line-bounds.js';
export * from './localized-name.js';
// Feature 163, T196 — the product card's summary, shared by the catalogue and the page editor's preview.
export * from './product-summary-text.js';
// Feature 159 — named, ordered line groups shared by quotes and orders.
export * from './line-groups.js';
export * from './quote-requests.js';
export * from './organizations.js';
// Issue #3292 — the Polish tax id's check digit, shared by the forms and the API.
export * from './tax-id-check.js';
export * from './bank-account-number.js';
export * from './customers.js';
export * from './carts.js';
export * from './orders.js';
export * from './order-status-name.js';
export * from './order-status-references.js';
// Issue #3898, part 3 — the admin API of a stock settlement of sent orders.
export * from './order-stock-settlements.js';
// Saved list views shared by the order, product and quote-request lists (specs/147-saved-views/).
export * from './saved-list-views.js';
export * from './returns.js';
// Feature 182 — related payers: the payer link, its requests and its ports (specs/182-related-payers/).
export * from './related-payers.js';
// Spec 202 — product visibility rules: categories, role mappings, designations, website rule (specs/202-product-visibility-rules/).
export * from './product-visibility.js';
// Spec 202 T049 — catalog's hookable status writers.
export * from './catalog-hooks.js';
export * from './price-lists.js';
// Feature 160 (D-287 P1) — price books: header, sets, rows, explanation, precedence.
export * from './price-books.js';
// Feature 161 (G17) — the decimal arithmetic the resolver prices with, shared with the admin's previews.
export * from './price-book-decimal.js';
export * from './money-decimal.js';
export * from './money-input.js';
// Feature 161 (G15) — the admin name fold shared by catalog's stored keys and price_lists' grid order.
export * from './admin-name.js';
export * from './taxes.js';
// Issue #852 — the buyer's VAT rate per product tax class, shared by the cart and the catalogue.
export * from './product-tax-rates.js';
export * from './promotions.js';
export * from './rule-targets.js';
export * from './inventory.js';
export * from './invoices.js';
// Issue #2787 (PR 3) — the debit note a return's damages are documented by.
export * from './debit-notes.js';
export * from './payments.js';
export * from './payment-methods.js';
export * from './payment-return-url.js';
export * from './shipping-methods.js';
export * from './admin.js';
export * from './credit-limits.js';
// CRM — Sales Opportunities (specs/143-crm-sales-opportunities/).
export * from './crm.js';
export * from './crm-rich-text.js';
// The reference standard shared by CRM and Projects, and its formatted text
// (specs/163-projects-and-tasks/ research R-14, FR-044). CRM's names above are
// aliases of these.
export * from './record-references.js';
export * from './record-rich-text.js';
// Tasks and Projects (specs/163-projects-and-tasks/).
export * from './tasks.js';
export * from './projects.js';
export * from './api-keys.js';
export * from './webhooks.js';
export * from './analytics.js';
export * from './seo.js';
export * from './seo-sitemap.js';
// Feature 220 — per-page robots directives and canonical overrides (values, schemas, the change
// event) and the one resolver of a page's robots, canonical and alternates
// (`specs/220-page-robots-canonical/`). Also reachable by their own subpaths.
export * from './seo-page-directives.js';
export * from './seo-page-head.js';
export * from './i18n.js';
export * from './platform-language.js';
export * from './accept-language.js';
export * from './admin-i18n.js';
// Operator-editable module translations (specs/206-module-translation-overrides/):
// the message format toolkit and the editor/storefront/CSV shapes.
export * from './translation-messages.js';
export * from './translation-overrides.js';
export {
  // `cmsPageStatusSchema` and `CmsPageStatus` are on this list because feature
  // 105 removed the file that used to supply them to the barrel. Both files
  // declared the same enum, `cms-pages.js`' star export won the collision, and
  // that file is gone with the pre-014 page projection — so naming `cms.js`'
  // pair here is what keeps the two names on the barrel with the shape they
  // always had.
  cmsPageStatusSchema,
  cmsContentEnvelopeSchema,
  cmsPageSummarySchema,
  cmsBreadcrumbsSchemeSchema,
  cmsPageDetailSchema,
  createCmsPageRequestSchema,
  patchCmsPageRequestSchema,
  putCmsPageContentRequestSchema,
  cmsBlockSummarySchema,
  cmsBlockDetailSchema,
  createCmsBlockRequestSchema,
  patchCmsBlockRequestSchema,
  cmsTemplateSummarySchema,
  cmsTemplateDetailSchema,
  createCmsTemplateRequestSchema,
  patchCmsTemplateRequestSchema,
  // Issue #1495 (DEC-17) — the Duplicate row action of pages, blocks and templates.
  duplicateCmsRecordRequestSchema,
  type DuplicateCmsRecordRequest,
  cmsHookSummarySchema,
  cmsHookDetailSchema,
  createCmsHookRequestSchema,
  patchCmsHookRequestSchema,
  cmsHookAttachmentRequestSchema,
  cmsFieldDescriptorSchema,
  cmsPageBuilderDescriptorSchema,
  // Feature 096 — the Page Builder block vocabulary. `blockNameRe` is the one
  // authored copy of the persisted-name grammar; `page-builder-core` imports it
  // rather than restating it.
  blockNameRe,
  blockCategoryKeyRe,
  BlockDefinitionSchema,
  BlockCategorySchema,
  cmsColorPaletteEntrySchema,
  cmsColorPaletteSchema,
  putCmsColorPaletteRequestSchema,
  cmsAssetEmbedResolutionSchema,
  cmsResolvedBlockSchema,
  cmsResolvedBlockByCodeSchema,
  cmsResolvedTemplateSchema,
  cmsResolvedPageSchema,
  cmsResolvedHookSchema,
  // Feature 105, Phase 3 — what the shop advertises to a crawler.
  CMS_PAGE_INDEX_SLUGS_MAX,
  cmsPageIndexEntrySchema,
  cmsPageIndexQuerySchema,
  cmsPageIndexResponseSchema,
  cmsFooterPageLinkSchema,
  cmsFooterPagesSchema,
  type CmsFooterPageLink,
  type CmsFooterPages,
  // Feature 105, Phase 4 — the reserved set the editor and the refusal share.
  cmsReservedSegmentsResponseSchema,
  firstSlugSegment,
  // R19D (feature 163) — the public path of a page that includes its parent's.
  CMS_PAGE_PATH_MAX_LEVELS,
  cmsPagePublicPaths,
  type CmsPagePathNode,
  // R24 (feature 163, issue #521) — name, slug and description per language.
  cmsPageTranslationSchema,
  cmsPageTranslationsSchema,
  cmsLocalizedPage,
  cmsPageUrl,
  type CmsPageTranslation,
  type CmsPageTranslations,
  type CmsLocalizablePage,
  type CmsPageUrlInput,
  // Feature 151 — the Page Builder translation: the per-block declaration and
  // the two admin routes' shapes.
  translatablePathRe,
  blockTranslatableTextSchema,
  blockTranslatableSchema,
  CMS_TRANSLATION_MAX_SOURCE_CHARACTERS_BOUNDS,
  CMS_TRANSLATION_DEFAULT_MAX_SOURCE_CHARACTERS,
  cmsPageBuilderTranslationStatusSchema,
  cmsPageBuilderTranslationCapabilitySchema,
  cmsPuckDataSchema,
  cmsPageBuilderTranslationScopeSchema,
  cmsPageBuilderTranslateRequestSchema,
  cmsPageBuilderTranslateResponseSchema,
  type BlockTranslatableText,
  type CmsPageBuilderTranslationStatus,
  type CmsPageBuilderTranslationCapability,
  type CmsPuckData,
  type CmsPageBuilderTranslationScope,
  type CmsPageBuilderTranslateRequest,
  type CmsPageBuilderTranslateResponse,
  type CmsPageStatus,
  type CmsContentEnvelope,
  type CmsPageSummary,
  type CmsBreadcrumbsScheme,
  type CmsPageDetail,
  type CreateCmsPageRequest,
  type PatchCmsPageRequest,
  type PutCmsPageContentRequest,
  type CmsBlockSummary,
  type CmsBlockDetail,
  type CreateCmsBlockRequest,
  type PatchCmsBlockRequest,
  type CmsTemplateSummary,
  type CmsTemplateDetail,
  type CreateCmsTemplateRequest,
  type PatchCmsTemplateRequest,
  type CmsHookSummary,
  type CmsHookDetail,
  type CreateCmsHookRequest,
  type PatchCmsHookRequest,
  type CmsHookAttachmentRequest,
  type CmsFieldDescriptor,
  type CmsPageBuilderDescriptor,
  type BlockDefinition,
  type BlockCategory,
  type CmsColorPaletteEntry,
  type CmsColorPalette,
  type PutCmsColorPaletteRequest,
  type CmsAssetEmbedResolution,
  type CmsResolvedBlock,
  type CmsResolvedBlockByCode,
  type CmsResolvedTemplate,
  type CmsResolvedPage,
  type CmsResolvedHook,
  type CmsPageIndexEntry,
  type CmsPageIndexQuery,
  type CmsPageIndexResponse,
  type CmsReservedSegmentsResponse,
  // Feature 075, Phase P — the in-process port surface. Named here like every
  // other `cms` export because this file re-exports the module by name rather
  // than with a star: the barrel's CMS surface is what this list says it is,
  // and nothing leaves `cms.ts` for a consumer without being written here.
  // Until feature 105 the list also resolved a collision — `cms-pages.ts` held
  // a second `cmsPageStatusSchema` and a second `CmsPage` over the pre-014
  // `path`/`title`/`body` projection, and that file's last reader is gone with
  // it.
  type CmsReference,
  type CmsExternalReferenceScanner,
  type CmsReferenceRegistryPort,
  type CmsPageRecord,
  type CmsPageReadPort,
  type CmsReservedSegmentContributor,
  type CmsReservedSegmentRegistryPort,
  type CmsPageStorefrontLink,
  type CmsPageStorefrontLinkScope,
  type CmsSeededBlock,
  type CmsBlockSeedPort,
  type CmsBlockRecord,
  type CmsLocalizedBlockRecord,
  type CmsBlockReadPort,
} from './cms.js';
// Feature 163 — the prop shapes page-builder blocks share, and the brand tokens
// (`specs/163-page-builder-marketing-pages/` data-model §2–3).
export * from './page-builder-props.js';
export * from './cms-brand.js';
export * from './cms-footer.js';
// Feature 169 — the contact form's submission (`specs/169-page-builder-contact-form/`).
export * from './cms-contact-form.js';
export * from './shopping-lists.js';
export * from './quick-order.js';
export * from './settings.js';
export * from './sales-channels.js';
export * from './search.js';
export * from './comparisons.js';
export * from './assets-library.js';
export * from './megamenu.js';
export * from './storefront-cache-tags.js';
export * from './blog.js';
export * from './dictionary.js';
export * from './modules.js';
// `specs/176-command-hooks-outbox/` P2 — command-hook refs, and `organizations`' first four.
export * from './command-hooks.js';
// `specs/189-command-middleware/` P1 — the command-middleware declaration, phases and budgets.
export * from './command-middleware.js';
// `specs/188-policy-points/` WP-A — policy-point refs, declarations, grammars and the plan schema.
export * from './policy-points.js';
// `specs/187-side-table-extensions/` B1 — `include: ['extensions.<moduleId>']` on host read ports.
export * from './entity-extensions.js';
export * from './organization-hooks.js';
export * from './organization-join-requests.js';
// `specs/188-policy-points/` WP-B — the first commutative point, `organizations.moderation`, and its admin reads.
export * from './organizations.moderation-policy.js';
export * from './organization-form.js';
export * from './project-form.js';
// `specs/186-aggregate-ports/` — the options and the custom-field merge every aggregate write port shares.
export * from './aggregate-ports.js';
// `specs/192-organization-merge/` — the platform's merge vocabulary and the Organization host's shapes.
export * from './record-merge.js';
export * from './organizations.merge.js';
// US6 — the Project host's shapes.
export * from './projects.merge.js';
// Issue #1845 — `projects`' hookable actions.
export * from './project-hooks.js';
// `specs/193-admin-form-extensions/` FR-110 — `customer_accounts`' account writes.
export * from './customer-account-hooks.js';
// `specs/193-admin-form-extensions/` WP-E3 — the customer-account field set and the customer page's form.
export * from './customer-account-form.js';
// Issue #1844 — `promotions`' promotion and coupon writes.
export * from './promotion-hooks.js';
// Issue #3268 — `sales_channels`' channel update.
export * from './sales-channel-hooks.js';
// Issue #1906 — `quote_requests`' buyer create-and-submit.
export * from './quote-request-hooks.js';
// Issue #1887 — `orders`' placement, one hookable action behind three audit actions.
export * from './order-hooks.js';
// `specs/193-admin-form-extensions/` FR-111 (#2006) — `crm`'s Opportunity create and edit.
export * from './opportunity-hooks.js';
export * from './opportunity-form.js';
// `specs/193-admin-form-extensions/` FR-112 — `catalog`'s Product writes.
export * from './product-hooks.js';
// `specs/193-admin-form-extensions/` WP-P1 (FR-120) — the product field set and its admin form.
export * from './product-form.js';
export * from './platform-info.js';
export * from './admin-feedback.js';
export * from './admin-actions.js';
export * from './admin-contributions.js';
// `specs/193-admin-form-extensions/` WP-A — field sets, admin forms, overrides, controls and conditions.
export * from './admin-forms.js';
// Feature 164 — per-admin Admin UI preferences (pins, folded groups, rail mode, page sizes).
export * from './admin-preferences.js';
export * from './product-scope-overrides.js';
export * from './product-value-resolver.js';
export * from './storefront-value-overrides.js';
export * from './product-scopes.js';
export * from './product-url-keys.js';
export * from './category-url-keys.js';
// `specs/221-numbered-pagination/` — the numbered listing-page rules a storefront applies.
export * from './listing-pages.js';
export * from './category-channel-visibility.js';
// Feature 174 — the three-level scope model, the one write encoding, the editor's scoped values
// and the PIM locale mapping (`specs/174-product-editor-scope-switcher/`).
export * from './product-scope-model.js';
export * from './scoped-write-encoding.js';
export * from './product-scoped-values.js';
export * from './pim-locale-mapping.js';
// Feature 167 — the storefront language path prefix (`specs/167-storefront-locale-path/`).
export * from './storefront-language-path.js';
export * from './storefront-locale-path.js';
// Feature 213 — the storefront address rungs and origin, shared by `seo` and the redirect tester.
export * from './sales-channel-time-zone.js';
export * from './storefront-address.js';
export * from './mfa.js';
export * from './prompt-actions.js';
export * from './pwa.js';
export * from './email.js';
export * from './transactional-emails.js';
// Issue #3121 — the addresses a `string_list` setting names, judged when an e-mail is sent.
export * from './email-recipients.js';
export * from './newsletter.js';
// Issue #1843 — `newsletter`'s hookable actions on the subscriber.
export * from './newsletter-hooks.js';
export * from './google-analytics.js';
export * from './linkedin-ads.js';
export * from './meta-ads.js';
export * from './google-tag-manager.js';
export * from './custom-fields.js';
export * from './credentials.js';
export * from './invoice-ledger.js';
export * from './product-feeds.js';
export * from './rule-values.js';
export * from './pim-connector.js';
export * from './erp-connector.js';
export { canonicalisePimFieldPath, isValidPimFieldPath } from './pim-field-path.js';
export * from './kernel.js';
// Who is asking. The request actor's vocabulary, session-free and
// Fastify-free, so the platform and every module can name one shape instead of
// restating it (`specs/110-instance-repository/` T118b).
export * from './actor.js';
// Organization roles and permissions — the buyer's role vocabulary, the
// permission port and its route guard (`specs/170-organization-roles/`).
export * from './organization-roles.js';
// The company registry lookup at storefront registration (`specs/173-registration-registry-lookup/`).
export * from './organization-registry-lookup.js';
// Port contracts published by feature 075's Phase P for providers that had no
// contracts file of their own.
export * from './auth.js';
export * from './customer-accounts.js';
export * from './customer-accounts.membership.js';
export * from './email.js';
export * from './languages.js';
export * from './currencies.js';
export * from './admin-roles.js';
export * from './admin-users.js';
export * from './addresses.js';
export * from './shipments.js';
export * from './admin-notifications.js';
// Staff announcements with read confirmation (specs/212-staff-announcements/).
export * from './staff-announcements.js';
// The buyer's notification centre (feature 179): port types + storefront API shapes.
export * from './customer-notifications.js';
// The audit-log reference registry (feature 075, D-87 drain). Not an API shape:
// the in-process seam each module answers "what is this row of mine called, and
// where does the admin app show it?" through.
export * from './audit-logs.js';
// The bulk-import report both owners answer in and `import_export` renders
// (feature 075, D-74). Not a module's port surface — a shape two of them share.
export * from './import-export.js';
// The one diacritic fold, reachable from every package (issue #240). Not an API
// shape: a pure text utility that was correct and unfindable inside
// `normalizeOrganizationName` until six copies of it had been written.
export * from './text-normalization.js';
// The one e-mail fold. Not an API shape either: the rule that an address is
// stored and compared in one form, reachable by both modules that key a row on
// one.
export * from './email-address.js';
// The environment-input declaration (feature 117, FR-001). Not an API shape: it
// is the one machine-readable statement of what a running platform needs, read
// by the scaffolding commands, by `endora doctor` and by the reconciliation
// check — three readers, one declaration, no second list (D-100).
export * from './environment-inputs.js';
// Whether a value is usable as a signing or encryption key: the backend's
// production boot and the storefront's sealed cookies apply the same rule.
export * from './secret-strength.js';
// Admin global search (`specs/150-admin-global-search/`): the HTTP shapes of
// `/api/v1/admin/global-search*` and the provider contract an owning module
// implements to make its records findable from the command palette.
export * from './admin-search.js';
// Document templates — Page Builder layouts of generated PDFs (specs/152-compare-pdf-template/).
export * from './document-templates.js';
// Forms (`specs/170-forms-module/`): the form definition, the admin and public API shapes, the
// events — and, beside them, the one evaluator of visibility and validation that the backend, the
// storefront renderer and the admin preview all run (research R-5).
export * from './forms.js';
export * from './forms-logic.js';
// Declared extension columns on core tables (`specs/178-extensible-columns/`): the
// `?extensions=` query parameter and the `extensions` attribute of an admin read.
export * from './schema-extensions.js';
// A cell of a CSV file a person may open in a spreadsheet, the one rule every CSV writer applies,
// and a search text matched as itself inside a LIKE pattern.
export * from './csv-cell.js';
// The RFC 4180 codec those files are read and written with (spec 206 WP-9: shared by
// `import_export` and `_i18n`'s translations CSV).
export * from './csv-codec.js';
export * from './like-pattern.js';
// Feature 213 — URL redirects: the admin API, CSV row, map and resolve schemas, ports, events and
// the address-source contribution (specs/213-url-redirects/), and the pure matcher the storefront
// middleware also imports by its own subpath, `@endora-commerce/contracts/url-redirect-matcher`.
export * from './url-redirects.js';
export * from './url-redirect-matcher.js';
// The redirect tester's shapes (specs/213-url-redirects/ User Story 7).
export * from './url-redirect-tester.js';
// Feature 218 — filter landing pages: the admin and storefront schemas, the change event and the
// pure signature helpers, which the storefront also imports by their own Zod-free subpath,
// `@endora-commerce/contracts/filter-landing-page-signature` (specs/218-filter-landing-pages/).
export * from './filter-landing-pages.js';
// Product reviews (`specs/215-product-reviews/`): the vocabularies, setting codes and events of the
// module `product_reviews`.
export * from './product-reviews.js';
// The register of consents to e-mails that need one, owned by `customer_accounts`
// (`specs/215-product-reviews/contracts/communication-consents.md`).
export * from './communication-consents.js';
export * from './control-characters.js';
// The shared terms of a change of the responsible person: reasons, outcomes, the selection requests
// and answer, and who is told (`specs/228-bulk-owner-reassignment/`).
export * from './record-handovers.js';

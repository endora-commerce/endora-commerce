import { z } from 'zod';

/**
 * Central catalog of API error codes — see specs/001-b2b-platform-foundation/contracts/README.md.
 *
 * Every non-2xx response SHOULD use one of these codes. The list grows as modules are added;
 * new codes MUST be screaming-snake-case and documented in the relevant contract file.
 */
export const ERROR_CODES = {
  // Generic
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INTERNAL: 'INTERNAL',
  NOT_FOUND: 'NOT_FOUND',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  // 403 — a state-changing request that carries cookies, sent from a page
  // outside this deployment's own origins (`platform/src/http/request-origin.ts`).
  REQUEST_ORIGIN_NOT_ALLOWED: 'REQUEST_ORIGIN_NOT_ALLOWED',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  // Issue #2225 — Postgres deadlock (`40P01`) or serialization failure
  // (`40001`) at the HTTP error boundary: a retryable 409, not an
  // unclassified 500. Lock order stays the primary fix; this is the safety net.
  TRANSACTION_CONFLICT: 'TRANSACTION_CONFLICT',
  // 503 — no database connection came free in time, or the database did not
  // answer, at the HTTP error boundary. Carries `Retry-After`.
  DATABASE_BUSY: 'DATABASE_BUSY',
  // Issue #417 — a typed money amount with more than two decimal places
  // (`money-input.ts`). Refused, never rounded.
  AMOUNT_PRECISION_EXCEEDED: 'AMOUNT_PRECISION_EXCEEDED',
  // Owner ruling of 2026-10-25 — a typed unit price with more than four decimal
  // places (`money-input.ts`). Refused, never rounded.
  UNIT_PRICE_PRECISION_EXCEEDED: 'UNIT_PRICE_PRECISION_EXCEEDED',
  // Issue #351 — a line quantity past `LINE_QUANTITY_MAX` (`line-bounds.ts`):
  // a request schema's tagged issue (400), or a line a merge or a packaging unit
  // would take past the bound (422). Refused, never clamped.
  LINE_QUANTITY_EXCEEDED: 'LINE_QUANTITY_EXCEEDED',
  // Issue #1560 — a batch reorder (`PUT …/order`) whose list is not the
  // current one: a row left out or named twice. 409; the client reloads.
  ORDER_STALE: 'ORDER_STALE',

  // Catalog
  FILTER_NOT_ALLOWED: 'FILTER_NOT_ALLOWED',
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',

  // Catalog 086 — the viewer's own price as an ordering and as a filter.
  //
  // `FILTER_NOT_ALLOWED` is deliberately not reused for either: it means "this
  // attribute is not filterable", and a price is not an attribute — the
  // `'price'` occurrences in `catalog-query.service.ts` are an attribute
  // *value type*, so the message would read as though an operator could switch
  // price filtering on in the attribute editor.
  /** 503 with `Retry-After` — a product listing, or its filter counts, needed more than 5 seconds in the database. Not an empty list. */
  CATALOG_LISTING_TIMED_OUT: 'CATALOG_LISTING_TIMED_OUT',
  PRICE_ORDERING_UNAVAILABLE: 'PRICE_ORDERING_UNAVAILABLE',
  PRICE_RANGE_INVALID: 'PRICE_RANGE_INVALID',
  PRODUCT_ARCHIVED: 'PRODUCT_ARCHIVED',
  PRODUCT_DELETE_BLOCKED: 'PRODUCT_DELETE_BLOCKED',
  // Saved list views (`specs/147-saved-views/`, FR-022) — an admin already
  // holds a view on the product list whose name differs only by case or
  // surrounding spaces.
  PRODUCT_SAVED_VIEW_NAME_TAKEN: 'PRODUCT_SAVED_VIEW_NAME_TAKEN',
  SKU_ALREADY_EXISTS: 'SKU_ALREADY_EXISTS',
  VARIANT_COMBINATION_EXISTS: 'VARIANT_COMBINATION_EXISTS',
  VARIANT_AXIS_MISSING: 'VARIANT_AXIS_MISSING',
  /**
   * 400 — attribute values the product cannot take. Without a token, keys outside the
   * product's attribute set (`details: [{ path, issue }]`); token `page_builder_content` —
   * a Page Builder content attribute's key in `attributeValues` (`details.attributeKeys`,
   * joined); token `not_content_attribute` — a content `PUT` for a key that is not a
   * content attribute of the set (`details.attributeKey`). Issue #1223.
   */
  ATTRIBUTE_VALUE_REJECTED: 'ATTRIBUTE_VALUE_REJECTED',
  FIELD_IMMUTABLE: 'FIELD_IMMUTABLE',

  // Catalog 002 — Attribute Sets
  ATTRIBUTE_SET_CODE_TAKEN: 'ATTRIBUTE_SET_CODE_TAKEN',
  ATTRIBUTE_SET_IN_USE: 'ATTRIBUTE_SET_IN_USE',
  SYSTEM_ATTRIBUTE_SET_IMMUTABLE: 'SYSTEM_ATTRIBUTE_SET_IMMUTABLE',
  ATTRIBUTE_SET_NOT_FOUND: 'ATTRIBUTE_SET_NOT_FOUND',
  ATTRIBUTE_NOT_FOUND: 'ATTRIBUTE_NOT_FOUND',

  // Catalog 002 — Gallery + Attachments (US3)
  GALLERY_LABEL_ALREADY_TAKEN: 'GALLERY_LABEL_ALREADY_TAKEN',
  GALLERY_LABEL_LIMIT_EXCEEDED: 'GALLERY_LABEL_LIMIT_EXCEEDED',
  ASSET_KIND_NOT_SUPPORTED: 'ASSET_KIND_NOT_SUPPORTED',
  ATTACHMENT_TYPE_IN_USE: 'ATTACHMENT_TYPE_IN_USE',
  ATTACHMENT_TYPE_CODE_TAKEN: 'ATTACHMENT_TYPE_CODE_TAKEN',
  ATTACHMENT_TYPE_NOT_FOUND: 'ATTACHMENT_TYPE_NOT_FOUND',
  ATTACHMENT_NOT_FOUND: 'ATTACHMENT_NOT_FOUND',
  GALLERY_ITEM_NOT_FOUND: 'GALLERY_ITEM_NOT_FOUND',

  // Catalog 043 — Packaging units
  PACKAGING_UNIT_NOT_FOUND: 'PACKAGING_UNIT_NOT_FOUND',
  PACKAGING_UNIT_NAME_CONFLICT: 'PACKAGING_UNIT_NAME_CONFLICT',
  PACKAGING_UNIT_NOT_SUPPORTED_FOR_TYPE: 'PACKAGING_UNIT_NOT_SUPPORTED_FOR_TYPE',

  // Catalog 155 — minimum order quantities (owned by `catalog`, raised by the
  // modules that accept order lines: carts, orders, quote_requests)
  PRODUCT_BELOW_MINIMUM_QUANTITY: 'PRODUCT_BELOW_MINIMUM_QUANTITY',
  PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY: 'PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY',
  PACKAGING_UNIT_MISMATCH: 'PACKAGING_UNIT_MISMATCH',

  // Issue #3558 — the variant a line names (owned by `catalog`, raised by the modules that accept
  // lines: carts, orders, shopping_lists, quote_requests). `details.sku` is the product's.
  /** The product is sold in variants and the line names none. */
  PRODUCT_VARIANT_REQUIRED: 'PRODUCT_VARIANT_REQUIRED',
  /** The variant was deleted, or belongs to another product. */
  PRODUCT_VARIANT_NOT_FOUND: 'PRODUCT_VARIANT_NOT_FOUND',

  // Catalog 160 — a product or variant write names an old price field; prices
  // are set in price books (owned by `catalog`, raised by its admin writes and
  // by the products import of `import_export`)
  PRICE_SET_IN_PRICE_BOOKS: 'PRICE_SET_IN_PRICE_BOOKS',

  // Catalog 163 — product data scopes and URL keys (owned by `catalog`)
  SCOPE_INVALID: 'SCOPE_INVALID',
  SCOPE_INCOMPLETE: 'SCOPE_INCOMPLETE',
  URL_KEY_TAKEN: 'URL_KEY_TAKEN',
  URL_KEY_REDIRECT_TAKEOVER_REQUIRED: 'URL_KEY_REDIRECT_TAKEOVER_REQUIRED',
  URL_REDIRECT_NOT_FOUND: 'URL_REDIRECT_NOT_FOUND',
  // Issue #3268 — a sales channel's new language would give two products one address there.
  CHANNEL_LANGUAGE_URL_KEY_CONFLICTS: 'CHANNEL_LANGUAGE_URL_KEY_CONFLICTS',

  // Catalog 174 — the three-level scope model and the one write encoding (owned by `catalog`)
  FIELD_NOT_AT_SCOPE: 'FIELD_NOT_AT_SCOPE',
  SCOPED_VALUE_INVALID: 'SCOPED_VALUE_INVALID',
  GLOBAL_ONLY_FIELD: 'GLOBAL_ONLY_FIELD',

  // Import/export 174 — import profiles (owned by `import_export`)
  IMPORT_PROFILE_REQUIRED: 'IMPORT_PROFILE_REQUIRED',
  IMPORT_PROFILE_NOT_FOUND: 'IMPORT_PROFILE_NOT_FOUND',
  IMPORT_PROFILE_NAME_TAKEN: 'IMPORT_PROFILE_NAME_TAKEN',
  /**
   * 405 — the entity is export-only, so its adapter accepts no import
   * (`details.entity`). Raised as `VALIDATION_FAILED` until issue #644 (#86).
   */
  IMPORT_NOT_SUPPORTED: 'IMPORT_NOT_SUPPORTED',
  /**
   * 422 — spec 216: the products export would exceed 500 columns because of its SEO columns
   * (`details: { columns, limit }`); `?columns=catalog` and `?columns=seo` are the partial exports.
   */
  IMPORT_EXPORT_TOO_MANY_COLUMNS: 'IMPORT_EXPORT_TOO_MANY_COLUMNS',

  // Catalog 002 — Product Links (US4)
  SELF_LINK_NOT_ALLOWED: 'SELF_LINK_NOT_ALLOWED',
  LINK_ALREADY_EXISTS: 'LINK_ALREADY_EXISTS',
  TARGET_PRODUCT_NOT_FOUND: 'TARGET_PRODUCT_NOT_FOUND',
  PRODUCT_LINK_NOT_FOUND: 'PRODUCT_LINK_NOT_FOUND',

  // Catalog 002 — Grouped/Bundle/Virtual composite products (US5)
  PRODUCT_TYPE_MISMATCH: 'PRODUCT_TYPE_MISMATCH',
  NESTED_COMPOSITE_NOT_ALLOWED: 'NESTED_COMPOSITE_NOT_ALLOWED',
  INVALID_QUANTITY_RANGE: 'INVALID_QUANTITY_RANGE',
  OPTION_ALREADY_EXISTS: 'OPTION_ALREADY_EXISTS',
  GROUPED_ITEM_NOT_FOUND: 'GROUPED_ITEM_NOT_FOUND',
  BUNDLE_SLOT_NOT_FOUND: 'BUNDLE_SLOT_NOT_FOUND',
  BUNDLE_SLOT_OPTION_NOT_FOUND: 'BUNDLE_SLOT_OPTION_NOT_FOUND',
  MIN_NOT_MET: 'MIN_NOT_MET',
  MAX_EXCEEDED: 'MAX_EXCEEDED',
  UNKNOWN_OPTION: 'UNKNOWN_OPTION',

  // Catalog refusals the stored state makes, raised as `VALIDATION_FAILED`
  // until issue #624 (#86). Declared by the `catalog` manifest. Three more
  // sites reuse a code above with a token: `SKU_ALREADY_EXISTS`
  // (`held_by_product`, `held_by_variant`), `PRODUCT_TYPE_MISMATCH`
  // (`variants_need_configurable`) and `SELF_LINK_NOT_ALLOWED` (`grouped`).
  /** 409 — another attribute already has this key (`details.attributeKey`). */
  ATTRIBUTE_KEY_TAKEN: 'ATTRIBUTE_KEY_TAKEN',
  /**
   * 409 — the value type cannot change while products hold values (`details.attributeKey`);
   * token `page_builder` — never to or from Page Builder content (issue #1218).
   */
  ATTRIBUTE_VALUE_TYPE_LOCKED: 'ATTRIBUTE_VALUE_TYPE_LOCKED',
  /**
   * 409 — the attribute is still in use, so it is not deleted: token `attribute_sets`
   * (`details.attributeSetCount`) or `products` (`details.productCount`), with `attributeKey`.
   */
  ATTRIBUTE_IN_USE: 'ATTRIBUTE_IN_USE',
  /** 409 — the attribute already has an option with this value (`details.attributeKey`, `value`). */
  ATTRIBUTE_OPTION_VALUE_TAKEN: 'ATTRIBUTE_OPTION_VALUE_TAKEN',
  /** 409 — a second default option where one is allowed (`details.attributeKey`, `value`). */
  ATTRIBUTE_DEFAULT_OPTION_TAKEN: 'ATTRIBUTE_DEFAULT_OPTION_TAKEN',
  /** 400 — the attribute's type takes no options (`details.attributeKey`, `valueType`). */
  ATTRIBUTE_OPTIONS_NOT_SUPPORTED: 'ATTRIBUTE_OPTIONS_NOT_SUPPORTED',
  /**
   * 409 — products carry the option, so it is not deleted (`details.attributeKey`, `value`;
   * token `products` with `productCount`).
   */
  ATTRIBUTE_OPTION_IN_USE: 'ATTRIBUTE_OPTION_IN_USE',
  /** 400 — the attribute's stored type cannot be shown as a slider (`details.attributeKey`, `valueType`). */
  ATTRIBUTE_SLIDER_NOT_SUPPORTED: 'ATTRIBUTE_SLIDER_NOT_SUPPORTED',
  /** 400 — the product's attribute set requires values it lacks (`details.attributeKeys`, joined). */
  ATTRIBUTE_VALUES_REQUIRED: 'ATTRIBUTE_VALUES_REQUIRED',
  /**
   * 422 — the product's type takes no minimum order quantity (`details.field`
   * `minOrderQuantity`, `productType`; per channel also `channelId`).
   */
  MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE: 'MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE',
  /**
   * 409 — the Global URL key (`slug`) is another live category's Global key or one of its Channel or
   * Channel × language keys (feature 214; `details.slug`, `conflicts[]`).
   */
  CATEGORY_SLUG_TAKEN: 'CATEGORY_SLUG_TAKEN',
  /**
   * 409 — a Channel or Channel × language category URL key is another live category's key on that
   * channel or its Global key (feature 214; `details.conflicts[]`).
   */
  CATEGORY_URL_KEY_TAKEN: 'CATEGORY_URL_KEY_TAKEN',
  /**
   * 409 — an admin category key write would make the category live at the exact source of an
   * enabled URL redirects rule, and the key is not in `confirmRedirectShadows` (feature 214, ruling
   * OQ-4a; `details.shadows[]`). Raised only while `url_redirects` is present. Nothing was written;
   * the same request with the keys confirmed saves.
   */
  CATEGORY_URL_KEY_SHADOWS_REDIRECT: 'CATEGORY_URL_KEY_SHADOWS_REDIRECT',
  /**
   * 409 — a category URL key write waited its 30 s for the category key namespace, which a categories
   * file of more than 64 keys holds while it imports (feature 214). Nothing was written; retryable
   * once the file finishes. No details.
   */
  CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS: 'CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS',
  /**
   * 409 — a categories file of more than 64 keys waited its 30 s for the category key namespace, held
   * by another such file or by key writes in flight (feature 214). The whole file is refused and
   * nothing is imported; retryable. No details.
   */
  CATEGORIES_IMPORT_IN_PROGRESS: 'CATEGORIES_IMPORT_IN_PROGRESS',
  /**
   * 409 — a category URL key write waited its 5 s for the category row or for one of its key locks,
   * which another save of the same category or key holds (feature 214). Nothing was written;
   * retryable. A categories file that meets it is refused as a whole. No details.
   */
  CATEGORY_URL_KEY_WRITE_CONTENDED: 'CATEGORY_URL_KEY_WRITE_CONTENDED',
  /**
   * 409 — a write of product URL keys, or a product joining a sales channel (a create included), waited
   * its 5 s for a channel, a product or a key that another write holds (issue #3268). Nothing was
   * written; retryable. No details.
   */
  PRODUCT_URL_KEYS_BUSY: 'PRODUCT_URL_KEYS_BUSY',
  /**
   * 404 — no live, reachable category answers the key or id (feature 214: the storefront resolve and
   * the former-spelling route).
   */
  CATEGORY_NOT_FOUND: 'CATEGORY_NOT_FOUND',
  /** 409 — the category still has subcategories, so it is not deleted (`details.categoryId`, `childCount`). */
  CATEGORY_HAS_CHILDREN: 'CATEGORY_HAS_CHILDREN',
  /** 409 — a category is moved beneath its own descendant (`details.categoryId`, `parentCategoryId`). */
  CATEGORY_MOVE_CYCLE: 'CATEGORY_MOVE_CYCLE',
  /**
   * 409 — a category move waited its 30 s for the category tree, which a categories file with parent
   * categories, or another move, holds (issue #2811). Nothing was written; retryable. No details.
   */
  CATEGORY_TREE_BUSY: 'CATEGORY_TREE_BUSY',
  /** 409 — the child is already in the group (`details.parentProductId`, `childProductId`, `childSku`). */
  GROUPED_ITEM_ALREADY_EXISTS: 'GROUPED_ITEM_ALREADY_EXISTS',
  /**
   * 400 — a stored Page Builder content attribute is patched to switch on a capability it
   * holds off (`details.attributeKey`, `capabilities` joined). Issue #1218 (#86); on create
   * the same rule judges the request and stays `VALIDATION_FAILED`.
   */
  CONTENT_ATTRIBUTE_CAPABILITY_LOCKED: 'CONTENT_ATTRIBUTE_CAPABILITY_LOCKED',

  // Quote Requests (RFQ)
  RFQ_NOT_DRAFT: 'RFQ_NOT_DRAFT',
  RFQ_EMPTY: 'RFQ_EMPTY',
  RFQ_NOT_QUOTED: 'RFQ_NOT_QUOTED',
  RFQ_NOT_ACCEPTED: 'RFQ_NOT_ACCEPTED',
  RFQ_NOT_NEW: 'RFQ_NOT_NEW',
  RFQ_ALREADY_CLAIMED: 'RFQ_ALREADY_CLAIMED',
  RFQ_EXPIRED: 'RFQ_EXPIRED',
  // Feature 146 (FR-022) — a customer whose effective price-negotiation value
  // is "not allowed" sent a line carrying a proposed unit price.
  RFQ_PRICE_PROPOSAL_NOT_ALLOWED: 'RFQ_PRICE_PROPOSAL_NOT_ALLOWED',
  // Saved list views (`specs/147-saved-views/`, FR-022) — an admin already
  // holds a view on the quote request list whose name differs only by case or
  // surrounding spaces.
  RFQ_SAVED_VIEW_NAME_TAKEN: 'RFQ_SAVED_VIEW_NAME_TAKEN',
  // Feature 163 (security review M1) — 422: the sales channel of an operator's
  // quote request on a customer's behalf — the one named, or the one the admin
  // request resolved when none is named (owner decision 2026-10-29 "A") — is not
  // one of the Organization's active channels.
  RFQ_SALES_CHANNEL_NOT_ALLOWED: 'RFQ_SALES_CHANNEL_NOT_ALLOWED',
  // Sharing an operator's quote with its customer (`specs/192-quote-request-draft-share/`).
  /** 409 — the quote is already visible to its customer; a share happens once. */
  RFQ_ALREADY_SHARED: 'RFQ_ALREADY_SHARED',
  /**
   * 409 — the quote's customer account cannot receive it: `details.code` is
   * `not_member` (gone, or moved to another Organization), `inactive` (deleted
   * or anonymised), `blocked`, or — since `specs/199-quote-request-parties/`
   * (FR-004b) — `no_rollup` (a head-office account without roll-up visibility
   * of the branch's quotes).
   */
  RFQ_SHARE_CUSTOMER_UNAVAILABLE: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE',
  /** 409 — the quote is not shared with its customer yet, so it cannot be sent to them. */
  RFQ_NOT_SHARED: 'RFQ_NOT_SHARED',
  // The base-document chain (`specs/219-quote-base-document/`, contracts/admin-api.md §2).
  /** 422 — a quote based on another must be of that quote's Organization. */
  RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH: 'RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH',
  /** 409 — the buyer Organization of a quote with a base quote, or with derived quotes, cannot change. */
  RFQ_BASE_QUOTE_ORGANIZATION_FIXED: 'RFQ_BASE_QUOTE_ORGANIZATION_FIXED',
  /** 409 — the quote was replaced by a newer one (`Superseded`): it can no longer be changed, answered or ordered. */
  RFQ_SUPERSEDED: 'RFQ_SUPERSEDED',
  /** 409 — the base quote was accepted after the share confirmation was shown; confirm again or keep it open. */
  RFQ_BASE_QUOTE_ACCEPTED: 'RFQ_BASE_QUOTE_ACCEPTED',
  /** 409 — no choice for the base quote exists: the quote has no base, or the base is closed. */
  RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE: 'RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE',
  // Issue #1906 — 422: a command hook on the buyer's `quote_request.create`
  // named an assignee who is not an active administrator holding `rfqs:handle`
  // and reaching the request's Organization.
  RFQ_ASSIGNEE_NOT_ELIGIBLE: 'RFQ_ASSIGNEE_NOT_ELIGIBLE',
  // Payer, branch and contact on a quote (`specs/199-quote-request-parties/`).
  /**
   * 422 — the quote has no payer and needs one: a create with several payer
   * links and none named, or a share or first response of a quote whose payer
   * is still to be picked.
   */
  RFQ_PAYER_REQUIRED: 'RFQ_PAYER_REQUIRED',
  /**
   * 422 — the payer is not among the branch's current payer candidates:
   * `details.code` is `not_candidate`, `different_customer` (a branch change
   * the stored payer does not cover), `stored_payer_valid` (a draft's payer
   * change while the stored payer is still a candidate) or `stale` (checked at
   * the share or the first response).
   */
  RFQ_PAYER_NOT_CANDIDATE: 'RFQ_PAYER_NOT_CANDIDATE',
  /**
   * 409 — the quote's parties may not change now: `details.code` is `status`,
   * `shared`, `payer_fixed`, `channel`, `head_office_contact` (a customer's
   * conversion) or `head_office_contact_basket` (the operator's basket).
   */
  RFQ_PARTY_CHANGE_NOT_ALLOWED: 'RFQ_PARTY_CHANGE_NOT_ALLOWED',
  /**
   * 409 — the quote's sales channel has no storefront to convert it on
   * (`details.salesChannelId`, `salesChannelName`).
   */
  RFQ_CHANNEL_MISMATCH: 'RFQ_CHANNEL_MISMATCH',

  // Quick order — one-click buy (issue #641, #86). `422 VALIDATION_FAILED` with
  // `details.code: 'one_click_unavailable'` until then.
  /**
   * 422 — one-click buy is not available to the buyer. `details.code` is the
   * eligibility reason (`setting_disabled`, `missing_defaults`), repeated as
   * `details.reason`.
   */
  ONE_CLICK_UNAVAILABLE: 'ONE_CLICK_UNAVAILABLE',
  /**
   * 413 — the quick-order import refused a file before reading it. `details.code` names the
   * limit: `file_bytes` (`maxBytes`, `maxMegabytes`), `expanded_bytes` (the workbook unpacked;
   * `maxBytes`, `maxMegabytes`) or `rows` (a sheet's rows; `maxRows`).
   */
  QUICK_ORDER_IMPORT_TOO_LARGE: 'QUICK_ORDER_IMPORT_TOO_LARGE',
  QUOTE_INCOMPLETE: 'QUOTE_INCOMPLETE',
  /**
   * 413 — issue #943: a quote request write that carries lines is past its body limit (4 MiB the
   * customer's, 8 MiB the operator's). The sentence tells the user to shorten the notes or split
   * the quote.
   */
  QUOTE_REQUEST_TOO_LARGE: 'QUOTE_REQUEST_TOO_LARGE',
  /**
   * Issue #3558 — a line of the quote names no variant of a product sold in variants, or one that
   * was deleted. The operator's refusal (share, approve, prepare the
   * customer's basket); `details.lines` names the lines.
   */
  QUOTE_LINE_VARIANT_MISSING: 'QUOTE_LINE_VARIANT_MISSING',
  /** The line names a variant its product has; another one is a new negotiation (`modify`). */
  QUOTE_LINE_HAS_VARIANT: 'QUOTE_LINE_HAS_VARIANT',
  /** The buyer's side of `QUOTE_LINE_VARIANT_MISSING`: the seller completes the quote, then it can be ordered. */
  QUOTE_AWAITING_SELLER: 'QUOTE_AWAITING_SELLER',
  QUOTE_VALIDITY_ENDED: 'QUOTE_VALIDITY_ENDED',
  /**
   * 422 — an order placed from a quote is paid by the payer the quote names
   * (issue #3309). Token `mismatch` (the order names another payer, or none), or
   * one of `quotePayerRefusalSchema`: that payer cannot pay for it now.
   */
  QUOTE_PAYER_NOT_USABLE: 'QUOTE_PAYER_NOT_USABLE',
  // Quote PDF by e-mail (`specs/153-quote-request-pdf-template/`, owner answer
  // Q4, FR-097). Declared by the `quote_requests` module's manifest.
  /** The quote PDF is larger than an e-mail may carry; `details.maxBytes` names the limit. */
  QUOTE_REQUEST_PDF_TOO_LARGE: 'QUOTE_REQUEST_PDF_TOO_LARGE',
  /**
   * The *Quote request PDF* e-mail cannot be sent at all — switched off, no
   * mail transport, or no definition; `details.code` says which.
   */
  QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE: 'QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE',
  /** Every recipient's delivery failed at the mail transport. */
  QUOTE_REQUEST_PDF_SEND_FAILED: 'QUOTE_REQUEST_PDF_SEND_FAILED',

  // Shopping lists
  SHOPPING_LIST_CANNOT_DELETE_DEFAULT: 'SHOPPING_LIST_CANNOT_DELETE_DEFAULT',
  SHOPPING_LIST_CANNOT_DELETE_LAST: 'SHOPPING_LIST_CANNOT_DELETE_LAST',

  // Organizations / customer accounts
  ORGANIZATION_TAX_ID_EXISTS: 'ORGANIZATION_TAX_ID_EXISTS',
  /**
   * Issue #3292 — 422, a new Polish tax id whose check digit does not match (`taxIdProblem`).
   * `details: { field: 'taxId' | 'organization.taxId', problem: 'tax_id_checksum' }`. A stored id
   * re-sent unchanged is never refused.
   */
  ORGANIZATION_TAX_ID_INVALID: 'ORGANIZATION_TAX_ID_INVALID',
  // `specs/191-membership-join-requests/` (`contracts/join-requests.md` §3).
  // 429 — the target's daily limit of join requests is reached.
  ORGANIZATION_JOIN_REQUEST_LIMIT: 'ORGANIZATION_JOIN_REQUEST_LIMIT',
  // 409 — the account already has an open join request.
  ORGANIZATION_JOIN_REQUEST_OPEN: 'ORGANIZATION_JOIN_REQUEST_OPEN',
  // 409 — the request is not in a state the action accepts, or its version moved.
  ORGANIZATION_JOIN_REQUEST_DECIDED: 'ORGANIZATION_JOIN_REQUEST_DECIDED',
  // 409 — `details[0].issue` = `target_not_active` | `placement_not_active` |
  // `account_unavailable` | `account_moved`.
  ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE: 'ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE',
  // 409 — the company a registration's tax ID named changed between the
  // registration's pre-check and its write (research R-10); the retry follows
  // whichever branch is right now.
  REGISTRATION_CONFLICT_CHANGED: 'REGISTRATION_CONFLICT_CHANGED',
  // `specs/177-tax-id-scope/` — switching the tax-ID scope to `global` while a
  // tax ID is on more than one organization (409, `details.code = 'shared_tax_ids'`).
  ORGANIZATION_TAX_ID_SCOPE_DUPLICATES: 'ORGANIZATION_TAX_ID_SCOPE_DUPLICATES',
  // `specs/177-tax-id-scope/` — a personal → company conversion refused (409,
  // `details.code` = `not_personal` | `deleted` | `owner_not_administrator` |
  // `no_active_administrator`, issue #1966).
  ORGANIZATION_CONVERSION_REFUSED: 'ORGANIZATION_CONVERSION_REFUSED',
  // Issue #1040 — an operator's tax-ID correction refused (409, `details.code` =
  // `not_company` | `deleted`).
  ORGANIZATION_TAX_ID_CHANGE_REFUSED: 'ORGANIZATION_TAX_ID_CHANGE_REFUSED',
  // `specs/177-tax-id-scope/` — a write of organizations lost a lock to a
  // concurrent one (the tax-ID scope swap, or a racing writer); retry (409).
  ORGANIZATION_WRITE_CONTENDED: 'ORGANIZATION_WRITE_CONTENDED',
  // Feature 056 — deletion of a parent with children is blocked (reassign /
  // remove children first). Backed by the `parent_id ON DELETE RESTRICT` FK.
  ORGANIZATION_HAS_CHILDREN: 'ORGANIZATION_HAS_CHILDREN',
  // Feature 056 — a re-parent would create a cycle or exceed the depth bound.
  ORGANIZATION_TREE_INVALID: 'ORGANIZATION_TREE_INVALID',
  // `specs/192-organization-merge/` — the Organization host's merge refusals
  // (data-model §6): a personal Organization (D-299), a tree pair that may not
  // merge (`details.code` = `ancestor` | `different_trees`), and a write naming
  // an archived loser (`details.survivorId`).
  ORGANIZATION_MERGE_PERSONAL: 'ORGANIZATION_MERGE_PERSONAL',
  ORGANIZATION_MERGE_TREE_INVALID: 'ORGANIZATION_MERGE_TREE_INVALID',
  ORGANIZATION_MERGED: 'ORGANIZATION_MERGED',
  // Issue #629 (#86) — a personal (B2C) organization is single-member, so the
  // action is refused (422, `details.code` = `add_member` | `invite` |
  // `sales_rep`, `details.organizationId`).
  ORGANIZATION_PERSONAL: 'ORGANIZATION_PERSONAL',
  // Issue #629 (#86) — a moderation action needs the organization in another
  // status (422, `details.currentStatus`, `requiredStatus` and their labels).
  ORGANIZATION_STATUS_INVALID: 'ORGANIZATION_STATUS_INVALID',
  // Feature 170 — organization roles and permissions (`specs/170-organization-roles/`,
  // `contracts/organization-permission-port.md` §3). Declared by `organizations`.
  // A member's role lacks the organization permission a buyer action needs (403).
  ORGANIZATION_PERMISSION_REQUIRED: 'ORGANIZATION_PERMISSION_REQUIRED',
  // A custom role's name is another role's, or a predefined role's label (409).
  ORGANIZATION_ROLE_NAME_TAKEN: 'ORGANIZATION_ROLE_NAME_TAKEN',
  // A role write carried an `expectedVersion` that is no longer current (409).
  ORGANIZATION_ROLE_STALE: 'ORGANIZATION_ROLE_STALE',
  // The Organization already holds the maximum number of custom roles (422).
  ORGANIZATION_ROLE_LIMIT_REACHED: 'ORGANIZATION_ROLE_LIMIT_REACHED',
  // An edit, rename or delete a predefined role does not allow (409).
  ORGANIZATION_ROLE_PROTECTED: 'ORGANIZATION_ROLE_PROTECTED',
  // Deleting a role somebody holds needs a different replacement role (422).
  ORGANIZATION_ROLE_REPLACEMENT_REQUIRED: 'ORGANIZATION_ROLE_REPLACEMENT_REQUIRED',
  // A submitted permission code no module declares (422).
  ORGANIZATION_PERMISSION_UNKNOWN: 'ORGANIZATION_PERMISSION_UNKNOWN',
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  EMAIL_ALREADY_IN_ORGANIZATION: 'EMAIL_ALREADY_IN_ORGANIZATION',
  EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION: 'EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION',
  TERMS_VERSION_STALE: 'TERMS_VERSION_STALE',
  TOKEN_INVALID_OR_EXPIRED: 'TOKEN_INVALID_OR_EXPIRED',
  // Wrong email/password on login. A code distinct from the generic
  // UNAUTHORIZED ("authentication is required") guard so the storefront can
  // surface an actionable "invalid email or password — try again" message
  // instead of the opaque guard string (mirrors ACCOUNT_BLOCKED).
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  CURRENT_PASSWORD_INVALID: 'CURRENT_PASSWORD_INVALID',
  // 403 — a change only the account holder may make (how they sign in: the
  // password, two-step verification, linked sign-in identities, an
  // organization's two-step requirement), asked from a session an
  // administrator opened on the customer's behalf.
  IMPERSONATION_NOT_PERMITTED: 'IMPERSONATION_NOT_PERMITTED',
  TWO_FACTOR_REQUIRED: 'TWO_FACTOR_REQUIRED',
  TWO_FACTOR_REQUIRED_BY_ROLE: 'TWO_FACTOR_REQUIRED_BY_ROLE',
  CANNOT_REMOVE_LAST_ADMIN: 'CANNOT_REMOVE_LAST_ADMIN',
  CANNOT_DEMOTE_LAST_ADMIN: 'CANNOT_DEMOTE_LAST_ADMIN',
  CANNOT_REVOKE_LAST_ADMIN_INVITE: 'CANNOT_REVOKE_LAST_ADMIN_INVITE',
  ADDRESS_IN_USE: 'ADDRESS_IN_USE',
  ADDRESS_NOT_OWNED: 'ADDRESS_NOT_OWNED',

  // Customers (040)
  REGISTRATION_REQUIRES_ORGANIZATION: 'REGISTRATION_REQUIRES_ORGANIZATION',
  ACCOUNT_BLOCKED: 'ACCOUNT_BLOCKED',
  CUSTOMER_NOT_FOUND: 'CUSTOMER_NOT_FOUND',
  CUSTOMER_ALREADY_DELETED: 'CUSTOMER_ALREADY_DELETED',
  CUSTOMER_NOT_DELETED: 'CUSTOMER_NOT_DELETED',
  CUSTOMER_RESTORE_WINDOW_ELAPSED: 'CUSTOMER_RESTORE_WINDOW_ELAPSED',
  ORG_OWNER_DEPLETION: 'ORG_OWNER_DEPLETION',
  /**
   * Issue #652 (D-292): `PATCH /api/v1/me/customer/preferred-language` names a
   * language the request's sales channel does not offer (422). Owned by
   * `customers`.
   */
  PREFERRED_LANGUAGE_NOT_OFFERED: 'PREFERRED_LANGUAGE_NOT_OFFERED',

  // Orders + Carts (feature 027)
  CART_EMPTY: 'CART_EMPTY',
  CART_LINE_CAP_EXCEEDED: 'CART_LINE_CAP_EXCEEDED',
  CART_COUPON_REJECTED: 'CART_COUPON_REJECTED',
  /** The product's price is withheld from this buyer, so it is quoted rather than added to a cart. */
  CART_PRODUCT_QUOTE_ONLY: 'CART_PRODUCT_QUOTE_ONLY',
  /**
   * The product is a bundle or a grouped set (`details.productType`), named without the products it
   * consists of. The buyer chooses them on its product page, which adds each as a line of its own.
   */
  CART_PRODUCT_COMPOSITE: 'CART_PRODUCT_COMPOSITE',
  /** A cart line's quantity is below the minimum a line may hold (`details.minimum`). */
  CART_QUANTITY_INVALID: 'CART_QUANTITY_INVALID',
  /** No price list and no price of the Product's own applies, so the line has no price to be ordered at. */
  CART_PRODUCT_UNPRICED: 'CART_PRODUCT_UNPRICED',
  /**
   * Order placement: a cart line's stored unit price is not the price it may be
   * ordered at now (`details.lines`). The cart has been brought up to date and
   * the buyer reviews it before placing again.
   */
  CART_PRICE_CHANGED: 'CART_PRICE_CHANGED',
  // Issue #86 — the cart-approval and admin-reject refusals, raised as
  // `VALIDATION_FAILED` with a machine token as the message until then.
  /**
   * The buyer's role holds `carts.order_without_approval`, so the cart is not
   * sent for approval (`specs/170-organization-roles/`; was: the Organization
   * requires no approval).
   */
  CART_APPROVAL_NOT_REQUIRED: 'CART_APPROVAL_NOT_REQUIRED',
  /** The cart has already been sent for approval (`details.approvalStatus`). */
  CART_APPROVAL_ALREADY_SUBMITTED: 'CART_APPROVAL_ALREADY_SUBMITTED',
  /**
   * An approver may not approve or reject their own pending cart
   * (`specs/170-organization-roles/` FR-032, R-36; `details.cartId`). A cart that
   * is not pending is refused `CART_APPROVAL_NOT_PENDING` first.
   */
  CART_APPROVAL_SELF_APPROVE: 'CART_APPROVAL_SELF_APPROVE',
  /** The cart is not awaiting approval, so it cannot be approved or rejected (`details.approvalStatus`). */
  CART_APPROVAL_NOT_PENDING: 'CART_APPROVAL_NOT_PENDING',
  /** The cart is already completed or rejected, so it cannot be rejected (`details.status`). */
  CART_ALREADY_TERMINAL: 'CART_ALREADY_TERMINAL',
  STOCK_UNAVAILABLE: 'STOCK_UNAVAILABLE',
  PROMOTION_INVALID: 'PROMOTION_INVALID',
  // Seven `promotions` refusals raised as `VALIDATION_FAILED` with a machine token
  // glued to an English message until issue #628 (#86). Declared by the
  // `promotions` manifest.
  /**
   * 409 — a promotion's usage limit was reached between the cart and placement
   * (`details.promotionId`; with a coupon, token `with_coupon` and `couponCode`).
   */
  PROMOTION_USAGE_LIMIT_REACHED: 'PROMOTION_USAGE_LIMIT_REACHED',
  /** 409 — another coupon already has this code (`details.couponCode`). */
  PROMOTION_COUPON_CODE_TAKEN: 'PROMOTION_COUPON_CODE_TAKEN',
  /** 400 — the length and format hold fewer unique codes than asked for (`details.requested`, `generated`). */
  PROMOTION_COUPON_SPACE_EXHAUSTED: 'PROMOTION_COUPON_SPACE_EXHAUSTED',
  /** 409 — another named promotion rule already has this name (`details.name`). */
  PROMOTION_RULE_NAME_TAKEN: 'PROMOTION_RULE_NAME_TAKEN',
  /** 409 — a named rule promotions use is not deleted (`details.ruleId`, `promotionCount`). */
  PROMOTION_RULE_IN_USE: 'PROMOTION_RULE_IN_USE',
  /** 400 — a criterion names an attribute not flagged usable in promotion rules (`details.attributeKey`). */
  PROMOTION_ATTRIBUTE_NOT_ELIGIBLE: 'PROMOTION_ATTRIBUTE_NOT_ELIGIBLE',
  /**
   * 400 — a condition's values do not fit its operator (issue #3808): `details.code` is the
   * `RuleValueProblemCode`, `details.ruleField` and `details.op` name the condition.
   */
  PROMOTION_RULE_VALUES_INVALID: 'PROMOTION_RULE_VALUES_INVALID',
  ORGANIZATION_SUSPENDED: 'ORGANIZATION_SUSPENDED',
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',
  /**
   * Issue #3292 — 422, a Polish tax id typed at checkout whose check digit does not match.
   * `details: { field: 'billingTaxId', problem: 'tax_id_checksum' }`. The Organization's stored id,
   * re-sent as the default, and a payer's id are never refused.
   */
  ORDER_BILLING_TAX_ID_INVALID: 'ORDER_BILLING_TAX_ID_INVALID',
  // Issue #86 — order-path refusals raised as `VALIDATION_FAILED` with an
  // English sentence until then.
  /**
   * The chosen delivery method cannot be used for this order: not active, not
   * usable on this surface, outside the Organization's allow-list
   * (`details.code = 'delivery_method_not_allowed_for_organization'`) or not
   * offered in the order's sales channel (`'delivery_method_not_in_sales_channel'`).
   */
  ORDER_DELIVERY_METHOD_UNAVAILABLE: 'ORDER_DELIVERY_METHOD_UNAVAILABLE',
  /** The payment twin of `ORDER_DELIVERY_METHOD_UNAVAILABLE`, with the `payment_method_…` tokens. */
  ORDER_PAYMENT_METHOD_UNAVAILABLE: 'ORDER_PAYMENT_METHOD_UNAVAILABLE',
  /** The basket is below the channel's minimum order value (`details.minimum`, `subtotal`, `currency`). */
  ORDER_BELOW_MINIMUM_VALUE: 'ORDER_BELOW_MINIMUM_VALUE',
  /** The order is in a terminal status, so it takes no more comments. */
  ORDER_COMMENTS_CLOSED: 'ORDER_COMMENTS_CLOSED',
  /** The order has no lines, so there is nothing to copy into a quote request. */
  ORDER_CLONE_NO_LINES: 'ORDER_CLONE_NO_LINES',
  /**
   * 409 — the delivery method or a pricing-confirmed line differs from the
   * sales channel's default currency. `details.orderCurrency` is that default;
   * `lineCurrencies` lists the distinct, sorted line currencies.
   * `deliveryMethodCurrency` is present only for a delivery-caused refusal.
   */
  ORDER_CURRENCY_MISMATCH: 'ORDER_CURRENCY_MISMATCH',
  // The admin's order-status configuration and the external API intake (issue
  // #627, #86), raised as `VALIDATION_FAILED` with an English sentence until
  // then. The status code travels as `details.statusCode`: `details.code` is the
  // envelope's refusal-token slot. `returns` mints the `RETURN_STATUS_*` twins.
  /** 409 — another order status already has this code (`details.statusCode`). */
  ORDER_STATUS_CODE_TAKEN: 'ORDER_STATUS_CODE_TAKEN',
  /**
   * 409 / 422 — a terminal status cannot have outgoing transitions: marking a
   * status with them terminal (token `mark_terminal`, `details.outgoingCount`) or
   * adding one from a terminal status (token `add_transition`, `details.toStatusCode`).
   */
  ORDER_STATUS_TERMINAL_HAS_TRANSITIONS: 'ORDER_STATUS_TERMINAL_HAS_TRANSITIONS',
  /** 409 — the initial (token `initial`) or a system (token `system`) status is not deleted. */
  ORDER_STATUS_NOT_DELETABLE: 'ORDER_STATUS_NOT_DELETABLE',
  /** 409 — orders are in the status, so it is not deleted (`details.statusCode`, `orderCount`). */
  ORDER_STATUS_IN_USE: 'ORDER_STATUS_IN_USE',
  /**
   * 409 — the order's payment status may not move to the one asked for (issue
   * #1574): token `payment_refunded` (nothing follows a refund) or
   * `payment_not_paid` (only a paid order is refunded), and for the withdrawal of a
   * mark (issue #2904) `payment_not_refunded` or `payment_refund_recorded`;
   * `details.from`, `details.to`.
   */
  ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED: 'ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED',
  /**
   * 409 — a returned overpayment is not recorded (issue #3765): token `nothing_owed`,
   * `more_than_owed` (with `details.owed`, `details.currency`) or `future_date`.
   */
  ORDER_OVERPAYMENT_RETURN_REFUSED: 'ORDER_OVERPAYMENT_RETURN_REFUSED',
  /**
   * 422 — the external API intake refused one or more lines; `details` stays the
   * per-line array of `{ path, issue, sku }` (`SKU_NOT_IN_ASSORTMENT`, `PRICE_UNAVAILABLE`).
   */
  ORDER_INTAKE_LINES_REFUSED: 'ORDER_INTAKE_LINES_REFUSED',
  /** 409 — another intake for the same API key holds its lock; retry with the same Idempotency-Key. */
  ORDER_INTAKE_BUSY: 'ORDER_INTAKE_BUSY',
  /**
   * 409 — the stock settlement of orders sent before the 0.118.0 upgrade (issue #3898) is refused
   * while the `orders.consume_on_sent` switch is off: with it off, sending takes nothing either.
   */
  STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF: 'STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF',
  /** 409 — another stock settlement is still open; `details.settlementId` and `details.status` name it. */
  STOCK_SETTLEMENT_OPEN: 'STOCK_SETTLEMENT_OPEN',
  /** 409 — the stock settlement is not previewed (or applying), so it cannot be confirmed or applied; `details.status`. */
  STOCK_SETTLEMENT_NOT_PREVIEWED: 'STOCK_SETTLEMENT_NOT_PREVIEWED',
  /** 503 — this deployment runs no queue, so a stock settlement cannot be started from the screen; the CLI can. */
  STOCK_SETTLEMENT_QUEUE_UNAVAILABLE: 'STOCK_SETTLEMENT_QUEUE_UNAVAILABLE',
  /** 403 — the stock settlement covers every customer's orders, so it is refused to an administrator who sees only some. */
  STOCK_SETTLEMENT_SCOPE_REFUSED: 'STOCK_SETTLEMENT_SCOPE_REFUSED',
  /** 422 — the basket handed to placement belongs to another sales channel (feature 154). */
  ORDER_SALES_CHANNEL_MISMATCH: 'ORDER_SALES_CHANNEL_MISMATCH',
  /**
   * 422 — the sales channel of an order an operator creates on a customer's
   * behalf (`POST /api/v1/admin/orders`, and its `/preview`) is not one of the
   * customer's Organization's active assigned channels — an unassigned, an
   * inactive or a nonexistent one alike (issue #515).
   */
  ORDER_SALES_CHANNEL_NOT_ALLOWED: 'ORDER_SALES_CHANNEL_NOT_ALLOWED',
  /**
   * 409 — the basket's Organization requires cart approval, its owner is not
   * the Organization administrator and the basket is not `approved` (issue
   * #648). `details: { code, cartId, approvalStatus }`, the token
   * `cart_approval_not_submitted`, `cart_approval_pending` or
   * `cart_approval_rejected`.
   */
  ORDER_CART_APPROVAL_REQUIRED: 'ORDER_CART_APPROVAL_REQUIRED',
  /**
   * 409 — the coupon on the buyer's basket no longer counts (issue #3638). It
   * is off the basket, which can be ordered again at the new total.
   * `details: { couponCode, reason, total, currency, cartId }`; `reason` is a
   * `CouponDropReason`, `total` a decimal string.
   */
  ORDER_COUPON_REMOVED: 'ORDER_COUPON_REMOVED',
  /**
   * 409 — the order costs more than the buyer was shown (`expectedTotal` of
   * the request, issue #3654). Nothing was ordered; the same request with the
   * new total goes through.
   * `details: { expectedTotal, expectedCurrency, total, currency, cartId }`,
   * the totals as decimal strings.
   */
  ORDER_TOTAL_INCREASED: 'ORDER_TOTAL_INCREASED',
  // Saved list views (`specs/147-saved-views/`, FR-022) — an admin already
  // holds a view on the order list whose name differs only by case or
  // surrounding spaces.
  ORDER_SAVED_VIEW_NAME_TAKEN: 'ORDER_SAVED_VIEW_NAME_TAKEN',
  INVOICE_NOT_READY: 'INVOICE_NOT_READY',
  // Invoices — number uniqueness (feature 078, D-95). The numbering series is
  // per (sales channel, kind, year) while `invoices.number` is unique across
  // the whole platform, so two channels whose patterns can render one string
  // are a duplicate waiting to happen. The first code refuses the
  // configuration, the second refuses the document.
  INVOICE_NUMBER_PATTERN_COLLIDES: 'INVOICE_NUMBER_PATTERN_COLLIDES',
  INVOICE_NUMBER_ALREADY_ISSUED: 'INVOICE_NUMBER_ALREADY_ISSUED',
  // Invoices — an order whose payments were refunded in full before it was
  // invoiced has no sale left to document (issue #417, owner ruling of
  // 2026-10-24), so issuance refuses it.
  INVOICE_ORDER_REFUNDED: 'INVOICE_ORDER_REFUNDED',
  // Invoices — a proforma asked for an order that has one, or that is cancelled (issue #3448).
  /** 409 — the order's proforma is issued already (`details.number`). */
  PROFORMA_ALREADY_ISSUED: 'PROFORMA_ALREADY_ISSUED',
  /** 409 — a cancelled order gets no request for payment. */
  PROFORMA_ORDER_CANCELLED: 'PROFORMA_ORDER_CANCELLED',
  // Invoices — the first VAT invoice of an order one of whose returns is being
  // settled waits until that settlement is finished (issue #2903): what it
  // refunded is not known before. `details.reference` names the return.
  INVOICE_RETURN_UNFINISHED: 'INVOICE_RETURN_UNFINISHED',
  // Invoices — business refusals of issuance and correction (issue #633, #86),
  // `VALIDATION_FAILED` with an English sentence until then.
  /** 422 — the seller's VAT number and company data are not configured (`details.setting`). */
  INVOICE_SELLER_DATA_MISSING: 'INVOICE_SELLER_DATA_MISSING',
  /**
   * 422 — a correction asked for in another currency than the corrected
   * invoice's (`details.requestedCurrency`, `invoiceCurrency`, `originalInvoiceId`).
   */
  INVOICE_CORRECTION_CURRENCY_MISMATCH: 'INVOICE_CORRECTION_CURRENCY_MISMATCH',
  /**
   * 400 — the correction total is more than its lines add up to, or (token
   * `below_charges`) less than the charges it credits (`details.total`,
   * `linesTotal`, `currency`).
   */
  INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES: 'INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES',
  /**
   * 422 — the correction credits more goods at one VAT rate than the invoice
   * still charges there (`details.taxRate`, `vatRatePercent`, `remaining`, `currency`).
   */
  INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING: 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING',
  /**
   * 422 — the correction credits more of an order charge than the invoice still
   * charges for it; the token is the charge, `delivery` or `payment_surcharge`
   * (`details.chargeKind`, `remaining`, `currency`).
   */
  INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING: 'INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING',
  /**
   * 422 — issue #2787: the correction has no line and no charge, so it would
   * credit nothing; nothing is issued (`details.originalInvoiceId`).
   */
  INVOICE_CORRECTION_EMPTY: 'INVOICE_CORRECTION_EMPTY',
  /**
   * 422 — issue #2787 (PR 3): a return's debit note has no line with an amount
   * above 0, so nothing is issued (`details.returnCaseId`).
   */
  DEBIT_NOTE_EMPTY: 'DEBIT_NOTE_EMPTY',
  /**
   * 422 — issue #2903: a debit note is already issued for the return case with
   * other amounts than asked for now — or a settlement of the case withholds
   * no damages at all (`requestedTotal` `0.00`) — so nothing is issued. `details` name the
   * issued note (`debitNoteId`, `number`, `currency`, `total`, `lines`, and
   * `lineAmounts` for the sentence) beside what was asked (`requestedTotal`,
   * `requestedLines`), with `returnCaseId`.
   */
  DEBIT_NOTE_AMOUNT_CHANGED: 'DEBIT_NOTE_AMOUNT_CHANGED',
  INVALID_TRANSITION: 'INVALID_TRANSITION',

  // Returns 155 — a `return`-kind case naming an order line recorded as not
  // returnable at purchase (owned and raised by `returns`; complaints are
  // never refused by it).
  RETURN_LINE_NOT_RETURNABLE: 'RETURN_LINE_NOT_RETURNABLE',
  /**
   * `422` (issue #905) — the withdrawal function is not available for the order. `details.reason`
   * is `not_consumer`, `period_ended`, `order_cancelled` or `nothing_to_withdraw`.
   */
  RETURN_WITHDRAWAL_UNAVAILABLE: 'RETURN_WITHDRAWAL_UNAVAILABLE',
  /**
   * `409` (issue #905) — the submission key belongs to a withdrawal that was cancelled since. A
   * new withdrawal needs a new key. `details.returnCaseId` is the cancelled one.
   */
  RETURN_WITHDRAWAL_CANCELLED: 'RETURN_WITHDRAWAL_CANCELLED',
  /**
   * `422` (issue #905) — the submission id was used already, for other content, another order or
   * another case. The confirmation needs an id of its own.
   */
  RETURN_WITHDRAWAL_SUBMISSION_ID_USED: 'RETURN_WITHDRAWAL_SUBMISSION_ID_USED',
  /**
   * `403` (issue #905) — a consumer's withdrawal statement, or its cancellation, sent from a
   * support session: only the consumer makes either.
   */
  RETURN_WITHDRAWAL_CUSTOMER_ONLY: 'RETURN_WITHDRAWAL_CUSTOMER_ONLY',
  /**
   * `429` (issue #905) — the account confirmed too many withdrawals within the hour.
   * `details.minutes`, and the `Retry-After` header in seconds, say when to try again.
   */
  RETURN_WITHDRAWAL_RATE_LIMITED: 'RETURN_WITHDRAWAL_RATE_LIMITED',
  // Saved list views (#312, the rules of `specs/147-saved-views/` FR-022) — an
  // admin already holds a view on the return list whose name differs only by
  // case or surrounding spaces.
  RETURN_SAVED_VIEW_NAME_TAKEN: 'RETURN_SAVED_VIEW_NAME_TAKEN',
  // Shipments (issue #637, #86) — the module's first code. Generating a shipment
  // for an order that already has a successful one, and marking a successful
  // shipment failed, were `409 VALIDATION_FAILED` with an English literal.
  /**
   * 409 — the shipment, or the order's latest one, was already generated
   * successfully. `details.code` names the refused write: `generate`
   * (`details.orderId`, `shipmentId`) or `mark_failed` (`details.shipmentId`,
   * `orderId`, `status`).
   */
  SHIPMENT_ALREADY_GENERATED: 'SHIPMENT_ALREADY_GENERATED',
  // Issue #905 — a consumer withdrawal settled as a credit, a replacement or a
  // repair without the consumer's consent to that resolution on record.
  RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED: 'RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED',
  // Issue #905 — the refund of a consumer withdrawal by another payment method than
  // the order's own, without the customer's consent on record; and a refund by an
  // id that names no payment method.
  RETURN_REFUND_METHOD_CONSENT_REQUIRED: 'RETURN_REFUND_METHOD_CONSENT_REQUIRED',
  RETURN_REFUND_METHOD_UNKNOWN: 'RETURN_REFUND_METHOD_UNKNOWN',
  // Issue #905 — a consumer withdrawal refunded to a credit limit while the order
  // was not paid by one.
  RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE: 'RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE',
  // Returns — business-state refusals raised as `VALIDATION_FAILED` until issue
  // #625 (#86): the buyer's request, the closed case, settlement and the
  // admin's return-status configuration. The status code travels as
  // `details.statusCode`: `details.code` is the envelope's refusal-token slot.
  /** 422 — the order is not completed yet, so it takes no return (`details.orderId`). */
  RETURN_ORDER_NOT_ELIGIBLE: 'RETURN_ORDER_NOT_ELIGIBLE',
  /** 422 — more is asked for than the line can still return (`details.orderItemId`, `requested`, `remaining`). */
  RETURN_QUANTITY_EXCEEDS_RETURNABLE: 'RETURN_QUANTITY_EXCEEDS_RETURNABLE',
  /** 422 — the chosen reason exists but is switched off (`details.reasonId`); an unknown one stays `VALIDATION_FAILED`. */
  RETURN_REASON_INACTIVE: 'RETURN_REASON_INACTIVE',
  /** 409 — the case is in a terminal status, so it takes no more comments (`details.returnCaseId`, `statusCode`). */
  RETURN_COMMENTS_CLOSED: 'RETURN_COMMENTS_CLOSED',
  /** 409 — the case is in a terminal status, so it takes no delivery method (`details.returnCaseId`, `statusCode`). */
  RETURN_CASE_CLOSED: 'RETURN_CASE_CLOSED',
  /** 422 — the return delivery method is not offered (`details.returnDeliveryMethodId`). */
  RETURN_DELIVERY_METHOD_UNAVAILABLE: 'RETURN_DELIVERY_METHOD_UNAVAILABLE',
  /** 409 — another return of the order is being settled; retryable (`details.orderId`). */
  RETURN_SETTLEMENT_IN_PROGRESS: 'RETURN_SETTLEMENT_IN_PROGRESS',
  /**
   * 409 — issue #2903: an earlier attempt already decided this case's
   * settlement, and its money may have moved, so only the same settlement can
   * finish it (`details.total`, `currency`, `resolutionType`, `lines`; the
   * token `refund`, `credit` or `correction` picks the sentence).
   */
  RETURN_SETTLEMENT_DECIDED: 'RETURN_SETTLEMENT_DECIDED',
  /**
   * 409 — issue #2903: a settlement of the order was started and not finished,
   * and must be finished first (`details.reference`, `returnCaseId`).
   */
  RETURN_SETTLEMENT_UNFINISHED: 'RETURN_SETTLEMENT_UNFINISHED',
  /**
   * 409 — issue #2903: the stored decision of an unfinished settlement cannot
   * be read, so the case is not settled rather than recomputed
   * (`details.reference`, `returnCaseId`).
   */
  RETURN_SETTLEMENT_DECISION_UNREADABLE: 'RETURN_SETTLEMENT_DECISION_UNREADABLE',
  /**
   * 409 — issue #2903: a case filed before the platform stored what a
   * settlement decided, while a module that would know what an earlier attempt
   * paid or issued is switched off (`details.modules`; the token names the
   * first of them). Switch it on, or settle with `nothingDoneEarlier`.
   */
  RETURN_EARLIER_ATTEMPT_UNKNOWN: 'RETURN_EARLIER_ATTEMPT_UNKNOWN',
  /**
   * 409 — issue #2903: what the operator states about the case's refund is not
   * taken. That it was not made: the provider reported refunds that may be it
   * (`partly_reported`, with `amount`, `reported`, `currency`), its corrective
   * invoice was issued (`corrected`), or `invoices` is switched off
   * (`invoices_off`). That it was made: no refund of the case is waiting for an
   * answer (`none_unconfirmed`), or its date is in the future (`future_date`).
   * On its own route (issues #3419, #3342) also: the case is open and has no
   * started settlement to take back (`case_open`), the date is before the refund was asked for (`before_request`), or it was stated
   * already (`already_stated`, with `statedBy` and `statedOn`). A settlement as a
   * refund that states nothing is refused while the provider's report came after
   * the statement that none was made (`reported_after_statement`, with `amount`,
   * `reported`, `currency`; issue #3342).
   */
  RETURN_REFUND_STATEMENT_REFUSED: 'RETURN_REFUND_STATEMENT_REFUSED',
  /**
   * Issue #3412 — the settlement cannot be finished without its corrective
   * invoice, or no document can replace the correction. `details.code`:
   * `not_started`, `correction_possible`, `money_not_moved`, `future_date` or
   * `not_to_issue`.
   */
  RETURN_CORRECTION_WAIVER_REFUSED: 'RETURN_CORRECTION_WAIVER_REFUSED',
  /**
   * 422 — issue #3395: the request expects a refund to pay out another amount
   * than the customer has paid of the return's value. The rest of it lowers what
   * is still owed for the order on a credit limit. `requested`, `payable`,
   * `lowered`, `currency`.
   */
  RETURN_PAYOUT_MISMATCH: 'RETURN_PAYOUT_MISMATCH',
  /**
   * 422 — issue #3757: the order has no recorded payment, and the request does not say whether its
   * refund lowers what is left to pay or the money did arrive (`paymentNotRecorded`). `details.code`
   * is the resolution, `refund` or `credit`; a credit needs the money to have arrived.
   */
  RETURN_PAYMENT_NOT_RECORDED: 'RETURN_PAYMENT_NOT_RECORDED',
  /** 409 — issue #3757: nothing was to be paid out, and the order has been paid since. The case is settled again. */
  RETURN_PAYMENT_RECORDED: 'RETURN_PAYMENT_RECORDED',
  /**
   * 409 — issue #3765: nothing was to be paid out, and another return of the order was settled on the
   * statement that the money did arrive. `returnCaseId` and `reference` name that return.
   */
  RETURN_PAYMENT_STATED_RECEIVED: 'RETURN_PAYMENT_STATED_RECEIVED',
  /** 422 — issue #3757: damages are deducted from a refund that is paid out, and this one pays nothing out. */
  RETURN_DAMAGES_WITHOUT_PAYOUT: 'RETURN_DAMAGES_WITHOUT_PAYOUT',
  /**
   * 409 — issue #2787: the case's correction cannot be issued by the platform,
   * because the order's VAT invoice was issued before 0.117.0 without the line
   * it would correct; it needs a manual correction (`details.returnCaseId`,
   * `invoiceId`).
   */
  RETURN_CORRECTION_MANUAL_REQUIRED: 'RETURN_CORRECTION_MANUAL_REQUIRED',
  /**
   * 422 — issue #2787: the case's corrective invoice would credit nothing, because
   * the case has a refund but no goods line and refunds no charge; nothing is issued
   * and the outcome stays `failed` until the case is repaired (`details.returnCaseId`).
   */
  RETURN_CORRECTION_NO_LINES: 'RETURN_CORRECTION_NO_LINES',
  /**
   * 422 — a refund above what may be refunded, for a line (`details.returnCaseItemId`)
   * or a charge (token `delivery` / `surcharge`); `requested`, `maximum` as
   * two-decimal strings and `currency`.
   */
  RETURN_REFUND_EXCEEDS_PAID: 'RETURN_REFUND_EXCEEDS_PAID',
  /** 502 — the payment gateway refused the refund (`details.settlementState`, `failureReason`, `providerDetails`). */
  RETURN_REFUND_GATEWAY_FAILED: 'RETURN_REFUND_GATEWAY_FAILED',
  /** 409 — another return status already has this code (`details.statusCode`). */
  RETURN_STATUS_CODE_TAKEN: 'RETURN_STATUS_CODE_TAKEN',
  /**
   * 409 / 422 — a terminal status cannot have outgoing transitions: marking a
   * status with them terminal (token `mark_terminal`, `details.outgoingCount`) or
   * adding one from a terminal status (token `add_transition`, `details.toStatusCode`).
   */
  RETURN_STATUS_TERMINAL_HAS_TRANSITIONS: 'RETURN_STATUS_TERMINAL_HAS_TRANSITIONS',
  /** 409 — the initial status (token `initial`) is not deleted (`details.statusCode`). */
  RETURN_STATUS_NOT_DELETABLE: 'RETURN_STATUS_NOT_DELETABLE',
  /** 409 — cases are in the status, so it is not deleted (`details.statusCode`, `caseCount`). */
  RETURN_STATUS_IN_USE: 'RETURN_STATUS_IN_USE',
  // `specs/180-off-platform-complaints/` — the complaint without a platform order.
  RETURN_OFF_PLATFORM_DISABLED: 'RETURN_OFF_PLATFORM_DISABLED',
  RETURN_PROOF_OF_PURCHASE_REQUIRED: 'RETURN_PROOF_OF_PURCHASE_REQUIRED',
  RETURN_CLAUSES_NOT_ACCEPTED: 'RETURN_CLAUSES_NOT_ACCEPTED',
  RETURN_ATTACHMENT_REJECTED: 'RETURN_ATTACHMENT_REJECTED',
  RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM: 'RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM',
  // `specs/181-guest-complaints/` — the complaint from a guest without an account
  // (settings-emails-events.md §4). Each code joined with its first raise site, as
  // `check:error-translations` P7 requires.
  RETURN_GUEST_COMPLAINTS_DISABLED: 'RETURN_GUEST_COMPLAINTS_DISABLED',
  RETURN_GUEST_SESSION_REQUIRED: 'RETURN_GUEST_SESSION_REQUIRED',
  RETURN_GUEST_LINK_INVALID: 'RETURN_GUEST_LINK_INVALID',
  RETURN_TRACKING_LINK_INVALID: 'RETURN_TRACKING_LINK_INVALID',
  RETURN_GUEST_LIMIT_REACHED: 'RETURN_GUEST_LIMIT_REACHED',
  RETURN_GUEST_DATA_ERASED: 'RETURN_GUEST_DATA_ERASED',

  // Related payers — `specs/182-related-payers/` (contracts/ports.md §5). Each code
  // lands with its first raise site (check:error-translations P7).
  /** 422 — the pair already has a non-revoked link (FR-010). */
  RELATED_PAYER_LINK_EXISTS: 'RELATED_PAYER_LINK_EXISTS',
  /** 422 — the pair can never be linked: one Organization twice, or a personal one (FR-010). */
  RELATED_PAYER_INVALID_PAIR: 'RELATED_PAYER_INVALID_PAIR',
  /**
   * 422 — the named payer's link is not usable for this buyer, person and channel now
   * (FR-012, FR-068); `details.reason` names why, for logs — the sentence is one.
   */
  RELATED_PAYER_NOT_USABLE: 'RELATED_PAYER_NOT_USABLE',
  /**
   * 429 — the sender's Organization reached its daily number of payer requests and
   * invitations (FR-046). Checked before the tax ID is looked up, so it reveals nothing.
   */
  RELATED_PAYER_REQUEST_LIMIT: 'RELATED_PAYER_REQUEST_LIMIT',
  /** 409 — the request was already decided, or decided concurrently (FR-045). */
  RELATED_PAYER_REQUEST_DECIDED: 'RELATED_PAYER_REQUEST_DECIDED',
  /** 422 — the request or invitation names the sender's own tax ID. */
  RELATED_PAYER_OWN_TAX_ID: 'RELATED_PAYER_OWN_TAX_ID',
  /**
   * 422 — issue #3292: a payer request or an invitation names a Polish tax ID whose last digit does
   * not match the other nine. Checked from what was sent alone, before the daily limit and the tax-ID
   * lookup, so it reveals nothing about who holds the number. `details: { field: 'taxId', problem }`.
   */
  RELATED_PAYER_TAX_ID_INVALID: 'RELATED_PAYER_TAX_ID_INVALID',

  // Staff announcements — `specs/212-staff-announcements/` (contracts/admin-api.md). The
  // spellings of `STAFF_ANNOUNCEMENT_ERROR_CODES`, declared by the module's manifest.
  /** 422 — publish with an empty title, body or audience, or a role that no longer exists. */
  STAFF_ANNOUNCEMENT_INCOMPLETE: 'STAFF_ANNOUNCEMENT_INCOMPLETE',
  /** 409 — update / delete / publish of a published or withdrawn announcement. */
  STAFF_ANNOUNCEMENT_NOT_DRAFT: 'STAFF_ANNOUNCEMENT_NOT_DRAFT',
  /** 409 — withdraw of a draft or an already withdrawn announcement. */
  STAFF_ANNOUNCEMENT_NOT_PUBLISHED: 'STAFF_ANNOUNCEMENT_NOT_PUBLISHED',
  /** 409 — the announcement changed since the caller read it (`expectedVersion`). */
  STAFF_ANNOUNCEMENT_VERSION_CONFLICT: 'STAFF_ANNOUNCEMENT_VERSION_CONFLICT',
  /** 409 — acknowledge on a withdrawn announcement by one of its recipients. */
  STAFF_ANNOUNCEMENT_WITHDRAWN: 'STAFF_ANNOUNCEMENT_WITHDRAWN',
  /** 409 — acknowledge on an announcement that does not require it. */
  STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED: 'STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED',

  // Credit Limit
  CREDIT_LIMIT_NOT_GRANTED: 'CREDIT_LIMIT_NOT_GRANTED',
  CREDIT_LIMIT_ALREADY_GRANTED: 'CREDIT_LIMIT_ALREADY_GRANTED',
  LIMIT_INSUFFICIENT: 'LIMIT_INSUFFICIENT',
  CURRENCY_MISMATCH: 'CURRENCY_MISMATCH',
  ADJUSTMENT_BELOW_ACTIVE: 'ADJUSTMENT_BELOW_ACTIVE',
  ACTIVE_RESERVATIONS_EXIST: 'ACTIVE_RESERVATIONS_EXIST',
  ALREADY_SUBSCRIBED: 'ALREADY_SUBSCRIBED',
  PRODUCT_IN_STOCK: 'PRODUCT_IN_STOCK',

  // Newsletter — the admin refusals that were `VALIDATION_FAILED` with an
  // English literal until issue #626 (#86). None carries a `details.code`
  // token: each code is one refusal.
  /** 422 — an active automation cannot be edited; pause it first (`details.automationId`, `status`). */
  NEWSLETTER_AUTOMATION_ACTIVE: 'NEWSLETTER_AUTOMATION_ACTIVE',
  /** 422 — only a draft or scheduled campaign can be edited (`details.campaignId`, `status`). */
  NEWSLETTER_CAMPAIGN_NOT_EDITABLE: 'NEWSLETTER_CAMPAIGN_NOT_EDITABLE',
  /** 422 — only a draft or scheduled campaign can be cancelled (`details.campaignId`, `status`). */
  NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE: 'NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE',
  /** 422 — only a draft or scheduled campaign can be sent or scheduled (`details.campaignId`, `status`). */
  NEWSLETTER_CAMPAIGN_NOT_SENDABLE: 'NEWSLETTER_CAMPAIGN_NOT_SENDABLE',
  /** 422 — the campaign's channel filter asks for a sales channel that was deleted or is switched off (`details.campaignId`, `salesChannelId`). */
  NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE: 'NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE',
  /** 422 — no active subscriber passes the campaign's audience filters (`details.campaignId`). */
  NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY: 'NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY',
  /** 422 — a campaign cannot be sent while no sending provider is configured. */
  NEWSLETTER_PROVIDER_NOT_CONFIGURED: 'NEWSLETTER_PROVIDER_NOT_CONFIGURED',
  /** 409 — a custom field with this key already exists (`details.key`). */
  NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN: 'NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN',
  /** 409 — an email block with this code already exists (`details.blockCode`). */
  NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN: 'NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN',
  /** 422 — a system email block cannot be deleted (`details.blockId`, `blockCode`). */
  NEWSLETTER_EMAIL_BLOCK_SYSTEM: 'NEWSLETTER_EMAIL_BLOCK_SYSTEM',
  /** 409 — a tag with this code already exists (`details.tagCode`). */
  NEWSLETTER_TAG_CODE_TAKEN: 'NEWSLETTER_TAG_CODE_TAKEN',
  /** 409 — a campaign or an automation uses the tag, so it cannot be deleted (`details.tagId`, `tagCode`). */
  NEWSLETTER_TAG_IN_USE: 'NEWSLETTER_TAG_IN_USE',
  // Feature 196 — newsletter consents.
  /** 422 — a public or self subscribe lacks a required consent (`details.missingConsentCodes`). */
  NEWSLETTER_CONSENT_REQUIRED: 'NEWSLETTER_CONSENT_REQUIRED',
  /** 409 — a consent definition with this code already exists (`details.consentCode`). */
  NEWSLETTER_CONSENT_CODE_TAKEN: 'NEWSLETTER_CONSENT_CODE_TAKEN',
  /** 409 — a consent that has been granted cannot be deleted; deactivate it (`details.consentCode`). */
  NEWSLETTER_CONSENT_GRANTED: 'NEWSLETTER_CONSENT_GRANTED',
  /** 422 — a consent definition has no text in the platform default language (`details.language`). */
  NEWSLETTER_CONSENT_TEXT_MISSING: 'NEWSLETTER_CONSENT_TEXT_MISSING',

  // API keys / webhooks / integrations
  API_KEY_OUT_OF_SCOPE: 'API_KEY_OUT_OF_SCOPE',
  /** An administrator asked for an API key scope their own role does not hold. */
  API_KEY_SCOPE_NOT_HELD: 'API_KEY_SCOPE_NOT_HELD',
  WEBHOOK_DELIVERY_NOT_REPLAYABLE: 'WEBHOOK_DELIVERY_NOT_REPLAYABLE',
  /**
   * A webhook subscription names an event type nothing delivers — one that is
   * neither bridged by `webhooks` nor contributed by a module that is present.
   */
  WEBHOOK_EVENT_TYPE_NOT_DELIVERABLE: 'WEBHOOK_EVENT_TYPE_NOT_DELIVERABLE',

  // Distributor API (feature 062)
  API_KEY_NOT_BOUND: 'API_KEY_NOT_BOUND',
  API_KEY_CHANNEL_MISMATCH: 'API_KEY_CHANNEL_MISMATCH',
  /**
   * 422 — the bound key's service account exists in the bound organization but
   * is blocked (token `blocked`) or deleted / anonymized (token `removed`)
   * (`details.field`, `customerAccountId`, `organizationId`). Raised only when
   * it is the sole binding problem; otherwise the aggregate `VALIDATION_FAILED`
   * lists it (issue #644, #86).
   */
  API_KEY_SERVICE_ACCOUNT_INACTIVE: 'API_KEY_SERVICE_ACCOUNT_INACTIVE',
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  SKU_NOT_IN_ASSORTMENT: 'SKU_NOT_IN_ASSORTMENT',
  PRICE_UNAVAILABLE: 'PRICE_UNAVAILABLE',

  // Admin users / roles
  ADMIN_ROLE_CODE_TAKEN: 'ADMIN_ROLE_CODE_TAKEN',
  ADMIN_ROLE_IN_USE: 'ADMIN_ROLE_IN_USE',
  /**
   * A role write or a role assignment would hand out permissions the acting
   * administrator's own role does not hold.
   */
  ADMIN_ROLE_GRANT_EXCEEDED: 'ADMIN_ROLE_GRANT_EXCEEDED',
  /** The acting administrator holds no role, so nothing says what they may do or reach. */
  ADMIN_ROLE_REQUIRED: 'ADMIN_ROLE_REQUIRED',
  /** A write would leave an administrator account without a role. */
  ADMIN_USER_ROLE_REQUIRED: 'ADMIN_USER_ROLE_REQUIRED',
  /**
   * The target account's role holds permissions the acting administrator's own
   * role does not, so the actor may not change, reset, deactivate or delete it.
   */
  ADMIN_USER_OUTRANKS_ACTOR: 'ADMIN_USER_OUTRANKS_ACTOR',
  /** An administrator changing their own password chose the one they already have. */
  NEW_PASSWORD_UNCHANGED: 'NEW_PASSWORD_UNCHANGED',
  /**
   * Too many wrong passwords or second-factor codes for one administrator
   * account; answered with 429 and `Retry-After` until the delay has passed.
   */
  ADMIN_AUTHENTICATION_THROTTLED: 'ADMIN_AUTHENTICATION_THROTTLED',
  /**
   * The store the administrator authentication throttle counts in did not
   * answer, so the attempt was refused without being checked; answered with 503.
   */
  ADMIN_AUTHENTICATION_UNAVAILABLE: 'ADMIN_AUTHENTICATION_UNAVAILABLE',

  // Customer accounts
  /**
   * Too many wrong passwords, wrong second-factor codes or password-reset
   * requests for one customer account; answered with 429 and `Retry-After`
   * until the delay has passed.
   */
  CUSTOMER_AUTHENTICATION_THROTTLED: 'CUSTOMER_AUTHENTICATION_THROTTLED',
  /**
   * The store the customer authentication throttle counts in did not answer,
   * so the attempt was refused without being checked; answered with 503.
   */
  CUSTOMER_AUTHENTICATION_UNAVAILABLE: 'CUSTOMER_AUTHENTICATION_UNAVAILABLE',

  // The communication-consent register (`specs/215-product-reviews/`), owned by customer_accounts.
  /** 409 — the consent text has changed since it was shown; show the current one and ask again. */
  COMMUNICATION_CONSENT_TEXT_CHANGED: 'COMMUNICATION_CONSENT_TEXT_CHANGED',
  /** 422 — no available module declares the purpose, so nobody can agree to it now. */
  COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE: 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE',
  /** 422 — a withdrawal link that cannot be used; one answer whatever is wrong with it. */
  COMMUNICATION_CONSENT_LINK_INVALID: 'COMMUNICATION_CONSENT_LINK_INVALID',
  /** 422, admin: no encryption key is configured, so proofs of consents are kept without an address to search by. */
  COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE: 'COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE',
  /** 422, admin: `orders` is not present, so a proof cannot be found by an order number. */
  COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE: 'COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE',
  /** 429, admin: another search by address is running; try again in a moment. */
  COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY: 'COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY',
  /** 403, admin: a proof belongs to no Organization, and the administrator is limited to some of them. */
  COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED: 'COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED',
  /** 403 — a session an administrator opened on the customer's behalf: only the customer can agree. */
  COMMUNICATION_CONSENT_ON_BEHALF_REFUSED: 'COMMUNICATION_CONSENT_ON_BEHALF_REFUSED',

  // Settings (feature 004)
  SETTING_NOT_REGISTERED: 'SETTING_NOT_REGISTERED',
  SETTING_OUT_OF_SCOPE_FOR_CHANNEL: 'SETTING_OUT_OF_SCOPE_FOR_CHANNEL',
  SETTING_VALUE_SHAPE_MISMATCH: 'SETTING_VALUE_SHAPE_MISMATCH',
  SETTING_EMPTY_SUBSET: 'SETTING_EMPTY_SUBSET',
  SETTING_GROUP_PROTECTED: 'SETTING_GROUP_PROTECTED',
  SETTING_GROUP_NOT_FOUND: 'SETTING_GROUP_NOT_FOUND',
  SETTING_CODE_CONFLICT: 'SETTING_CODE_CONFLICT',
  SETTING_GROUP_CODE_CONFLICT: 'SETTING_GROUP_CODE_CONFLICT',
  SETTING_BREAKING_CHANGE_REJECTED: 'SETTING_BREAKING_CHANGE_REJECTED',
  // Settings 'secret' value type (feature 043)
  SETTING_SECRET_KEY_MISSING: 'SETTING_SECRET_KEY_MISSING',

  // Prompt actions (feature 043)
  ASSISTANT_DISABLED: 'ASSISTANT_DISABLED',
  ASSISTANT_NOT_CONFIGURED: 'ASSISTANT_NOT_CONFIGURED',
  PROMPT_REQUEST_INVALID_STATE: 'PROMPT_REQUEST_INVALID_STATE',
  PROMPT_PLAN_EXPIRED: 'PROMPT_PLAN_EXPIRED',
  PROMPT_PERMISSION_REVOKED: 'PROMPT_PERMISSION_REVOKED',
  PROMPT_REQUEST_IN_FLIGHT: 'PROMPT_REQUEST_IN_FLIGHT',

  // Search (feature 006)
  QUERY_TOO_SHORT: 'QUERY_TOO_SHORT',
  QUERY_TOO_LONG: 'QUERY_TOO_LONG',
  LIMIT_OUT_OF_RANGE: 'LIMIT_OUT_OF_RANGE',
  SEARCH_BACKEND_UNAVAILABLE: 'SEARCH_BACKEND_UNAVAILABLE',
  PHRASE_REQUIRED: 'PHRASE_REQUIRED',
  PHRASE_TOO_LONG: 'PHRASE_TOO_LONG',
  RESULT_COUNT_INVALID: 'RESULT_COUNT_INVALID',
  LLM_CONFIG_INCOMPLETE: 'LLM_CONFIG_INCOMPLETE',

  // Sales Channels (feature 005)
  UNKNOWN_SALES_CHANNEL: 'UNKNOWN_SALES_CHANNEL',
  INACTIVE_SALES_CHANNEL: 'INACTIVE_SALES_CHANNEL',
  MISSING_SALES_CHANNEL_CONTEXT: 'MISSING_SALES_CHANNEL_CONTEXT',
  DUPLICATE_SALES_CHANNEL_CODE: 'DUPLICATE_SALES_CHANNEL_CODE',
  UNKNOWN_LANGUAGE_CODE: 'UNKNOWN_LANGUAGE_CODE',
  UNKNOWN_CURRENCY_CODE: 'UNKNOWN_CURRENCY_CODE',
  CANNOT_MODIFY_SYSTEM_DEFAULT: 'CANNOT_MODIFY_SYSTEM_DEFAULT',
  SALES_CHANNEL_HAS_ATTRIBUTIONS: 'SALES_CHANNEL_HAS_ATTRIBUTIONS',
  ENTITY_WOULD_HAVE_ZERO_CHANNELS: 'ENTITY_WOULD_HAVE_ZERO_CHANNELS',
  /**
   * Spec 202 (FR-054, R-10) — a manual membership write on a channel whose membership a governor
   * (the website rule) decides; `details[].issue` is the channel id, the message names the rule.
   */
  CHANNEL_MEMBERSHIP_GOVERNED: 'CHANNEL_MEMBERSHIP_GOVERNED',
  STALE_SALES_CHANNEL_WRITE: 'STALE_SALES_CHANNEL_WRITE',
  SALES_CHANNEL_ATTRIBUTION_IMMUTABLE: 'SALES_CHANNEL_ATTRIBUTION_IMMUTABLE',
  SALES_CHANNEL_CODE_IMMUTABLE: 'SALES_CHANNEL_CODE_IMMUTABLE',
  // Sales-channel access (feature 154). Raised by the kernel's access step
  // after a request's channel is resolved; `details.channelCode` names it.
  /** 403 — an anonymous request on a channel closed to anonymous visitors. */
  SALES_CHANNEL_SIGN_IN_REQUIRED: 'SALES_CHANNEL_SIGN_IN_REQUIRED',
  /** 403 — a customer request on a channel its Organization is not assigned to. */
  SALES_CHANNEL_NOT_PERMITTED: 'SALES_CHANNEL_NOT_PERMITTED',

  // Compare (feature 007)
  COMPARISON_FULL: 'COMPARISON_FULL',
  COMPARISON_NOT_FOUND: 'COMPARISON_NOT_FOUND',
  COMPARISON_EMPTY: 'COMPARISON_EMPTY',
  PRODUCT_NOT_IN_COMPARISON: 'PRODUCT_NOT_IN_COMPARISON',
  PDF_GENERATION_FAILED: 'PDF_GENERATION_FAILED',

  // Inventory (feature 010 — multi-warehouse)
  WAREHOUSE_NOT_FOUND: 'WAREHOUSE_NOT_FOUND',
  WAREHOUSE_CODE_TAKEN: 'WAREHOUSE_CODE_TAKEN',
  WAREHOUSE_INVALID_CODE: 'WAREHOUSE_INVALID_CODE',
  WAREHOUSE_CANNOT_DELETE_DEFAULT: 'WAREHOUSE_CANNOT_DELETE_DEFAULT',
  WAREHOUSE_IS_DEFAULT_FOR_CHANNELS: 'WAREHOUSE_IS_DEFAULT_FOR_CHANNELS',
  WAREHOUSE_HAS_STOCK: 'WAREHOUSE_HAS_STOCK',
  /** 422 — the strategy `defined_order` is saved without a warehouse in its list, in the settings, on an organization or on a product. */
  FULFILMENT_WAREHOUSE_ORDER_REQUIRED: 'FULFILMENT_WAREHOUSE_ORDER_REQUIRED',
  CHANNEL_NO_WAREHOUSES: 'CHANNEL_NO_WAREHOUSES',
  CHANNEL_WAREHOUSE_NOT_FOUND: 'CHANNEL_WAREHOUSE_NOT_FOUND',
  STOCK_LEVEL_NOT_FOUND: 'STOCK_LEVEL_NOT_FOUND',
  THRESHOLDS_INVALID: 'THRESHOLDS_INVALID',
  PRODUCT_UNMANAGED_STOCK: 'PRODUCT_UNMANAGED_STOCK',
  AVAILABILITY_NOTIFICATION_NOT_FOUND: 'AVAILABILITY_NOTIFICATION_NOT_FOUND',
  STOCK_IMPORT_INVALID_FILE: 'STOCK_IMPORT_INVALID_FILE',
  // Full stock synchronisation pushed by an ERP (`specs/219-erp-stock-sync/`).
  STOCK_SYNC_NOT_FOUND: 'STOCK_SYNC_NOT_FOUND',
  /** 409 — the synchronisation is completed, superseded or expired (`details.status`). */
  STOCK_SYNC_NOT_OPEN: 'STOCK_SYNC_NOT_OPEN',
  /** 409 — the product counts its stock another way than the caller saw (`details.stockMode`); issue #3558. */
  STOCK_MODE_CHANGED: 'STOCK_MODE_CHANGED',
  /** 409 — a variant of the product was created or deleted while its stock was being split; issue #3558. */
  STOCK_VARIANTS_CHANGED: 'STOCK_VARIANTS_CHANGED',
  /** 409 — a declared batch is missing or one past the count arrived (`details.missingBatches`, `details.unexpectedBatches`). */
  STOCK_SYNC_INCOMPLETE: 'STOCK_SYNC_INCOMPLETE',
  /** 422 — the synchronisation recognised no product, so it would zero the whole warehouse. */
  STOCK_SYNC_EMPTY: 'STOCK_SYNC_EMPTY',
  /** 422 — one SKU twice in a batch or in two batches (`details.skus`). */
  STOCK_SYNC_DUPLICATE_SKU: 'STOCK_SYNC_DUPLICATE_SKU',
  /** 422 — `snapshotAt` lies in the future or not after the last completed one. */
  STOCK_SYNC_SNAPSHOT_INVALID: 'STOCK_SYNC_SNAPSHOT_INVALID',

  // Assets Library (feature 013)
  ASSET_NOT_FOUND: 'ASSET_NOT_FOUND',
  ASSET_REFERENCED: 'ASSET_REFERENCED',
  ASSET_FOLDER_NOT_FOUND: 'ASSET_FOLDER_NOT_FOUND',
  ASSET_FOLDER_NOT_EMPTY: 'ASSET_FOLDER_NOT_EMPTY',
  ASSET_FOLDER_NAME_CONFLICT: 'ASSET_FOLDER_NAME_CONFLICT',
  ASSET_FOLDER_CYCLE: 'ASSET_FOLDER_CYCLE',
  ASSET_UPLOAD_NO_FILE: 'ASSET_UPLOAD_NO_FILE',
  ASSET_UPLOAD_TYPE_NOT_ALLOWED: 'ASSET_UPLOAD_TYPE_NOT_ALLOWED',
  ASSET_UPLOAD_TOO_LARGE: 'ASSET_UPLOAD_TOO_LARGE',
  // Issue #1423 — the request body broke off inside the file part.
  ASSET_UPLOAD_INCOMPLETE: 'ASSET_UPLOAD_INCOMPLETE',
  ASSET_STORAGE_UNAVAILABLE: 'ASSET_STORAGE_UNAVAILABLE',
  ASSET_STORAGE_MISCONFIGURED: 'ASSET_STORAGE_MISCONFIGURED',
  ASSET_LEGACY_LOCATOR_CANNOT_HARDEN: 'ASSET_LEGACY_LOCATOR_CANNOT_HARDEN',
  ASSET_FILE_MISSING: 'ASSET_FILE_MISSING',
  ASSET_GONE: 'ASSET_GONE',
  // Assets Library — stable asset URLs (specs/156-asset-stable-url/)
  ASSET_REPLACE_KIND_MISMATCH: 'ASSET_REPLACE_KIND_MISMATCH',
  ASSET_LEGACY_CANNOT_REPLACE: 'ASSET_LEGACY_CANNOT_REPLACE',
  ASSET_REPLACE_CONFLICT: 'ASSET_REPLACE_CONFLICT',
  ASSET_NO_PREVIOUS_VERSION: 'ASSET_NO_PREVIOUS_VERSION',
  ASSET_PERMALINK_TAKEN: 'ASSET_PERMALINK_TAKEN',
  ASSET_PERMALINK_PREVIOUSLY_USED: 'ASSET_PERMALINK_PREVIOUSLY_USED',
  ASSET_PERMALINK_INVALID: 'ASSET_PERMALINK_INVALID',
  ASSET_QR_CODE_NOT_PUBLIC: 'ASSET_QR_CODE_NOT_PUBLIC',
  ASSET_QR_CODE_NOT_FOUND: 'ASSET_QR_CODE_NOT_FOUND',
  ASSET_QR_CODE_NO_SHOP_ADDRESS: 'ASSET_QR_CODE_NO_SHOP_ADDRESS',

  // CMS (feature 014)
  CMS_PAGE_NOT_FOUND: 'CMS_PAGE_NOT_FOUND',
  CMS_BLOCK_NOT_FOUND: 'CMS_BLOCK_NOT_FOUND',
  CMS_TEMPLATE_NOT_FOUND: 'CMS_TEMPLATE_NOT_FOUND',
  CMS_HOOK_NOT_FOUND: 'CMS_HOOK_NOT_FOUND',
  CMS_SLUG_CONFLICT: 'CMS_SLUG_CONFLICT',
  // Feature 105 — the slug's first segment is one this deployment reserves for
  // its storefront's own routes, so the page would save and never be served.
  CMS_SLUG_RESERVED: 'CMS_SLUG_RESERVED',
  CMS_CODE_CONFLICT: 'CMS_CODE_CONFLICT',
  CMS_REFERENCED: 'CMS_REFERENCED',
  CMS_HOOK_SYSTEM_PROTECTED: 'CMS_HOOK_SYSTEM_PROTECTED',
  CMS_LANGUAGE_NOT_IN_CHANNEL_SCOPE: 'CMS_LANGUAGE_NOT_IN_CHANNEL_SCOPE',
  // Feature 151 — Page Builder translation (`specs/151-page-builder-translate/`).
  CMS_TRANSLATION_DISABLED: 'CMS_TRANSLATION_DISABLED',
  CMS_TRANSLATION_NOT_CONFIGURED: 'CMS_TRANSLATION_NOT_CONFIGURED',
  CMS_TRANSLATION_UNAVAILABLE: 'CMS_TRANSLATION_UNAVAILABLE',
  CMS_TRANSLATION_TOO_LARGE: 'CMS_TRANSLATION_TOO_LARGE',
  CMS_TRANSLATION_SELECTION_NOT_FOUND: 'CMS_TRANSLATION_SELECTION_NOT_FOUND',
  CMS_TRANSLATION_PROVIDER_FAILED: 'CMS_TRANSLATION_PROVIDER_FAILED',
  CMS_SCHEMA_UPGRADE_FAILED: 'CMS_SCHEMA_UPGRADE_FAILED',
  // Feature 163 — page-builder section anchors and the page tree
  // (`specs/163-page-builder-marketing-pages/` data-model §6). The two anchor
  // codes name the offending anchor through `details` → `{anchor}`.
  CMS_DUPLICATE_ANCHOR: 'CMS_DUPLICATE_ANCHOR',
  CMS_RESERVED_ANCHOR: 'CMS_RESERVED_ANCHOR',
  // Feature 195 — a block's custom CSS refused on save
  // (`specs/195-page-builder-styling-gaps/` research R-05). Raised by every
  // module that stores page-builder content (cms, blog, catalog); `details`
  // carries `{blockType}`, `{reason}`, `{construct}`, `{line}` and `{column}`.
  PAGE_BUILDER_BLOCK_CSS_INVALID: 'PAGE_BUILDER_BLOCK_CSS_INVALID',
  CMS_PAGE_PARENT_CYCLE: 'CMS_PAGE_PARENT_CYCLE',
  // Feature 169 — the contact form on a sales channel with no recipients configured
  // (`specs/169-page-builder-contact-form/` data-model §3.2). HTTP 409.
  CMS_CONTACT_FORM_UNAVAILABLE: 'CMS_CONTACT_FORM_UNAVAILABLE',

  // Megamenu (feature 015)
  MEGAMENU_NOT_FOUND: 'MEGAMENU_NOT_FOUND',
  MEGAMENU_HAS_ACTIVE_BINDINGS: 'MEGAMENU_HAS_ACTIVE_BINDINGS',
  MEGAMENU_EMPTY_TREE: 'MEGAMENU_EMPTY_TREE',
  MEGAMENU_BINDING_NOT_FOUND: 'MEGAMENU_BINDING_NOT_FOUND',
  MEGAMENU_BINDING_ALREADY_EXISTS: 'MEGAMENU_BINDING_ALREADY_EXISTS',
  MEGAMENU_LANGUAGE_NOT_IN_CHANNEL_SCOPE: 'MEGAMENU_LANGUAGE_NOT_IN_CHANNEL_SCOPE',
  MEGAMENU_TARGET_OUT_OF_SCOPE: 'MEGAMENU_TARGET_OUT_OF_SCOPE',
  MEGAMENU_ASSET_KIND_MISMATCH: 'MEGAMENU_ASSET_KIND_MISMATCH',
  /**
   * 400 — a free-URL asset item: importing an asset from a URL is not supported
   * yet, so the asset is uploaded to the Assets Library and referenced by id
   * (`details.itemId`). `VALIDATION_FAILED` until issue #640 (#86).
   */
  MEGAMENU_ASSET_URL_UNSUPPORTED: 'MEGAMENU_ASSET_URL_UNSUPPORTED',
  MEGAMENU_REFERENCED: 'MEGAMENU_REFERENCED',
  MEGAMENU_DEPTH_EXCEEDED: 'MEGAMENU_DEPTH_EXCEEDED',
  // Feature 168 — the navigation bar's tree rules (data-model §3).
  MEGAMENU_KIND_NOT_ALLOWED_AS_TAB: 'MEGAMENU_KIND_NOT_ALLOWED_AS_TAB',
  MEGAMENU_LINK_TAB_INVALID: 'MEGAMENU_LINK_TAB_INVALID',
  MEGAMENU_LABEL_REQUIRED: 'MEGAMENU_LABEL_REQUIRED',

  // Blog (feature 016)
  BLOG_SLUG_INVALID: 'BLOG_SLUG_INVALID',
  BLOG_SLUG_TAKEN: 'BLOG_SLUG_TAKEN',
  BLOG_POST_NOT_FOUND: 'BLOG_POST_NOT_FOUND',
  BLOG_POST_NO_CHANNEL: 'BLOG_POST_NO_CHANNEL',
  BLOG_POST_NO_LANGUAGE: 'BLOG_POST_NO_LANGUAGE',
  BLOG_CATEGORY_NOT_FOUND: 'BLOG_CATEGORY_NOT_FOUND',
  BLOG_CATEGORY_NO_CHANNEL: 'BLOG_CATEGORY_NO_CHANNEL',
  BLOG_CATEGORY_CYCLE: 'BLOG_CATEGORY_CYCLE',
  BLOG_CATEGORY_PROTECTED: 'BLOG_CATEGORY_PROTECTED',
  BLOG_CATEGORY_IN_USE: 'BLOG_CATEGORY_IN_USE',
  BLOG_CATEGORY_HAS_CHILDREN: 'BLOG_CATEGORY_HAS_CHILDREN',
  BLOG_TAG_NOT_FOUND: 'BLOG_TAG_NOT_FOUND',
  BLOG_TAG_CODE_TAKEN: 'BLOG_TAG_CODE_TAKEN',
  BLOG_TAG_IN_USE: 'BLOG_TAG_IN_USE',
  BLOG_URL_PREFIX_INVALID: 'BLOG_URL_PREFIX_INVALID',
  BLOG_URL_PREFIX_RESERVED: 'BLOG_URL_PREFIX_RESERVED',
  // Feature 171 — a prefix equal to a language prefix or a CMS page's first segment; a former prefix to forget that is not one.
  BLOG_URL_PREFIX_CONFLICT: 'BLOG_URL_PREFIX_CONFLICT',
  BLOG_URL_PREFIX_NOT_FOUND: 'BLOG_URL_PREFIX_NOT_FOUND',
  // Feature 171 — a post or category not written in every language assigned to it.
  BLOG_LANGUAGE_INCOMPLETE: 'BLOG_LANGUAGE_INCOMPLETE',
  // Feature 171 — an author's avatar names no library asset, and a post's author no active administrator.
  ADMIN_USER_AVATAR_NOT_FOUND: 'ADMIN_USER_AVATAR_NOT_FOUND',
  BLOG_AUTHOR_NOT_FOUND: 'BLOG_AUTHOR_NOT_FOUND',
  // Feature 171 — per-language URL keys of posts and categories.
  BLOG_URL_KEY_TAKEN: 'BLOG_URL_KEY_TAKEN',
  BLOG_URL_KEY_REDIRECT_TAKEOVER_REQUIRED: 'BLOG_URL_KEY_REDIRECT_TAKEOVER_REQUIRED',
  BLOG_URL_REDIRECT_NOT_FOUND: 'BLOG_URL_REDIRECT_NOT_FOUND',
  BLOG_DISABLED: 'BLOG_DISABLED',
  BLOG_ASSET_KIND_MISMATCH: 'BLOG_ASSET_KIND_MISMATCH',
  BLOG_RELATED_POST_SELF_REFERENCE: 'BLOG_RELATED_POST_SELF_REFERENCE',

  // Admin (feature 016 — extends 003)
  ADMIN_ROLE_PROTECTED: 'ADMIN_ROLE_PROTECTED',

  // Dictionary (feature 017)
  DICTIONARY_ENTRY_NOT_FOUND: 'DICTIONARY_ENTRY_NOT_FOUND',
  DICTIONARY_ENTRY_INACTIVE: 'DICTIONARY_ENTRY_INACTIVE',
  DICTIONARY_ENTRY_HAS_DEPENDENTS: 'DICTIONARY_ENTRY_HAS_DEPENDENTS',
  DICTIONARY_LAST_ACTIVE_ENTRY: 'DICTIONARY_LAST_ACTIVE_ENTRY',
  DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED: 'DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED',
  DICTIONARY_FALLBACK_CYCLE: 'DICTIONARY_FALLBACK_CYCLE',
  DICTIONARY_CODE_IMMUTABLE: 'DICTIONARY_CODE_IMMUTABLE',
  DICTIONARY_TRANSLATION_LANGUAGE_INACTIVE: 'DICTIONARY_TRANSLATION_LANGUAGE_INACTIVE',
  // Issue #643 (#86) — raised by `dictionaries` (countries), `currencies` and
  // `languages`, `409 VALIDATION_FAILED` until then. `details.code` names the
  // dictionary (`country`, `currency`, `language`); the entry's own code is
  // `details.entryCode`.
  /** 409 — an entry with this code already exists in the dictionary. */
  DICTIONARY_ENTRY_CODE_TAKEN: 'DICTIONARY_ENTRY_CODE_TAKEN',
  /** 409 — an inactive entry cannot be made the dictionary's default. */
  DICTIONARY_DEFAULT_ENTRY_INACTIVE: 'DICTIONARY_DEFAULT_ENTRY_INACTIVE',

  // Module Lifecycle (feature 018)
  MODULE_DISABLED: 'MODULE_DISABLED',

  // Command hooks (`specs/176-command-hooks-outbox/` P2) — the platform's answer
  // to a misused hook seam; `command-hooks.ts` documents each.
  COMMAND_EXTENSION_UNCLAIMED: 'COMMAND_EXTENSION_UNCLAIMED',
  COMMAND_HOOK_CYCLE: 'COMMAND_HOOK_CYCLE',
  COMMAND_HOOK_DATA_MISSING: 'COMMAND_HOOK_DATA_MISSING',
  /**
   * 500 — a present slot projection reached a Command that does not implement
   * `fieldInput` (`specs/193-admin-form-extensions/` issue #2080, D-300.73): an
   * owner defect, held earlier by the seal and the owner's writer test. Nothing was written.
   */
  COMMAND_FIELD_INPUT_MISSING: 'COMMAND_FIELD_INPUT_MISSING',
  /** A retry of a command outbox row that is not dead (176 P4): only a failed delivery can be retried. */
  COMMAND_OUTBOX_NOT_DEAD: 'COMMAND_OUTBOX_NOT_DEAD',

  // Policy points (`specs/188-policy-points/` FR-022) — a policy evaluation the
  // mechanism refused (a participant failed on a fail-closed point, or the
  // decision was invalid or refused by its owner), so nothing was applied.
  POLICY_EVALUATION_FAILED: 'POLICY_EVALUATION_FAILED',

  /**
   * 422 — an operator-configured destination (a webhook target, a feed
   * delivery host, a relay or container URL, a credential's endpoint) does not
   * point at a public address, and the deployment's `OUTBOUND_ALLOWED_CIDRS`
   * does not list it. `details.field` names the field, `details.reason` why.
   * Raised by the platform's outbound-destination guard for every module that
   * stores a destination. Nothing was saved.
   */
  OUTBOUND_DESTINATION_NOT_ALLOWED: 'OUTBOUND_DESTINATION_NOT_ALLOWED',

  // Record merge (`specs/192-organization-merge/` data-model §6) — the
  // platform's merge mechanism, shared by every host type; `record-merge.ts`
  // documents each.
  RECORD_MERGE_SAME_RECORD: 'RECORD_MERGE_SAME_RECORD',
  RECORD_MERGE_RECORD_UNAVAILABLE: 'RECORD_MERGE_RECORD_UNAVAILABLE',
  RECORD_MERGE_ALREADY_RUNNING: 'RECORD_MERGE_ALREADY_RUNNING',
  RECORD_MERGE_PARTICIPATION_INCOMPLETE: 'RECORD_MERGE_PARTICIPATION_INCOMPLETE',
  RECORD_MERGE_PARTICIPANT_CONFLICT: 'RECORD_MERGE_PARTICIPANT_CONFLICT',
  RECORD_MERGE_BUSY: 'RECORD_MERGE_BUSY',
  RECORD_MERGE_IN_PROGRESS: 'RECORD_MERGE_IN_PROGRESS',
  RECORD_MERGE_NOT_CANCELLABLE: 'RECORD_MERGE_NOT_CANCELLABLE',
  RECORD_MERGE_NOT_RESUMABLE: 'RECORD_MERGE_NOT_RESUMABLE',
  RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED: 'RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED',
  RECORD_MERGE_RESIDUE: 'RECORD_MERGE_RESIDUE',
  // Command middleware (`specs/189-command-middleware/` FR-060, FR-064,
  // FR-065, FR-067) — the Command Bus's answers when an admission rule cannot
  // decide, a middleware runs a Command, or an erasure or a buyer-self-service
  // claim runs unbound, and an owner port's answer to a buyer-self-service
  // call it cannot bind. A contributor's own refusal codes are its module's.
  /** An `admit` middleware did not settle within its budget; nothing was written (503). */
  COMMAND_ADMISSION_TIMEOUT: 'COMMAND_ADMISSION_TIMEOUT',
  /** An `admit` middleware threw something other than a refusal; nothing was written (503). */
  COMMAND_ADMISSION_FAILED: 'COMMAND_ADMISSION_FAILED',
  /** A command middleware called `CommandBus.run` (500). */
  COMMAND_MIDDLEWARE_REENTRY: 'COMMAND_MIDDLEWARE_REENTRY',
  /**
   * A declared erasure ran without the erasure grant the composition minted
   * for it, or a Command carried a grant that is not its own (D-296.12, 500).
   */
  COMMAND_ERASURE_UNBOUND: 'COMMAND_ERASURE_UNBOUND',
  /**
   * A Command claimed `buyerSelfService` with anything but the grant the
   * composition minted for its own action — a bare `true`, a copy, another
   * module's grant (D-296.14, 500).
   */
  COMMAND_BUYER_SELF_SERVICE_UNBOUND: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND',
  /**
   * An owner's port was asked for a buyer's own write with a
   * `buyerSelfService` option that is not the caller grant the composition
   * minted for the port's action — a bare `true`, a copy, the owner's own
   * grant, another action's or another composition's (D-296.15, 500). Raised
   * by the port's check before the Command is built: nothing is written.
   */
  COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND: 'COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND',

  // Side-table extensions (`specs/187-side-table-extensions/` FR-054) — a host
  // read port's answer to an `include` no composed module claims.
  /**
   * 422 — `include` named `extensions.<moduleId>` for a host no loader of that
   * module serves in this build; `details: [{ path, issue: 'unclaimed' }, …]`.
   * Raised before any loader runs, and independent of either presence axis.
   */
  ENTITY_EXTENSION_UNCLAIMED: 'ENTITY_EXTENSION_UNCLAIMED',

  // Admin form extensions (`specs/193-admin-form-extensions/` WP-B,
  // `contracts/field-rules.md` §5, `field-slots.md` §4) — the platform's
  // field-rule check and `fieldSlotHook`, declared by `_lifecycle`.
  /** 422 — a write breaks a declared field rule; `details: FieldRuleViolationDetail[]`. Nothing was written. */
  FIELD_RULE_VIOLATION: 'FIELD_RULE_VIOLATION',
  /** 403 — a write changed a field the actor may not write; `details: FieldWriteForbiddenDetail[]`. Nothing was written. */
  FIELD_WRITE_FORBIDDEN: 'FIELD_WRITE_FORBIDDEN',
  /** 422 — a slot field's value under `extensions.<moduleId>` is invalid; `details: FieldSlotInputInvalidDetail[]`. */
  FIELD_SLOT_INPUT_INVALID: 'FIELD_SLOT_INPUT_INVALID',
  /**
   * 500 — the owner's `fieldInput.derive` refused a value a slot projection
   * derived (issue #2080, D-300.73): the slot module's `project` produced a value
   * outside core's contract. The message names the module, the hook and the core
   * key, never the value. Nothing was written.
   */
  FIELD_PROJECTION_INVALID: 'FIELD_PROJECTION_INVALID',

  // Module Lifecycle (feature 073 — operator activation)
  /** No manifest and no registry row answer to this module id. */
  MODULE_NOT_FOUND: 'MODULE_NOT_FOUND',
  /**
   * The module declared itself non-deactivatable, or declares no activation
   * control at all — either way there is nothing an operator may switch.
   */
  MODULE_NOT_DEACTIVATABLE: 'MODULE_NOT_DEACTIVATABLE',
  /**
   * An ordinary settings write targeted a module's activation control. The
   * audited `module.activation.set` Command is the only door (FR-007, FR-009).
   */
  MODULE_ACTIVATION_PROTECTED: 'MODULE_ACTIVATION_PROTECTED',
  /**
   * Deactivating a module other effectively-present modules depend on
   * (FR-008). Distinct from `MODULE_NOT_DEACTIVATABLE`, which says there is
   * nothing to switch *ever*: this one is a "not in this order" with a remedy —
   * `details.blockedBy` names the modules to switch off first.
   */
  MODULE_DEPENDENTS_PRESENT: 'MODULE_DEPENDENTS_PRESENT',
  /**
   * Activating a module whose own dependencies are not effectively present
   * (FR-008, the symmetric direction). `details.missing` names them.
   */
  MODULE_DEPENDENCIES_ABSENT: 'MODULE_DEPENDENCIES_ABSENT',
  /**
   * A configuration write targeted a module that is not effectively present.
   * Reads still show the stored value; writes are refused (FR-033).
   */
  MODULE_SETTING_READ_ONLY: 'MODULE_SETTING_READ_ONLY',

  // Transactional Emails (issue #89 — per-email operator activation)
  /**
   * The owning module declared this individual email non-deactivatable —
   * it is required to create an account or to get back into one. Deliberately
   * the twin of `MODULE_NOT_DEACTIVATABLE`, one granularity down: same 409,
   * same "there is nothing here to switch, ever", same carried reason.
   */
  TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE: 'TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE',
  // A system block or template that cannot be deleted (issue #638, #86).
  // Raised as `VALIDATION_FAILED` with an English sentence until then.
  /** 409 — a system email block cannot be deleted (`details.blockId`, `blockCode`). */
  TRANSACTIONAL_EMAIL_SYSTEM_BLOCK: 'TRANSACTIONAL_EMAIL_SYSTEM_BLOCK',
  /** 409 — a system email template cannot be deleted (`details.templateId`, `templateCode`). */
  TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE: 'TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE',

  // Catalog (feature 022 — Products Bulk Edit)
  BULK_TOO_LARGE: 'BULK_TOO_LARGE',
  /**
   * Spec 202 (`specs/202-product-visibility-rules/` FR-059, FR-092) — one product of a bulk edit
   * refused (a per-product `failed`, reason `governed_reactivation`): the edit would switch it on
   * (global status inactive → active, or the channel status on a governed channel) while it is on
   * a sales channel a website rule governs. `details` carry `channelId` and the rule label as
   * `rule`. The operator changes the status in the product editor instead.
   */
  PRODUCT_REACTIVATION_GOVERNED: 'PRODUCT_REACTIVATION_GOVERNED',
  // Issue #501 — why an undo of a bulk operation is refused (409), one code per
  // reason: still in flight, already undone, or nothing it can restore.
  BULK_OPERATION_RUNNING: 'BULK_OPERATION_RUNNING',
  BULK_OPERATION_ALREADY_REVERTED: 'BULK_OPERATION_ALREADY_REVERTED',
  BULK_OPERATION_NOT_REVERSIBLE: 'BULK_OPERATION_NOT_REVERSIBLE',
  ATTRIBUTE_NOT_MASS_EDITABLE: 'ATTRIBUTE_NOT_MASS_EDITABLE',

  // Catalog (feature 033 — Products collection selection)
  SELECTION_TOO_LARGE: 'SELECTION_TOO_LARGE',

  // MFA (feature 042)
  /**
   * `mfa` cannot be switched off while administrators are required to sign in
   * with a second factor; the requirement is turned off first.
   */
  MFA_DEACTIVATION_BLOCKED: 'MFA_DEACTIVATION_BLOCKED',
  /**
   * A role cannot start requiring a second factor that this instance cannot
   * enrol: `mfa` is off, or has no encryption key (issue #349). Raised by
   * `admin_users`' role write; `details.reason` says which.
   */
  MFA_REQUIRED_FOR_ROLE_TWO_FACTOR: 'MFA_REQUIRED_FOR_ROLE_TWO_FACTOR',
  /**
   * Administrators cannot be required to use a second factor that this
   * instance cannot enrol: `mfa` has no encryption key (issue #930). Raised by
   * the `mfa.admin.totp_enforced` write; `details.reason` is
   * `encryption_key_missing`.
   */
  MFA_ENFORCEMENT_UNAVAILABLE: 'MFA_ENFORCEMENT_UNAVAILABLE',
  MFA_INVALID_CODE: 'MFA_INVALID_CODE',
  MFA_INVALID_CHALLENGE: 'MFA_INVALID_CHALLENGE',
  MFA_TOO_MANY_ATTEMPTS: 'MFA_TOO_MANY_ATTEMPTS',
  MFA_WRONG_SURFACE: 'MFA_WRONG_SURFACE',
  MFA_ALREADY_ENROLLED: 'MFA_ALREADY_ENROLLED',
  MFA_NO_PENDING_ENROLMENT: 'MFA_NO_PENDING_ENROLMENT',
  MFA_NO_ACTIVE_ENROLMENT: 'MFA_NO_ACTIVE_ENROLMENT',
  MFA_REAUTH_REQUIRED: 'MFA_REAUTH_REQUIRED',
  MFA_NOT_ENABLED: 'MFA_NOT_ENABLED',
  // Issue #194 — unlinking a federated identity that is the account's only
  // credential is refused: an account created by a social sign-in holds a
  // random password nobody knows, so the link is the way back in.
  MFA_SOCIAL_LAST_CREDENTIAL: 'MFA_SOCIAL_LAST_CREDENTIAL',
  /**
   * Issue #935 — removing the account's last second factor is refused while
   * a requirement is in force: `mfa.admin.totp_enforced` or a role's
   * `requiresTwoFactor` for an administrator, `mfa.storefront.totp_enforced`
   * at the request's sales channel or the organization's policy for a
   * customer. Raised by the self-service `POST …/mfa/disable`.
   */
  MFA_LAST_FACTOR_REQUIRED: 'MFA_LAST_FACTOR_REQUIRED',
  /**
   * Issue #1279 — the one answer of `POST /api/v1/auth/customer/oauth/exchange`
   * for a hand-off code it will not redeem: unknown, expired, already used,
   * presented with another browser's binding or on another sales channel, or
   * withdrawn with the account's pending sign-ins.
   */
  MFA_FEDERATED_HANDOFF_INVALID: 'MFA_FEDERATED_HANDOFF_INVALID',
  /**
   * Issue #3912 — the one answer of `POST /api/v1/auth/impersonation/exchange`
   * for a support-session hand-off code it will not redeem: unknown, expired,
   * already used, presented on another sales channel's storefront, issued by an
   * administrator who no longer may impersonate, or for a session already ended.
   */
  IMPERSONATION_HANDOFF_INVALID: 'IMPERSONATION_HANDOFF_INVALID',
  /**
   * A customer asked to link a sign-in provider the account already has an
   * identity of (`POST /api/v1/account/mfa/social-links/:provider/link`): one
   * link per provider per account, so the existing one is removed first.
   */
  MFA_SOCIAL_PROVIDER_ALREADY_LINKED: 'MFA_SOCIAL_PROVIDER_ALREADY_LINKED',
  // Feature 055 — Custom Fields Layer.
  CUSTOM_FIELD_NOT_FOUND: 'CUSTOM_FIELD_NOT_FOUND',
  CUSTOM_FIELD_KEY_CONFLICT: 'CUSTOM_FIELD_KEY_CONFLICT',
  /**
   * `specs/193-admin-form-extensions/` D-300.56 — a new customer or order
   * definition may not be keyed `extensions`: the customer page sends its
   * declared form's slot values under that key beside the flat custom-field
   * bag, and the order custom-field body, the other flat bag, keeps it for the
   * same use (T137 (a)). `details.key`, `details.entityType`. Raised at
   * definition create only.
   */
  CUSTOM_FIELD_KEY_RESERVED: 'CUSTOM_FIELD_KEY_RESERVED',
  /**
   * `specs/193-admin-form-extensions/` D-300.56 — the customer page's
   * custom-field write was sent slot values while a stored customer definition
   * is keyed `extensions`: on that body the key means that field, so slot
   * values cannot be told apart from it and are refused. Retire the field to
   * use slots on the customer page.
   */
  CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN: 'CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN',
  CUSTOM_FIELD_DEFINITION_INVALID: 'CUSTOM_FIELD_DEFINITION_INVALID',
  CUSTOM_FIELD_VALUE_INVALID: 'CUSTOM_FIELD_VALUE_INVALID',
  // Feature 061 — the entity type's registry entry declares `managedBy`, so
  // definitions are mutated only through the owning host module's surface
  // (generic admin mutations refuse with 409 "host_managed").
  CUSTOM_FIELD_HOST_MANAGED: 'CUSTOM_FIELD_HOST_MANAGED',
  // Feature 157 — an admin list was asked to filter on a custom field it does
  // not offer as a list filter (the definition's list-filter option is off,
  // the definition is gone, or its entity type is not served).
  CUSTOM_FIELD_FILTER_UNAVAILABLE: 'CUSTOM_FIELD_FILTER_UNAVAILABLE',
  // Feature 157 — three 409 refusals of a definition change that used to share
  // `CUSTOM_FIELD_DEFINITION_INVALID` and an English message: an option records
  // still hold (`details.value`, `details.label`), a value type records hold
  // values under (`details.key`), and a customer-visible field over values a
  // deleted field left (`details.key`).
  CUSTOM_FIELD_OPTION_IN_USE: 'CUSTOM_FIELD_OPTION_IN_USE',
  CUSTOM_FIELD_VALUE_TYPE_LOCKED: 'CUSTOM_FIELD_VALUE_TYPE_LOCKED',
  CUSTOM_FIELD_STORED_VALUES_EXIST: 'CUSTOM_FIELD_STORED_VALUES_EXIST',
  // Feature 162 — turning on a definition's "carry value to" option for a
  // target that cannot take the values: no same-key field, another value type,
  // missing options, an internal value into a customer-visible field, a pair the
  // registry does not offer, or a target whose module is off (`details.code`).
  CUSTOM_FIELD_CARRY_INCOMPATIBLE: 'CUSTOM_FIELD_CARRY_INCOMPATIBLE',
  // `specs/193-admin-form-extensions/` WP-L1 — the operator form layout
  // (`operator-form-layout.md` §2), declared by `custom_fields`.
  /** 422 — an operator layout write sets what the field does not admit; `details: FormLayoutOverrideInvalidDetail[]`. Nothing was written. */
  FORM_LAYOUT_OVERRIDE_INVALID: 'FORM_LAYOUT_OVERRIDE_INVALID',
  /** 409 — a row changed since the screen read it (`version`); `details.keys` names them. Nothing was written. */
  FORM_LAYOUT_VERSION_CONFLICT: 'FORM_LAYOUT_VERSION_CONFLICT',
  /** 409 — `custom_fields.form_layout.undo` of an operation already reverted; nothing was recorded. */
  FORM_LAYOUT_OPERATION_ALREADY_REVERTED: 'FORM_LAYOUT_OPERATION_ALREADY_REVERTED',

  // Feature 058 — Credentials (reusable credential configurations).
  CREDENTIAL_NOT_FOUND: 'CREDENTIAL_NOT_FOUND',
  CREDENTIAL_CODE_TAKEN: 'CREDENTIAL_CODE_TAKEN',
  CREDENTIAL_TYPE_UNKNOWN: 'CREDENTIAL_TYPE_UNKNOWN',
  CREDENTIAL_VALIDATION_FAILED: 'CREDENTIAL_VALIDATION_FAILED',
  /**
   * An update changed where a credential record's secrets are sent without
   * re-entering them; stored secrets are not carried over to a new endpoint.
   */
  CREDENTIAL_SECRET_REENTRY_REQUIRED: 'CREDENTIAL_SECRET_REENTRY_REQUIRED',
  CREDENTIAL_IN_USE: 'CREDENTIAL_IN_USE',
  CREDENTIAL_TYPE_IMMUTABLE: 'CREDENTIAL_TYPE_IMMUTABLE',

  // Feature 059 — KSeF. Its seven `KSEF_*` codes left with the `ksef` module
  // (feature 134, T069), which declares them itself as `ksefErrorCodes`.

  // Product Feed module (feature 067). The module's own operator-facing reason
  // strings live in `PRODUCT_FEED_ERROR_CODES` (product-feeds.ts) and travel in
  // the envelope's `details.reason`; these are the transport-level codes.
  PRODUCT_FEED_DISABLED: 'PRODUCT_FEED_DISABLED',
  PRODUCT_FEED_TEMPLATE_UNBOUND: 'PRODUCT_FEED_TEMPLATE_UNBOUND',
  /**
   * A template write refused on a state the operator can see and act on: it is
   * a system template, it is still used by a feed, or its name is taken.
   * `details.reason` carries which one, from `PRODUCT_FEED_ERROR_CODES`.
   */
  PRODUCT_FEED_TEMPLATE_CONFLICT: 'PRODUCT_FEED_TEMPLATE_CONFLICT',
  /**
   * The write is understood, allowed and refused only until the operator has
   * seen its consequence — removing a field the provider's shipped template
   * marks required (FR-074). It is deliberately neither a validation failure
   * (the request is valid) nor a hard block (re-sending with
   * `?acknowledgeWarnings=true` performs it); `details.warnings` carries what
   * the operator has to be told first.
   */
  PRODUCT_FEED_CONFIRMATION_REQUIRED: 'PRODUCT_FEED_CONFIRMATION_REQUIRED',
  /**
   * A taxonomy revision write refused on a state the operator can see and act
   * on: the mechanism is switched off, a check for that provider is already
   * running, the impact figure they acknowledged no longer matches, or the
   * revision is already the one in force. `details.reason` carries which one,
   * from `PRODUCT_FEED_ERROR_CODES` (feature 067, FR-087, FR-095, FR-096).
   */
  PRODUCT_FEED_TAXONOMY_CONFLICT: 'PRODUCT_FEED_TAXONOMY_CONFLICT',
  // The feed form's state refusals (issue #631, #86). Raised as
  // `VALIDATION_FAILED` with an English `field: message` literal until then.
  // Unlike the five above, `product_feeds` declares these itself, and each
  // keeps `details.field` so the form can place the sentence.
  /**
   * 400 — the language exists on the installation but is switched off
   * (`details.field`, `languageCode`).
   */
  PRODUCT_FEED_LANGUAGE_INACTIVE: 'PRODUCT_FEED_LANGUAGE_INACTIVE',
  /**
   * 400 — the feed's sales channel does not offer the currency
   * (`details.field`, `currencyCode`, `salesChannelId`, `allowed` as a
   * comma-joined string).
   */
  PRODUCT_FEED_CURRENCY_NOT_OFFERED: 'PRODUCT_FEED_CURRENCY_NOT_OFFERED',
  /** 400 — another feed already uses the slug (`details.field`, `slug`). */
  PRODUCT_FEED_SLUG_TAKEN: 'PRODUCT_FEED_SLUG_TAKEN',
  /** 422 — `product_feeds.taxonomy_fetch_cron` was given a value that is not a 5-field cron expression. */
  PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID: 'PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID',
  /**
   * 400 — a feed's schedule can never run (issue #3271): a field out of range,
   * a step below 1, a reversed range, a day no chosen month has, or not five
   * numeric fields. `details.field` is `schedule.cron`, `details.code` the
   * `CronExpressionProblemCode` naming what is wrong, `details.cronField`
   * the cron field it is in.
   */
  PRODUCT_FEED_SCHEDULE_INVALID: 'PRODUCT_FEED_SCHEDULE_INVALID',
  /**
   * 400 — a selection condition's values do not fit its operator (issue #3808): `details.code` is
   * the `RuleValueProblemCode`, `details.ruleField` and `details.op` name the condition.
   */
  PRODUCT_FEED_RULE_VALUES_INVALID: 'PRODUCT_FEED_RULE_VALUES_INVALID',

  /**
   * A price binding named a price list that does not exist. Named after the
   * resource rather than the module (admin-api.md § Price bindings): the caller
   * supplied a `priceListId`, and a bare `NOT_FOUND` on a request carrying three
   * identifiers says nothing about which one was wrong.
   */
  PRICE_LIST_NOT_FOUND: 'PRICE_LIST_NOT_FOUND',
  /** Feature 160 — a channel of a price book's set does not offer the book's currency (FR-003). */
  PRICE_BOOK_CHANNEL_CURRENCY: 'PRICE_BOOK_CHANNEL_CURRENCY',
  /** Feature 160 — an audience set names members of another kind, or that do not exist (FR-002, A4). */
  PRICE_BOOK_AUDIENCE_KIND: 'PRICE_BOOK_AUDIENCE_KIND',
  /** Feature 160 — the currency, or the audience kind of a book once active, may not change (FR-004). */
  PRICE_BOOK_IMMUTABLE_FIELD: 'PRICE_BOOK_IMMUTABLE_FIELD',
  /** Feature 160 — the book would apply nowhere or to no one, so it cannot be activated. */
  PRICE_BOOK_NOT_APPLICABLE: 'PRICE_BOOK_NOT_APPLICABLE',
  /** Feature 160 — two rows of one selection overlap in their quantity windows (FR-006); `details.errors` names them. */
  PRICE_BOOK_ROW_OVERLAP: 'PRICE_BOOK_ROW_OVERLAP',
  /** Feature 160 — rows break a shape rule (FR-005–FR-009); `details.errors` names every failing row. */
  PRICE_BOOK_ROW_SHAPE: 'PRICE_BOOK_ROW_SHAPE',
  /** Feature 160 — a row names a product, variant, category or attribute value that does not exist or cannot select prices. */
  PRICE_BOOK_ROW_TARGET: 'PRICE_BOOK_ROW_TARGET',
  /** Feature 160 — the book would hold more rows than its limit. */
  PRICE_BOOK_ROW_LIMIT: 'PRICE_BOOK_ROW_LIMIT',
  /** Feature 160 — the book changed since the version the write was made against; `details.currentVersion`. */
  PRICE_BOOK_STALE: 'PRICE_BOOK_STALE',
  /** Issue #1028 — a base book's rows are base prices, written through `priceBookWritePort` or the base-price API. */
  PRICE_BOOK_BASE_BOOK: 'PRICE_BOOK_BASE_BOOK',
  /** Issue #1028 — an expired book prices nothing and takes no row write from another module. */
  PRICE_BOOK_EXPIRED: 'PRICE_BOOK_EXPIRED',
  // Two `price_lists` refusals raised as `VALIDATION_FAILED` until issue #636
  // (#86). Declared by the `price_lists` manifest.
  /**
   * 400 — a variant's percentage or amount adjustment would lose the product's own
   * base price in that currency (`details.productId`, `currency`, `issues`).
   */
  PRICE_BOOK_BASE_PRICE_REQUIRED: 'PRICE_BOOK_BASE_PRICE_REQUIRED',
  /** 400 — a base book is channel-independent and takes no channel set (`details.priceBookId`, `currency`). */
  PRICE_BOOK_BASE_HAS_NO_CHANNELS: 'PRICE_BOOK_BASE_HAS_NO_CHANNELS',
  /** A saved view of the price-book list named as one its owner already has, case-insensitively (#408). */
  PRICE_BOOK_SAVED_VIEW_NAME_TAKEN: 'PRICE_BOOK_SAVED_VIEW_NAME_TAKEN',
  /** Feature 160 — the precedence is read-only until the change flow ships (FR-023). */
  PRECEDENCE_CHANGE_UNAVAILABLE: 'PRECEDENCE_CHANGE_UNAVAILABLE',

  // Shared PIM connector layer (feature 089).
  /** Another PIM connector is operator-active; activation refused (FR-003). */
  PIM_CONNECTOR_ALREADY_ACTIVE: 'PIM_CONNECTOR_ALREADY_ACTIVE',

  // Invoice ledger + Infakt (feature 119).
  /** Another invoice-ledger vendor is operator-active; activation refused. */
  INVOICE_LEDGER_VENDOR_ALREADY_ACTIVE: 'INVOICE_LEDGER_VENDOR_ALREADY_ACTIVE',
  /** Required Infakt (or vendor) credentials are missing for this delivery. */
  INVOICE_LEDGER_CREDENTIALS_MISSING: 'INVOICE_LEDGER_CREDENTIALS_MISSING',
  /** Delivery is succeeded or otherwise not eligible for operator retry. */
  INVOICE_LEDGER_DELIVERY_NOT_RETRYABLE: 'INVOICE_LEDGER_DELIVERY_NOT_RETRYABLE',
  /**
   * 400 — a routing write changes the stored numbering mode without
   * `confirm: true` (`details.field: 'confirm'`, `from`, `to`). Raised as
   * `VALIDATION_FAILED` until issue #644 (#86).
   */
  INVOICE_LEDGER_NUMBERING_CHANGE_UNCONFIRMED: 'INVOICE_LEDGER_NUMBERING_CHANGE_UNCONFIRMED',
  // `INFAKT_CONNECTION_FAILED` and `INFAKT_WEBHOOK_UNAUTHORIZED` left with the
  // `infakt` module (feature 134, T069), which declares them as `infaktErrorCodes`.

  // Delivery methods — a method shipments were created against (issue #632, #86).
  // Raised as `VALIDATION_FAILED` with an English sentence until then. The
  // `details.code` token names the write that was refused: `delete` or
  // `change_adapter`.
  /**
   * 409 — shipments reference the method, so it cannot be deleted or rebound to
   * another adapter (`details.deliveryMethodId`, `deliveryMethodCode`,
   * `shipmentCount`; `adapter` for `change_adapter`).
   */
  DELIVERY_METHOD_IN_USE: 'DELIVERY_METHOD_IN_USE',
  /**
   * 409 — the `shipments` module is off, so nobody can count the shipments that
   * may reference the method, and the delete or the adapter change is refused
   * (`details.deliveryMethodId`, `module`).
   */
  DELIVERY_METHOD_USAGE_UNKNOWN: 'DELIVERY_METHOD_USAGE_UNKNOWN',

  // Shared ERP connector layer (feature 119).
  /** Another ERP connector is operator-active; activation refused (FR-006). */
  ERP_CONNECTOR_ALREADY_ACTIVE: 'ERP_CONNECTOR_ALREADY_ACTIVE',

  // Payments — the buyer's retry refusals (!1159). Three codes and not one,
  // because the money term and the lifecycle term are orthogonal rather than
  // alternative: an order can be unpaid and cancelled, or paid and open, so
  // neither implies the other and a cancelled-but-unpaid buyer told "there is
  // nothing to pay" is told something false.
  /** The order owes nothing — already paid, deferred to credit, or refunded. */
  PAYMENT_NOT_DUE: 'PAYMENT_NOT_DUE',
  /** The order's lifecycle is over, so no payment can be started against it. */
  PAYMENT_ORDER_CLOSED: 'PAYMENT_ORDER_CLOSED',
  /** Issue #3757 — settled returns lowered what is left to pay, and a new attempt would take the full total. */
  PAYMENT_AMOUNT_LOWERED: 'PAYMENT_AMOUNT_LOWERED',
  /** Issue #3886 — what is left to pay changed while the payment was being started; nothing was. */
  PAYMENT_AMOUNT_CHANGED: 'PAYMENT_AMOUNT_CHANGED',
  /**
   * The money is still owed and the order is open; the shop cannot start a
   * session because the method it was placed with is gone. Named for the
   * adapter and not the method, because `PAYMENT_METHOD_*` is the family
   * `payment_methods` would reach for and D-182 routes a contested code to
   * neither claimant.
   */
  PAYMENT_ADAPTER_UNAVAILABLE: 'PAYMENT_ADAPTER_UNAVAILABLE',
  // Payments — the payment's own state refuses an admin retry or the
  // `receive_payment` ingress (issue #630, #86). Raised as `VALIDATION_FAILED`
  // with an English literal until then.
  /**
   * 409 — the payment is already paid: a retry (token `retry`) or the ingress
   * marking it failed (token `mark_failed`); `details.orderId`, `paymentId`, `status`.
   */
  PAYMENT_ALREADY_PAID: 'PAYMENT_ALREADY_PAID',
  /** 409 — the attempt already has a result, so an operator cannot close it (issue #3807; `details.orderId`, `paymentId`, `status`). */
  PAYMENT_ATTEMPT_ENDED: 'PAYMENT_ATTEMPT_ENDED',
  /** 409 — the attempt is of a method without a gateway, so there is nothing to close (issue #3807; `details.orderId`, `paymentId`). */
  PAYMENT_ATTEMPT_NOT_AT_GATEWAY: 'PAYMENT_ATTEMPT_NOT_AT_GATEWAY',
  /** 409 — the payment was refunded, so it cannot be retried (`details.orderId`, `paymentId`, `status`). */
  PAYMENT_REFUNDED: 'PAYMENT_REFUNDED',
  /** 409 — the order is settled out of band, so there is nothing to retry (`details.orderId`, `paymentId`). */
  PAYMENT_SETTLED_OUT_OF_BAND: 'PAYMENT_SETTLED_OUT_OF_BAND',
  /**
   * 422 — a gateway refund above what the paid payment can still refund, refused
   * before the gateway is called (issue #1630; `details.requested`, `maximum`, `currency`).
   */
  PAYMENT_REFUND_EXCEEDS_REMAINING: 'PAYMENT_REFUND_EXCEEDS_REMAINING',
  /**
   * 422 — a gateway refund whose idempotency key was already used for another
   * amount (issue #1630; `details.requested`, `recorded`, `currency`).
   */
  PAYMENT_REFUND_AMOUNT_CHANGED: 'PAYMENT_REFUND_AMOUNT_CHANGED',
  /**
   * 409 — a refund to check was reported again after the person saw it, so it is not marked as
   * checked (issue #4036; `details.seen`, `current`: the two counts).
   */
  PAYMENT_REFUND_REPORTED_AGAIN: 'PAYMENT_REFUND_REPORTED_AGAIN',

  // Payment methods — a method payments reference (issue #635, #86). Raised as
  // `VALIDATION_FAILED` with an English sentence until then; issue #632 gives
  // the delivery-method guard the same pair.
  /**
   * 409 — payments reference the method, so it cannot be deleted
   * (`details.paymentMethodId`, `paymentMethodCode`, `paymentCount`).
   */
  PAYMENT_METHOD_IN_USE: 'PAYMENT_METHOD_IN_USE',
  /**
   * 409 — the `payments` module is off, so nobody can count the payments that
   * may reference the method, and the delete is refused
   * (`details.paymentMethodId`, `module`).
   */
  PAYMENT_METHOD_USAGE_UNKNOWN: 'PAYMENT_METHOD_USAGE_UNKNOWN',
  /**
   * 503 — issue #3976. The order statuses a payment or delivery method may name
   * cannot be read, because `orders` does not answer: the status list
   * (`GET /api/v1/admin/order-statuses`) is refused, and so is a method save
   * that changes a status (`details.code` `change_status`, `details.field`).
   * A save keeping every stored status passes.
   */
  ORDER_STATUSES_UNAVAILABLE: 'ORDER_STATUSES_UNAVAILABLE',

  // CRM — Sales Opportunities (`specs/143-crm-sales-opportunities/`,
  // `contracts/admin-api.md` §13). Each is declared by the `crm` module's
  // manifest and joins this block in the change that adds its first raise site.
  /** The Opportunity does not exist, or belongs to an Organization the caller may not see. */
  CRM_OPPORTUNITY_NOT_FOUND: 'CRM_OPPORTUNITY_NOT_FOUND',
  /** The workflow has no transition between the two statuses. */
  CRM_INVALID_TRANSITION: 'CRM_INVALID_TRANSITION',
  /** A registered guard refused the transition; the message is the guard's own sentence. */
  CRM_TRANSITION_VETOED: 'CRM_TRANSITION_VETOED',
  /** The Opportunity changed status while the transition was being applied. */
  CRM_TRANSITION_CONFLICT: 'CRM_TRANSITION_CONFLICT',
  /** The document to link does not exist, or is outside the caller's scope. */
  CRM_DOCUMENT_NOT_FOUND: 'CRM_DOCUMENT_NOT_FOUND',
  /** The document already belongs to an Opportunity. */
  CRM_DOCUMENT_ALREADY_LINKED: 'CRM_DOCUMENT_ALREADY_LINKED',
  /** The document belongs to another Organization than the Opportunity. */
  CRM_LINK_ORGANIZATION_MISMATCH: 'CRM_LINK_ORGANIZATION_MISMATCH',
  CRM_STATUS_CODE_TAKEN: 'CRM_STATUS_CODE_TAKEN',
  /** Opportunities are in the status, so it cannot be deleted or change what it means. */
  CRM_STATUS_IN_USE: 'CRM_STATUS_IN_USE',
  /** The workflow needs an initial status; move the flag before removing it. */
  CRM_STATUS_INITIAL_REQUIRED: 'CRM_STATUS_INITIAL_REQUIRED',
  /** The change would break a structural rule of the workflow; `details.rule` names it. */
  CRM_WORKFLOW_INVALID: 'CRM_WORKFLOW_INVALID',
  /** The assignee named is not an active administrator of this platform. */
  CRM_ASSIGNEE_INVALID: 'CRM_ASSIGNEE_INVALID',
  /** The uploaded file is larger than an Opportunity attachment may be. */
  CRM_ATTACHMENT_TOO_LARGE: 'CRM_ATTACHMENT_TOO_LARGE',
  /**
   * 422 — an attachment must be a private file of the library (`details.assetId`, `visibility`).
   * `VALIDATION_FAILED` until issue #639 (#86); the twin of `projects`'
   * `PROJECT_ATTACHMENT_NOT_PRIVATE` (issue #634).
   */
  CRM_ATTACHMENT_NOT_PRIVATE: 'CRM_ATTACHMENT_NOT_PRIVATE',
  /** Another CRM tag already has this name, whatever its case. */
  CRM_TAG_NAME_TAKEN: 'CRM_TAG_NAME_TAKEN',
  /** A saved Opportunities view name its owner already uses, case-insensitively (#1734). */
  CRM_SAVED_VIEW_NAME_TAKEN: 'CRM_SAVED_VIEW_NAME_TAKEN',
  /** A message on an Opportunity cannot be edited or deleted once sent. */
  CRM_MESSAGE_IMMUTABLE: 'CRM_MESSAGE_IMMUTABLE',
  /**
   * 409 — `specs/209-quote-led-crm/`: quote-led mode is off, or `quote_requests` is absent
   * (`details.reason = 'quote_requests_absent'`), so the quote trigger mapping is not offered.
   */
  CRM_QUOTE_LED_OFF: 'CRM_QUOTE_LED_OFF',
  /**
   * 409 — `specs/209-quote-led-crm/` research R-10: quote-led mode manages this; `details.code`
   * names the act (`create`, `link`, `owner`, `value`, `managed_field`, `closing_stage`, `shared_stage`,
   * `delete`).
   */
  CRM_QUOTE_LED_MANAGED: 'CRM_QUOTE_LED_MANAGED',
  /** 409 — the stage is the target of a quote trigger mapping; unmap it first (`details.triggerCodes`). */
  CRM_STATUS_IN_TRIGGER_MAPPING: 'CRM_STATUS_IN_TRIGGER_MAPPING',

  // Tasks (`specs/163-projects-and-tasks/`, `contracts/admin-api.md` §1) — the
  // spellings of `TASKS_ERROR_CODES`. Each is declared by the `tasks` module's
  // manifest and joins this block in the change that adds its first raise site.
  /** No such Task, or one whose context the caller may not see — indistinguishable. */
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  /** The context's type is not registered by a present module, or the caller may not see the id. */
  TASK_CONTEXT_INVALID: 'TASK_CONTEXT_INVALID',
  /** The assignee is not an active administrator. */
  TASK_ASSIGNEE_INVALID: 'TASK_ASSIGNEE_INVALID',
  /** A status code that is not in the Task workflow (`specs/165-task-management/` R-1). */
  TASK_STATUS_UNKNOWN: 'TASK_STATUS_UNKNOWN',
  /** A Task status move the workflow does not permit; carries `allowedTargets`. */
  TASK_TRANSITION_FORBIDDEN: 'TASK_TRANSITION_FORBIDDEN',
  /** The Task left the status the caller saw before the move. */
  TASK_TRANSITION_CONFLICT: 'TASK_TRANSITION_CONFLICT',
  /** A Task workflow or priority-list change that breaks a rule; carries `rule` (`specs/165-task-management/` FR-013, FR-016, FR-024). */
  TASK_WORKFLOW_INVALID: 'TASK_WORKFLOW_INVALID',
  /** A Task status or priority removal that would move more Tasks than one Command moves (R-1, R-9). */
  TASK_STATUS_IN_USE_TOO_MANY: 'TASK_STATUS_IN_USE_TOO_MANY',
  /** A change to someone else's private Task by a holder of `tasks:see_private` (R-3). */
  TASK_PRIVATE_READ_ONLY: 'TASK_PRIVATE_READ_ONLY',
  /** A private Task given an assignee other than its Creator (R-3, FR-038). */
  TASK_PRIVATE_ASSIGNEE: 'TASK_PRIVATE_ASSIGNEE',
  /** Publishing a Task that is no longer a draft: publishing is one-way (R-3, FR-037). */
  TASK_ALREADY_PUBLISHED: 'TASK_ALREADY_PUBLISHED',
  /** A Task priority code that is not configured (R-9). */
  TASK_PRIORITY_UNKNOWN: 'TASK_PRIORITY_UNKNOWN',
  /** A Task tag id that does not exist (R-10). */
  TASK_TAG_UNKNOWN: 'TASK_TAG_UNKNOWN',
  /** A Task tag name already taken, case-insensitively (R-10). */
  TASK_TAG_NAME_TAKEN: 'TASK_TAG_NAME_TAKEN',
  /**
   * A Task attachment refused: too large, or a document a browser would run (R-7) — or, since
   * issue #642, a library file that is not private (422, refusal token `not_private`,
   * `details.assetId`, `visibility`).
   */
  TASK_ATTACHMENT_REFUSED: 'TASK_ATTACHMENT_REFUSED',
  /** A saved Tasks list view name its owner already uses, case-insensitively (R-13). */
  TASK_VIEW_NAME_TAKEN: 'TASK_VIEW_NAME_TAKEN',
  /** A Task parent that would close a cycle — the Task itself or one of its descendants (R-15). */
  TASK_PARENT_CYCLE: 'TASK_PARENT_CYCLE',
  /** A Task parent that would nest sub-tasks deeper than `TASK_HIERARCHY_DEPTH_MAX` levels (R-15). */
  TASK_HIERARCHY_TOO_DEEP: 'TASK_HIERARCHY_TOO_DEEP',
  /** A record a Task cannot be linked to: its owner absent, no read permission for it, or not found (R-16). */
  TASK_LINK_INVALID: 'TASK_LINK_INVALID',
  /** A Task reminder that cannot be set: a recipient not the caller or an assignee, too many, or no due moment (R-17). */
  TASK_REMINDER_INVALID: 'TASK_REMINDER_INVALID',

  // Projects (`specs/163-projects-and-tasks/`, `contracts/admin-api.md` §2) —
  // the spellings of `PROJECTS_ERROR_CODES`. Each is declared by the `projects`
  // module's manifest and joins this block in the change that adds its first
  // raise site.
  /** No such Project, or one out of the caller's reach or visibility — indistinguishable. */
  PROJECT_NOT_FOUND: 'PROJECT_NOT_FOUND',
  /** A Project with linked records cannot be deleted; unlink them first. */
  PROJECT_HAS_LINKS: 'PROJECT_HAS_LINKS',
  /** A saved Projects list view name its owner already uses, case-insensitively (#1734). */
  PROJECT_SAVED_VIEW_NAME_TAKEN: 'PROJECT_SAVED_VIEW_NAME_TAKEN',
  /**
   * `specs/192-organization-merge/` US6 (OQ-6) — a write names a Project merged
   * into another one; `details.survivorId`, `details.mergeId`. Refused, never
   * redirected.
   */
  PROJECT_MERGED: 'PROJECT_MERGED',
  /**
   * `specs/192-organization-merge/` FR-090 — a Project merge start that does
   * not confirm every Organization the survivor gains from the duplicate;
   * `details.organizationIds` (422).
   */
  PROJECT_MERGE_ORGANIZATION_ACCESS_UNCONFIRMED: 'PROJECT_MERGE_ORGANIZATION_ACCESS_UNCONFIRMED',
  /** An Organization outside the caller's reach, or one that does not exist — indistinguishable. */
  PROJECT_ORGANIZATION_OUT_OF_SCOPE: 'PROJECT_ORGANIZATION_OUT_OF_SCOPE',
  /** The Stage the Project is in cannot be deleted. */
  PROJECT_STAGE_CURRENT: 'PROJECT_STAGE_CURRENT',
  /** A Project's only Stage cannot be deleted. */
  PROJECT_STAGE_LAST: 'PROJECT_STAGE_LAST',
  /** The Project's workflow has no such move, or the Project is not in a state to make it. */
  PROJECT_MOVE_NOT_PERMITTED: 'PROJECT_MOVE_NOT_PERMITTED',
  /** The version sent is stale: the Project changed since it was read. */
  PROJECT_CHANGED: 'PROJECT_CHANGED',
  /** A registered Stage guard refused; `details.reason` is its sentence. */
  PROJECT_GUARD_REFUSED: 'PROJECT_GUARD_REFUSED',
  /** Completing the Project is not permitted from its current Stage. */
  PROJECT_COMPLETION_NOT_PERMITTED: 'PROJECT_COMPLETION_NOT_PERMITTED',
  /** The loss reason is unknown or archived. */
  PROJECT_LOSS_REASON_INVALID: 'PROJECT_LOSS_REASON_INVALID',
  /** A Member or listed person is not an active administrator, or a Role is unknown. */
  PROJECT_MEMBER_INVALID: 'PROJECT_MEMBER_INVALID',
  /** The Organization role is unknown, or archived and not already held by that Organization on that Project. */
  PROJECT_ORGANIZATION_ROLE_INVALID: 'PROJECT_ORGANIZATION_ROLE_INVALID',
  /** A Stage that holds Tasks cannot be deleted. */
  PROJECT_STAGE_HAS_TASKS: 'PROJECT_STAGE_HAS_TASKS',
  /** The Stage's completion gate is closed; `details.openTaskCount` counts the open Tasks, `details.openTasks` names them to a reader of Tasks. */
  PROJECT_STAGE_GATE_OPEN_TASKS: 'PROJECT_STAGE_GATE_OPEN_TASKS',
  /** Creating a Stage's Tasks again was asked of a Stage whose last entry did not fail to create them. */
  PROJECT_STAGE_TASKS_NOT_RETRYABLE: 'PROJECT_STAGE_TASKS_NOT_RETRYABLE',
  /** The Template is unknown, or archived when a Project is created from it. */
  PROJECT_TEMPLATE_NOT_FOUND: 'PROJECT_TEMPLATE_NOT_FOUND',
  /** No Project Role or loss reason with that id. */
  PROJECT_DICTIONARY_ENTRY_NOT_FOUND: 'PROJECT_DICTIONARY_ENTRY_NOT_FOUND',
  /** A seeded Project Role or loss reason is renamable and archivable, never deleted. */
  PROJECT_DICTIONARY_ENTRY_SYSTEM: 'PROJECT_DICTIONARY_ENTRY_SYSTEM',
  /** A Project or a Template uses the Project Role or loss reason, so it is archived rather than deleted. */
  PROJECT_DICTIONARY_ENTRY_IN_USE: 'PROJECT_DICTIONARY_ENTRY_IN_USE',
  /** Another Project Role (or loss reason) already has this default name, whatever its case. */
  PROJECT_DICTIONARY_NAME_TAKEN: 'PROJECT_DICTIONARY_NAME_TAKEN',
  /** A record of the Organization being removed is linked to the Project; unlink it first. */
  PROJECT_ORGANIZATION_IN_USE: 'PROJECT_ORGANIZATION_IN_USE',
  /** The record to link does not exist, or is out of the caller's reach — indistinguishable. */
  PROJECT_RECORD_NOT_FOUND: 'PROJECT_RECORD_NOT_FOUND',
  /** The record already belongs to a Project; `details.project` names it only to a caller who may see it. */
  PROJECT_RECORD_ALREADY_LINKED: 'PROJECT_RECORD_ALREADY_LINKED',
  /** The record belongs to an Organization the Project does not have. */
  PROJECT_LINK_ORGANIZATION_MISMATCH: 'PROJECT_LINK_ORGANIZATION_MISMATCH',
  /** Only a note's author edits or deletes it — whatever else the caller holds. */
  PROJECT_NOTE_NOT_AUTHOR: 'PROJECT_NOTE_NOT_AUTHOR',
  /** A message of a Project is never edited or deleted, by anybody. */
  PROJECT_MESSAGE_IMMUTABLE: 'PROJECT_MESSAGE_IMMUTABLE',
  /** The uploaded file is larger than an attachment of a Project may be; `details.maxMb` names the limit. */
  PROJECT_ATTACHMENT_TOO_LARGE: 'PROJECT_ATTACHMENT_TOO_LARGE',
  // Three state refusals raised as `VALIDATION_FAILED` with an English literal
  // until issue #634 (#86).
  /** 422 — the Project already has the most Stages it may have (`details.projectId`, `maximum`). */
  PROJECT_STAGE_LIMIT: 'PROJECT_STAGE_LIMIT',
  /**
   * 422 — an attachment must be a private file of the library (`details.assetId`, `visibility`).
   * `crm`'s twin is to be `CRM_ATTACHMENT_NOT_PRIVATE` (issue #639).
   */
  PROJECT_ATTACHMENT_NOT_PRIVATE: 'PROJECT_ATTACHMENT_NOT_PRIVATE',
  /** 422 — an archived Role is not added to a Template that does not hold it (`details.roleId`). */
  PROJECT_TEMPLATE_ROLE_ARCHIVED: 'PROJECT_TEMPLATE_ROLE_ARCHIVED',

  // SEO — search engine robots (`specs/144-seo-search-engine-robots/`, FR-006).
  // Declared by the `seo` module's manifest.
  /**
   * The custom `robots.txt` instructions or additional `llms.txt` content being
   * saved is larger than `CRAWLER_TEXT_MAX_BYTES`; `details.maxBytes` names the limit.
   */
  SEO_CRAWLER_TEXT_TOO_LARGE: 'SEO_CRAWLER_TEXT_TOO_LARGE',
  /**
   * 422 — a canonical override cannot be saved (`specs/220-page-robots-canonical/`
   * `contracts/directives-api.md` §2); `details.reason` (`seoCanonicalInvalidDetailsSchema`) says why.
   */
  SEO_CANONICAL_INVALID: 'SEO_CANONICAL_INVALID',
  /** The sales channel's sitemap was never built; a build has been asked for (spec 217). */
  SITEMAP_NOT_BUILT: 'SITEMAP_NOT_BUILT',
  /** The sales channel lists no sitemap (`details.advertised` says why), so a rebuild would build nothing (spec 217). */
  SITEMAP_NOT_ADVERTISED: 'SITEMAP_NOT_ADVERTISED',
  /** 409 — the SEO sheet import was already undone, or is no longer among the 20 most recent (spec 216, FR-032). */
  SEO_META_IMPORT_NOT_REVERTIBLE: 'SEO_META_IMPORT_NOT_REVERTIBLE',

  // Document templates (`specs/152-compare-pdf-template/`,
  // `contracts/document-templates-api.md` § Errors). Declared by the
  // `document_templates` module's manifest.
  /** No template with that id, or its document type is not available (indistinguishable, FR-051). */
  DOCUMENT_TEMPLATE_NOT_FOUND: 'DOCUMENT_TEMPLATE_NOT_FOUND',
  /** The document type is not registered by a present module. */
  DOCUMENT_TYPE_NOT_AVAILABLE: 'DOCUMENT_TYPE_NOT_AVAILABLE',
  /** A layout breaks a limit or offers a block the type does not; `details` names which. */
  DOCUMENT_TEMPLATE_INVALID: 'DOCUMENT_TEMPLATE_INVALID',
  /** Deleting the default template of a scope needs explicit confirmation (FR-007). */
  DOCUMENT_TEMPLATE_IS_DEFAULT: 'DOCUMENT_TEMPLATE_IS_DEFAULT',
  /** A template was named for a document whose type, channel or selection rule forbids it (FR-038). */
  DOCUMENT_TEMPLATE_NOT_SELECTABLE: 'DOCUMENT_TEMPLATE_NOT_SELECTABLE',
  /** Producing the document failed. */
  DOCUMENT_RENDER_FAILED: 'DOCUMENT_RENDER_FAILED',

  // Admin feedback (issue #379) — declared in the `admin_feedback` module's
  // manifest; the same spellings as `ADMIN_FEEDBACK_ERROR_CODES`.
  /** The relay address is empty or not an http(s) URL: sending is switched off. */
  ADMIN_FEEDBACK_NOT_CONFIGURED: 'ADMIN_FEEDBACK_NOT_CONFIGURED',
  /** The relay could not be reached in time, refused the message, or redirected. */
  ADMIN_FEEDBACK_DELIVERY_FAILED: 'ADMIN_FEEDBACK_DELIVERY_FAILED',

  // Product visibility rules (`specs/202-product-visibility-rules/`, events-and-errors.md §2) —
  // the spellings of `PRODUCT_VISIBILITY_ERROR_CODES`, each declared by the
  // `product_visibility_rules` manifest and joining this block with its first raise site.
  /** Deleting a visibility category a role is mapped to; `details[].issue` names each role id (FR-013). */
  VISIBILITY_CATEGORY_IN_USE: 'VISIBILITY_CATEGORY_IN_USE',
  /** Mapping `platform_admin` or a role holding a self-lifting permission (FR-022, FR-026). */
  ROLE_NOT_MAPPABLE: 'ROLE_NOT_MAPPABLE',
  /** A designated book that is missing, not regular / for everyone / of the currency, or not on the channel (RQ-1 A). */
  DESIGNATION_INVALID: 'DESIGNATION_INVALID',
  /** Deleting a product rule that governs a sales channel. */
  PRODUCT_RULE_ATTACHED: 'PRODUCT_RULE_ATTACHED',
  /** A definition change of an attached product rule without a preview (FR-053). */
  WEBSITE_RULE_PREVIEW_REQUIRED: 'WEBSITE_RULE_PREVIEW_REQUIRED',
  /** The per-administrator preview cap or the preview snapshot cap is reached (TM-11). */
  WEBSITE_RULE_PREVIEW_LIMIT: 'WEBSITE_RULE_PREVIEW_LIMIT',
  /** A preview that expired, is not ready, or whose rule moved since (FR-053). */
  WEBSITE_RULE_PREVIEW_STALE: 'WEBSITE_RULE_PREVIEW_STALE',
  /** A second product rule on a sales channel (FR-051). */
  CHANNEL_ALREADY_GOVERNED: 'CHANNEL_ALREADY_GOVERNED',
  /**
   * 422 — an order or quote line (product or variant) outside a restricted administrator's
   * visibility category (FR-037, FR-039, FR-041); `details` is `[{ path: 'items.<i>' }]` only (TM-15).
   * Raised only by `adminProductVisibilityPort.assertLinesInCategory` (research R-23).
   */
  PRODUCT_NOT_IN_VISIBILITY_CATEGORY: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY',

  // URL redirects (`specs/213-url-redirects/contracts/admin-api.md` §5) — declared by the
  // `url_redirects` module's manifest, with a sentence in its `i18n/{en,pl}.json` `errors.*`.
  /**
   * 404 — no redirect rule with this id (a malformed id answers the same). Not
   * `URL_REDIRECT_NOT_FOUND`, which `catalog` owns for a product's former key (feature 163).
   */
  URL_REDIRECT_RULE_NOT_FOUND: 'URL_REDIRECT_RULE_NOT_FOUND',
  /** 422 — the source is empty, `/`, not a path, too long, holds `.`/`..` segments or invalid encoding. */
  URL_REDIRECT_SOURCE_INVALID: 'URL_REDIRECT_SOURCE_INVALID',
  /** 422 — the source is a technical address or a reserved storefront area (`details.segment`). */
  URL_REDIRECT_SOURCE_PROTECTED: 'URL_REDIRECT_SOURCE_PROTECTED',
  /** 409 — another rule has the same channel, language, match type and normalised source (`details.ruleId`). */
  URL_REDIRECT_SOURCE_TAKEN: 'URL_REDIRECT_SOURCE_TAKEN',
  /** 422 — the source looks like a regular expression (`details.token`); patterns use `*` and `**` (ruling OQ-2). */
  URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED',
  /** 422 — a wildcard in the wrong place, more than eight wildcards, or no literal segment before the first one. */
  URL_REDIRECT_PATTERN_INVALID: 'URL_REDIRECT_PATTERN_INVALID',
  /** 422 — a malformed target path or address, `$n` beyond the captures, or no target for a non-410 rule. */
  URL_REDIRECT_TARGET_INVALID: 'URL_REDIRECT_TARGET_INVALID',
  /** 422 — a protocol-relative, backslash or non-https target, or a host that is not allowed (`details.host`). */
  URL_REDIRECT_TARGET_OFFSITE: 'URL_REDIRECT_TARGET_OFFSITE',
  /** 422 — the entity type is not registered, or the entity does not exist. */
  URL_REDIRECT_TARGET_ENTITY_NOT_FOUND: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
  /** 409 — the rule would form a loop (`details.ruleIds` in cycle order). */
  URL_REDIRECT_LOOP: 'URL_REDIRECT_LOOP',
  /** 409 — the rule would form a chain (`details.chain`); resend with `flattenChains: true`. */
  URL_REDIRECT_CHAIN: 'URL_REDIRECT_CHAIN',
  /** 409 — an "always" rule over a live address, unconfirmed; resend with `confirmShadowing: true`. */
  URL_REDIRECT_SHADOWS_LIVE_PAGE: 'URL_REDIRECT_SHADOWS_LIVE_PAGE',
  /** 422 — the channel holds the most rules it may (`details.limit`: `rules` or `patterns`). */
  URL_REDIRECT_LIMIT_REACHED: 'URL_REDIRECT_LIMIT_REACHED',
  /** 422 — the rule names a language its channel does not offer. */
  URL_REDIRECT_LANGUAGE_NOT_SERVED: 'URL_REDIRECT_LANGUAGE_NOT_SERVED',
  /** 409 — the rule changed since the caller read it (`expectedVersion`). */
  URL_REDIRECT_VERSION_CONFLICT: 'URL_REDIRECT_VERSION_CONFLICT',
  /** 422 — on a case-insensitive channel the rule covers, an enabled rule of the same scope differs from it only in case (owner ruling OD-2). */
  URL_REDIRECT_SOURCE_CASE_VARIANT: 'URL_REDIRECT_SOURCE_CASE_VARIANT',
  /** 422 — case sensitivity cannot be turned off on a channel whose rules differ only in case (`details.groups`; owner ruling OD-2). */
  URL_REDIRECT_CASE_VARIANTS_EXIST: 'URL_REDIRECT_CASE_VARIANTS_EXIST',
  /** 409 — the import was already undone, or its pre-state is no longer kept (`contracts/admin-api.md` §2). */
  URL_REDIRECT_IMPORT_NOT_REVERTIBLE: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE',
  /** 409 — a writer could not take `url_redirects:rules` within its lock timeout: an import or its undo holds it (T082 ruling). */
  URL_REDIRECT_BULK_CHANGE_IN_PROGRESS: 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS',
  /**
   * 422 — the tester's base address is neither the run channel's own configured storefront origin
   * nor a host on `url_redirects.tester_allowed_hosts`, or an allowed host resolves to a private
   * address the deployment does not list in `OUTBOUND_ALLOWED_CIDRS`.
   */
  URL_REDIRECT_TEST_HOST_NOT_ALLOWED: 'URL_REDIRECT_TEST_HOST_NOT_ALLOWED',
  /** 429 — a live run is already running for this administrator, two run on the instance, or the list is over 10 000 addresses (`details.limit`). */
  URL_REDIRECT_TEST_LIMIT_REACHED: 'URL_REDIRECT_TEST_LIMIT_REACHED',
  /** 404 — no bulk deletion with this id, or its 180 days have passed (`contracts/admin-api.md` §2a; owner ruling OD-1). */
  URL_REDIRECT_OPERATION_NOT_FOUND: 'URL_REDIRECT_OPERATION_NOT_FOUND',
  /** 409 — every rule of the bulk deletion has already been restored (`contracts/admin-api.md` §2a). */
  URL_REDIRECT_OPERATION_ALREADY_UNDONE: 'URL_REDIRECT_OPERATION_ALREADY_UNDONE',

  // Filter landing pages (`specs/218-filter-landing-pages/contracts/storefront-api.md` §6) —
  // declared by the `filter_landing_pages` module's manifest, with a sentence in its
  // `i18n/{en,pl}.json` `errors.*`. `details` name the holder wherever another page holds the value.
  /** 404 — no landing page with this id, or no servable landing page at this address. */
  FILTER_LANDING_PAGE_NOT_FOUND: 'FILTER_LANDING_PAGE_NOT_FOUND',
  /** 409 — another landing page of the channel has the same category and filter set (`details.holderId`, `details.holderCode`). */
  FILTER_LANDING_PAGE_DUPLICATE_FILTERS: 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS',
  /** 409 — another landing page of the channel and category holds the slug in that language (`details.languageCode`, `details.holderId`). */
  FILTER_LANDING_PAGE_SLUG_TAKEN: 'FILTER_LANDING_PAGE_SLUG_TAKEN',
  /** 409 — another landing page of the channel holds the code (`details.holderId`). */
  FILTER_LANDING_PAGE_CODE_TAKEN: 'FILTER_LANDING_PAGE_CODE_TAKEN',
  /** 422 — a slug outside the grammar: lower-case words of letters and digits joined by hyphens, at most 160 characters. */
  FILTER_LANDING_PAGE_SLUG_INVALID: 'FILTER_LANDING_PAGE_SLUG_INVALID',
  /** 422 — an attribute that is not filterable or not value-based, or a value that is not one of its options (`details.attributeKey`, `details.reason`). */
  FILTER_LANDING_PAGE_FILTER_INVALID: 'FILTER_LANDING_PAGE_FILTER_INVALID',
  /** 422 — a version in a language the channel does not offer (`details.languageCode`). */
  FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED: 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED',
  /** 422 — the category does not exist (an unknown sales channel answers `UNKNOWN_SALES_CHANNEL`). */
  FILTER_LANDING_PAGE_CATEGORY_UNKNOWN: 'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN',
  /** 409 — the channel holds the most landing pages it may (`details.limit`). */
  FILTER_LANDING_PAGE_LIMIT_REACHED: 'FILTER_LANDING_PAGE_LIMIT_REACHED',
  /** 409 — the page changed since the caller read it (`expectedVersion`; `details.version`). */
  FILTER_LANDING_PAGE_VERSION_CONFLICT: 'FILTER_LANDING_PAGE_VERSION_CONFLICT',
  /** 428 — the save gives the page an address where a URL redirects rule starts, and that rule is not in `acceptedRedirectWarnings` (`details.shadows`). */
  FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED: 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED',

  // Forms (`specs/170-forms-module/`, research R-25) — the spellings of
  // `FORMS_ERROR_CODES`. Each is declared by the `forms` module's manifest and
  // joins this block in the change that adds its first raise site.
  /** No such form (or form version) — a malformed id answers the same. */
  FORM_NOT_FOUND: 'FORM_NOT_FOUND',
  /** Another form already uses this key. */
  FORM_KEY_TAKEN: 'FORM_KEY_TAKEN',
  /** The definition breaks a publish rule; `details.issues` lists `{ code, elementId, path }`. */
  FORM_DEFINITION_INVALID: 'FORM_DEFINITION_INVALID',
  /** The form changed since the caller read it (`expectedRevision`, R-26). */
  FORM_REVISION_CONFLICT: 'FORM_REVISION_CONFLICT',
  /** The form has entries; deleting it needs the confirmation (`details.entryCount`). */
  FORM_HAS_ENTRIES: 'FORM_HAS_ENTRIES',
  /**
   * The form takes no submission now; `details.code` says why: `closed`, `not_yet_open`, `full`,
   * `sign_in_required` or `unavailable` (a draft, a deleted form or one that never existed).
   */
  FORM_NOT_ACCEPTING: 'FORM_NOT_ACCEPTING',
  /** A submission body over the 256 KiB limit (FR-036). */
  FORM_SUBMISSION_TOO_LARGE: 'FORM_SUBMISSION_TOO_LARGE',
  /** Some answers break the rules of the served version; `details.fields` lists `{ fieldKey, code, message }`. */
  FORM_SUBMISSION_INVALID: 'FORM_SUBMISSION_INVALID',
  /** No such entry — or one outside the caller's organisations, or a malformed id: all answered the same. */
  FORM_ENTRY_NOT_FOUND: 'FORM_ENTRY_NOT_FOUND',
  /** The entry is no longer in the status the caller named (`expectedStatus`); `details.status` is its status now. */
  FORM_ENTRY_STATUS_CONFLICT: 'FORM_ENTRY_STATUS_CONFLICT',
  /** A write that removes entries across organisations — deleting a form with entries, changing its retention — needs an unrestricted administrator. */
  FORM_SCOPE_REQUIRED: 'FORM_SCOPE_REQUIRED',
  /** The CAPTCHA provider did not verify the submission, or no CAPTCHA response was sent (feature 170, R-14). */
  FORM_CAPTCHA_FAILED: 'FORM_CAPTCHA_FAILED',
  /** The CAPTCHA provider could not be reached to verify a submission; retryable (feature 170, R-14). */
  FORM_CAPTCHA_UNAVAILABLE: 'FORM_CAPTCHA_UNAVAILABLE',

  // Spec 206 — module translation overrides (`specs/206-module-translation-overrides/`).
  /** A core module or an installed package declares `i18n.overridesDir`; only an overlay module may. */
  I18N_OVERRIDES_NOT_OFFERED: 'I18N_OVERRIDES_NOT_OFFERED',
  /** 422 — a well-formed language code that is not an enabled translation language. */
  TRANSLATION_LANGUAGE_DISABLED: 'TRANSLATION_LANGUAGE_DISABLED',
  /** 422 — an override the validator refuses; the findings are in `details.findings`. */
  TRANSLATION_OVERRIDE_INVALID: 'TRANSLATION_OVERRIDE_INVALID',
  /** 502 — the storefront key catalogue could not be read from the running storefront; the stored copy is kept. */
  STOREFRONT_CATALOGUE_UNAVAILABLE: 'STOREFRONT_CATALOGUE_UNAVAILABLE',
  // Product reviews (`specs/215-product-reviews/` contracts/storefront-api.md §3). Each is declared by
  // the `product_reviews` module's manifest and joins this block in the change that adds its first
  // raise site.
  /** No review of the caller's with this id — another customer's review answers the same. */
  PRODUCT_REVIEW_NOT_FOUND: 'PRODUCT_REVIEW_NOT_FOUND',
  /** The caller has reviewed this product already; `details.reviewId` is that review. */
  PRODUCT_REVIEW_ALREADY_EXISTS: 'PRODUCT_REVIEW_ALREADY_EXISTS',
  /** The channel collects reviews from verified buyers only, and the caller has no qualifying order. */
  PRODUCT_REVIEW_PURCHASE_REQUIRED: 'PRODUCT_REVIEW_PURCHASE_REQUIRED',
  /** The caller has written reviews too often today; `Retry-After` says when to try again. */
  PRODUCT_REVIEW_RATE_LIMITED: 'PRODUCT_REVIEW_RATE_LIMITED',
  /** The request's sales channel does not collect reviews. */
  PRODUCT_REVIEWS_NOT_OFFERED: 'PRODUCT_REVIEWS_NOT_OFFERED',
  /** 403 — a review written, edited, deleted or reported from a session an administrator opened on the customer's behalf. */
  PRODUCT_REVIEW_ON_BEHALF_REFUSED: 'PRODUCT_REVIEW_ON_BEHALF_REFUSED',
  /** 422 — the author reported their own review. */
  PRODUCT_REVIEW_OWN_REVIEW: 'PRODUCT_REVIEW_OWN_REVIEW',
  /** 422 — the operator's decision is not a move the review's status allows (contracts/admin-api.md). */
  PRODUCT_REVIEW_INVALID_TRANSITION: 'PRODUCT_REVIEW_INVALID_TRANSITION',
  /** 422 — a rejection for the reason `other` names no internal note (FR-021). */
  PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED: 'PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED',
  /** 422 — a consent to review requests on a sales channel that sends none. */
  PRODUCT_REVIEW_REQUESTS_NOT_OFFERED: 'PRODUCT_REVIEW_REQUESTS_NOT_OFFERED',
  /** 403 — an administrator limited to some organisations imported reviews, which belong to none. */
  PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY: 'PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/**
 * The shape of every error code on the wire — the platform's own and a
 * module's alike (`specs/090-module-owned-error-codes/`, `contracts/error-code-declaration.md` §1.1).
 *
 * SCREAMING_SNAKE_CASE, and it is the one grammar three separate things agree
 * on: `ERROR_CODES`' own members, a module's `errorCodes` manifest declaration,
 * and the `errors.<CODE>` key the sentence is written under.
 */
export const errorCodeRe = /^[A-Z][A-Z0-9_]*$/;

declare const moduleErrorCodeBrand: unique symbol;

/**
 * An error code declared by a module rather than enumerated by the platform.
 *
 * `ERROR_CODES` stays closed and stays the vocabulary of the codes **this
 * repository's** modules declare (`error-code-declaration.md` §5). A module
 * written outside this repository has no way into it, so its codes need a type
 * of their own — and D-182's amendment of 2026-08-28 rules that the type is
 * **branded**, produced only by {@link defineModuleErrorCodes}:
 *
 * > *"the stranger gets the protection our own core modules already have: a typo
 * > at a raise site is a compile error rather than a code that travels the whole
 * > path and renders raw to an operator with nothing reporting it."*
 *
 * **What the brand buys, exactly**, because it is easy to over-read. It bites on
 * *assignability*: a bare `'ACME_TYPO'` is assignable to neither `ErrorCode` nor
 * this type, so `new HttpError(400, 'ACME_TYPO', …)` does not compile. It does
 * **not** bite on *comparability*, which is the `===` at a reading site —
 * measured on TypeScript 5.9: with `code: ErrorCode | ModuleErrorCode`, both
 * `code === 'ACME_TYPO'` and `code === 'PRDUCT_NOT_FOUND'` compile, where the
 * second is a type error today against the closed enumeration. That is the cost
 * `research.md` §7 records and `plan.md` Q3 leaves open; the brand does not pay
 * it. And it says nothing at all about a code declared and never translated
 * (the reconciliation) or about two modules claiming one code (the collision
 * rule) — two things the same amendment is careful to spell out.
 */
export type ModuleErrorCode = string & {
  readonly [moduleErrorCodeBrand]: 'module-error-code';
};

/**
 * The authoring shape for a module's own error codes.
 *
 * ```ts
 * export const acmeErrorCodes = defineModuleErrorCodes([
 *   'ACME_SYNC_NOT_CONFIGURED',
 *   'ACME_SYNC_REJECTED',
 * ]);
 *
 * throw new HttpError(409, acmeErrorCodes.ACME_SYNC_REJECTED, 'Sync rejected.');
 * ```
 *
 * The returned object's keys are the codes, so a typo at a raise site is a
 * property that does not exist; its values carry the brand, so a bare string
 * literal cannot stand in for one. Declaring the code in the manifest
 * (`errorCodes: [{ code: 'ACME_SYNC_REJECTED' }]`) is a separate act and remains
 * what routes the sentence — this helper decides nothing about routing.
 *
 * Two refusals, both at import time on the author's own machine, neither needing
 * an instance: a code that is not SCREAMING_SNAKE_CASE, and the same code twice.
 * The second matters because the return value is an object, where a duplicate
 * collapses silently into one key.
 */
export function defineModuleErrorCodes<const Codes extends readonly string[]>(
  codes: Codes,
): { readonly [Code in Codes[number]]: ModuleErrorCode } {
  const seen = new Set<string>();
  const declared: Record<string, string> = {};
  for (const code of codes) {
    if (!errorCodeRe.test(code)) {
      throw new Error(
        `[contracts/errors] "${code}" is not a valid error code — it must match ` +
          `${String(errorCodeRe)} (SCREAMING_SNAKE_CASE).`,
      );
    }
    if (seen.has(code)) {
      throw new Error(
        `[contracts/errors] error code "${code}" is declared twice — the codes ` +
          'become object keys, so the duplicate would collapse into one silently.',
      );
    }
    seen.add(code);
    declared[code] = code;
  }
  return declared as { readonly [Code in Codes[number]]: ModuleErrorCode };
}

export const errorDetailSchema = z.object({
  path: z.string().describe('dot-path to the offending field inside the request body or query'),
  /**
   * Absent when the place is the whole answer: spec 202's line refusal names only `items.<i>`
   * (TM-15), so a second channel for what the line is never travels.
   */
  issue: z.string().describe('human-readable explanation of what failed').optional(),
});

export const errorEnvelopeSchema = z.object({
  error: z.object({
    // Relaxed from `z.enum(Object.values(ERROR_CODES))` by feature 090
    // (`contracts/error-code-declaration.md` §5): a module declares its own
    // codes, so the wire's vocabulary is no longer the platform's enumeration.
    // Every envelope valid before is valid after — this widens and never
    // narrows — and the change is inert at runtime: the schema's only consumers
    // in the tree are the `z.infer` below and one documentation reference, so no
    // request or response validation moves.
    //
    // The `refine` carries no runtime decision (the regex above is the whole
    // check); it is there to state the **output type**, which is the union and
    // not a bare `string`. Losing that would relax `ErrorEnvelope` further than
    // the feature asks for, and it is the type both applications read.
    code: z
      .string()
      .regex(errorCodeRe)
      .refine((value): value is ErrorCode | ModuleErrorCode => errorCodeRe.test(value)),
    message: z.string(),
    // Two shapes: (a) the legacy Zod-style array of {path, issue}, used by
    // request-validation failures, and (b) a free-form object used by
    // domain errors that carry structured metadata (e.g. feature 022's
    // `BULK_TOO_LARGE` envelope carries `{ maxBatchSize, recommendedSplitInto }`).
    details: z.union([z.array(errorDetailSchema), z.record(z.string(), z.unknown())]).optional(),
    requestId: z.string().optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

/**
 * `MODULE_DISABLED` names the module it refused for (issue #161).
 *
 * The refusal is raised in one place — the kernel's `ModuleDisabledError` — and
 * carried the module id on the error object only. The envelope replaces an
 * operator-visible message with the registered sentence for its **code**, and
 * `MODULE_DISABLED` is one code for every gated port in the platform, so the
 * wire carried "Module Disabled." and the one fact the operator needs to act —
 * which module to look at — never left the process. It is published here rather
 * than left implicit because it is a wire shape: a client may read it, and the
 * sentence interpolates `{module}` out of it.
 */
export const moduleDisabledDetailsSchema = z.object({
  /** Manifest id of the module whose effective state refused the call. */
  module: z.string().min(1),
});

export type ModuleDisabledDetails = z.infer<typeof moduleDisabledDetailsSchema>;

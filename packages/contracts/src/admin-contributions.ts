/**
 * What a module package's `./admin` layer declares (feature 091, Principle II).
 *
 * These are **declarations, not components**, and the distinction is the whole
 * design. Three consumers need a contribution to be enumerable without being
 * executed: the registry generator, which writes an artefact naming every
 * contribution and must not import a React tree to do it; the bundler, which
 * has to see a `() => import('…')` factory as a split point and cannot follow a
 * computed specifier; and the gating predicate, which decides visibility from
 * `{ module, requiredPermission }` before anything renders. So a contribution
 * is a plain object whose only function-valued field is a dynamic-import
 * factory — the shape a `manifest.ts`'s `actions` array already has one layer
 * up, and the reason the ⌘K palette is the one admin extension mechanism that
 * needs no host edit today.
 *
 * They live here rather than in a types-only package because they cross a
 * package boundary and Principle II puts a shape that does in
 * `packages/contracts/`, beside `ModuleManifest` and `ModuleActionSchema`.
 *
 * **The component factory is a TypeScript type and not a Zod schema, and the
 * split is deliberate.** Everything a generator, a check or a server can
 * validate is a schema below; the factory is `unknown` to Zod because a
 * function value carries nothing to validate beyond its arity, and pretending
 * otherwise would put a `z.function()` in a package `admin` and `storefront`
 * both compile while telling a reader it was checked. The data half is
 * `AdminRouteDeclarationSchema`; the whole declaration, factory included, is
 * the `AdminRouteDeclaration` interface.
 */
import { z } from 'zod';
import type { ScopeRef } from './product-scope-model.js';
import type { ScopedValuesData } from './product-scoped-values.js';
import type { ScopedWriteOp } from './scoped-write-encoding.js';

import { KnownIconNameSchema } from './admin-actions.js';
import { SurfaceSettingConditionSchema } from './settings.js';
import { blockNameRe } from './cms.js';
import type { InvoiceKind } from './invoices.js';
import type { OrganizationStatus } from './organizations.js';
import type { ShipmentStatus } from './shipping-methods.js';
import type { AdminFieldBehaviour, AdminFieldContribution, AdminInputControlContribution } from './admin-forms.js';

// ---------------------------------------------------------------------------
// Field-level patterns
// ---------------------------------------------------------------------------

/**
 * An admin route path, as `react-router` reads it.
 *
 * The manifest action's `targetRoute` pattern plus `:` — a palette entry points
 * at a landing screen and may not carry a parameter, while a route table is
 * mostly parametric (`/orders/:id`). No query string, in both.
 */
const adminRoutePathRe = /^\/[A-Za-z0-9/_:-]*$/;

/**
 * A module-relative translation key: `nav.crm.label`, never
 * `crm.nav.crm.label`.
 *
 * The same rule a palette action's `labelKey` follows, and the same silent
 * failure if it is broken: the module's bundle is a flat
 * `{"a.b.c": "text"}` map, a nested object fails
 * `TranslationBundleEntriesSchema`, the boot reconciler logs and skips it, and
 * the entry renders its raw key.
 */
const translationKeyRe = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/;

// ---------------------------------------------------------------------------
// Permission requirement
// ---------------------------------------------------------------------------

/**
 * A permission code, or a set of codes any one of which suffices.
 *
 * The array form exists because the routes have it: `requireAdminAny([…])` is
 * satisfied by either member, and naming only the first in the UI hides the
 * screen from a role that holds the second. It is the shape
 * `admin/src/lib/surface-visibility.ts` already defines, published here so a
 * module package declares it without reaching into the admin for the type.
 */
export const PermissionRequirementSchema = z.union([
  z.string().min(1).max(128),
  z.array(z.string().min(1).max(128)).min(1),
]);

export type PermissionRequirement = z.infer<typeof PermissionRequirementSchema>;

// ---------------------------------------------------------------------------
// Nav sections
// ---------------------------------------------------------------------------

/**
 * The sidebar sections a module may join — closed, and derived from the ones
 * `admin/src/components/AppShell.tsx` already declares.
 *
 * A module may not invent a section, for D-23's reason: an invented section is
 * a heading nobody else can join, so two modules that belong together end up in
 * two headings of one each and the operator reads it as two features.
 */
export const AdminNavSectionNameSchema = z.enum([
  'main',
  'sales',
  // Owner ruling of 2026-10-05 (`specs/143-crm-sales-opportunities/`, research
  // R-19): the CRM screens get a group of their own. The section is the
  // shell's, declared here and in `AppShell.tsx`; the `crm` module joins it.
  'crm',
  // `specs/163-projects-and-tasks/` research R-16: Projects and Tasks get a
  // group of their own, after CRM — they are not a sales or CRM sub-feature,
  // and Tasks is meant for every module. The `projects` and `tasks` modules
  // join it.
  'work',
  'catalog',
  'inventory',
  'pricing',
  'customers',
  'channels',
  'content',
  'messaging',
  'newsletter',
  'analyticsAds',
  // Issue #1519 (UX audit SHELL-11, owner decision DEC-02): the eighteen-row
  // *System* section is split in two. *Access* is who may sign in and what
  // they may do — users, roles, API keys, credentials, the audit log.
  // *Platform* is how the instance is configured and extended — modules,
  // settings, webhooks, custom fields, import/export and the like.
  'access',
  'platform',
  /**
   * @deprecated Since issue #1519 — name `'access'` or `'platform'`. Kept so a
   * separately shipped module that still declares it keeps rendering: the
   * shell files a `'system'` entry under *Platform*, the section every former
   * System row that is not about access now lives in. Removing the member is a
   * breaking change for such a module and waits for a major release.
   */
  'system',
]);

export type AdminNavSectionName = z.infer<typeof AdminNavSectionNameSchema>;

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

/**
 * The places in a screen one module owns where another module's contribution
 * may appear — closed, hierarchical, dot-separated, and the platform's.
 *
 * **A member exists when a host renders it, and not before.** The four members
 * this enum opened with were derived from the places module additions had
 * reached into by editing another module's file, which was the right derivation
 * and produced a set nothing rendered and nothing contributed to — four names
 * that had been silent since the enum landed. `check:admin-zones` reports every
 * one of those as `unrendered-zone`, and it carries **no ledger**, deliberately:
 * the remedy is always available in the same merge request, and it is either to
 * render the place or to remove the name. So the set grows with the batch that
 * mounts it, one member per place a host screen actually renders.
 *
 * `payment_method.row.actions` is the member that shows why. Measured, nothing
 * under the payment-methods admin surface names a gateway id at all — the five
 * gateways were given their own routes and settings screens — so there was
 * nothing waiting to contribute and inventing a host for it would have been
 * inventing a host.
 *
 * **Closed and unparameterised, and that is load-bearing.** A parameter in the
 * name (`product.editor.field:<fieldPath>`, or a `z.templateLiteral`) was
 * rejected: the refusal below compares declared names to rendered ones, and a
 * name computed from a field path compares to nothing. The parameter is a prop
 * — see {@link AdminZonePropsMap} — and one member may be mounted many times on
 * one screen, each mount carrying its own.
 *
 * Both directions refuse: a contribution to a zone nobody declares is a build
 * refusal, and a zone the platform declares that no host screen renders is one
 * too. A contribution that silently renders nowhere is worse than one that
 * fails.
 */
export const AdminZoneNameSchema = z.enum([
  /**
   * Above the product editor's Details tab, before the platform's own fields.
   *
   * Mounted **once** per editor. Props: {@link ProductEditorZoneProps}.
   */
  'product.editor.details.before',
  /**
   * Above the product editor's Pricing tab.
   *
   * Mounted **once** per editor. Props: {@link ProductEditorZoneProps}.
   */
  'product.editor.pricing.before',
  /**
   * Beside one editable field of the product editor.
   *
   * Mounted **once per field** — `name`, `description`, `categories`,
   * `gallery`, `attachments`, and once per attribute row — each mount carrying
   * that field's own {@link ProductEditorFieldZoneProps}. One member, twelve
   * mount points, and a contributor that renders on all of them declares one
   * contribution: the fan-out is the mount's, not the name's.
   */
  'product.editor.field.after',
  /**
   * The integrations card on the delivery-methods list — one entry per shipping
   * integration a module supplies, each linking to that module's own
   * configuration screen.
   *
   * Mounted **once** per list screen and carrying no props, so its entry in
   * {@link AdminZonePropsMap} is the empty object. That is not a placeholder
   * for a parameter nobody has thought of yet: the host has no identifier to
   * pass — the contributions *are* the integrations, and a contributor renders
   * a card describing itself.
   *
   * It is the first member whose host is not `catalog`'s product editor, and
   * the first whose contributors are the modules that used to be **named** by
   * the host: `delivery_methods` hard-coded a `dhl_parcel` block and an
   * `inpost` block, each with the other module's title, description, route and
   * permission code, which
   * `backend/scripts/ledgers/foreign-module-ids.ts` recorded as two
   * `visibility-gate` couplings with this conversion as their retiring
   * condition. Props: {@link DeliveryMethodIntegrationsZoneProps}.
   */
  'delivery_method.list.integrations',
  /**
   * The integrations card on the payment-methods list — one entry per online
   * payment adapter a module supplies, each linking to that module's own
   * configuration screen.
   *
   * Mounted once per list screen and carrying no props. The free host owns the
   * place and its heading; separately shipped gateway modules own the cards.
   * Props: {@link PaymentMethodIntegrationsZoneProps}.
   */
  'payment_method.list.integrations',
  /**
   * The products list's header actions, before *New product* — issue #1455
   * (UX audit CAT-02). The list's Import and Export buttons had no handler; the
   * screen that does both belongs to `import_export`, so the host names the
   * place and that module contributes its own link, gated by its own presence
   * and permission, and `catalog` names no other module.
   *
   * Mounted **once** per list screen and carrying no props.
   * Props: {@link ProductListActionsZoneProps}.
   */
  'product.list.actions',
  /**
   * Below the invoice detail's totals column, at the end of the right-hand
   * stack.
   *
   * Mounted **once** per invoice detail screen. Props:
   * {@link InvoiceDetailZoneProps}.
   *
   * The first member whose host is `invoices` and whose contributor is `ksef`.
   * `invoices`' invoice detail imported `ksef`'s `InvoiceKsefPanel` by path —
   * the single key in
   * `backend/scripts/ledgers/cross-module-imports/invoices.ts`, whose recorded
   * retiring condition is this member existing. Z1 question 1 is answered from
   * the panel's own signature: `(invoiceId, kind, ksefReferenceNumber)` — three
   * values in, nothing out, no `onChange` — so it is question 2's case, an
   * addition the owner makes because the owner is installed.
   *
   * **Per-host and not a shared `invoice.detail.after` twin of some general
   * member** (§10 Z13): a member shared by two hosts lets one host's mount
   * cover the other host's absence, which is the failure `unrendered-zone`
   * exists to refuse.
   */
  'invoice.detail.after',
  /**
   * The end of the category editor's form, before its save row.
   *
   * Feature 180 (FR-052) places the mount above the Save / Cancel row, so what
   * the Save covers sits above it; the name is kept. Until the category editor
   * adopts the one Save (WP-6), `CategoriesTree.tsx` still renders it after the
   * row.
   *
   * Mounted **once** per open category, and named from the host's own word for
   * the place (Z14): `catalog`'s `CategoriesTree.tsx` is the editor, and the
   * place is the end of its form, after the editor's own fields and before its
   * Save row — what the Save covers sits above it (feature 180, FR-052; the
   * name predates the move and was kept). Props:
   * {@link CategoryEditorZoneProps}.
   *
   * The first member whose contributor is `price_lists`. `catalog` imported
   * `DisplayModeOverrideRow` by path and handed it its own label and its own
   * hint — one of the three admin keys in
   * `backend/scripts/ledgers/cross-module-imports/catalog.ts`. A host cannot
   * hand copy to a contributor it does not know, so the two `catalog` strings
   * go with the import and the control renders `price_lists`' own.
   *
   * `price_lists`' display-mode row is its contributor. Issue #2680 had
   * `sales_channels`' channel membership here too until part 3b moved it to
   * `category.editor.immediate`: it writes at once, so it sits after the Save
   * row rather than among what the Save covers.
   */
  'category.editor.after',
  /**
   * The category editor's sections that write at once, after its Save row.
   *
   * Mounted **once** per open category, after the editor's form and its main
   * image, outside what the Save covers (issue #2680, part 3b). A contribution
   * here writes through its own module's routes the moment the operator acts and
   * shows `ImmediateBadge`; it joins no save session, so the props carry none.
   * Props: {@link CategoryEditorImmediateZoneProps}.
   *
   * `sales_channels`' channel membership is its contributor.
   */
  'category.editor.immediate',
  /**
   * The end of the product editor's Pricing tab.
   *
   * Mounted **once** per editor, and the twin of
   * `product.editor.pricing.before`: two places in one editor, one before the
   * platform's own pricing fields and one after them. Props:
   * {@link ProductEditorZoneProps}, reused rather than aliased — a props type
   * is the *shape* the mount carries, and both places carry a product id.
   */
  'product.editor.pricing.after',
  /**
   * The **body** of the product editor's Channels tab.
   *
   * Mounted **once** per editor. Props: {@link ProductEditorZoneProps}.
   *
   * The host keeps the tab strip and the label — `channels` is `catalog`'s own
   * tab id — and stops knowing which module fills it: the button is shown by
   * `useAdminZone(name, props).length > 0` (Z15), which has already applied
   * both presence axes and the contributor's permission. A strip zone that
   * contributed the button too was rejected: one contributor, one host, and the
   * label is the host's own vocabulary.
   */
  'product.editor.channels',
  /**
   * The product editor's SEO section at the editor scope (feature 174, FR-090…FR-092,
   * `contracts/editor-ui.md` §5). Replaces 163's `product.editor.seo.after`.
   *
   * Mounted **once** per editor. Props: {@link ProductEditorSeoZoneProps}. `seo` contributes
   * its fields here, staged into catalog's one Save; `catalog` renders the SEO tab only when the
   * zone has a contributor, so with `seo` off there is no tab, no request and no error.
   */
  'product.editor.seo',
  /**
   * The tabs other modules add to the product editor's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `catalog` draws the
   * strip, splices the contributed run after its last tab (`seo`), and owns
   * `?tab=`, which it reads beside `?scope=`; the contributions order
   * themselves by weight, then module id. The editor's own tabs and the
   * aliases it still redirects (`attachments`, `scopes`) are reserved by the
   * zone's {@link RECORD_TAB_HOSTS} declaration. The create form offers no
   * contributed tab.
   *
   * Mounted **once** per product editor. Props:
   * {@link ProductEditorTabZoneProps} — the product's id, its type as a
   * matchable string (a tab for configurable products only declares
   * `match: { productType: 'configurable' }`), the editor scope and the
   * editor's save session. A panel that calls `useSaveParticipant` with it
   * joins the editor's one Save (layer 2a,
   * `specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P2); one that does not is layer 1 and saves its own data, immediately,
   * through its own module's route and Command. `catalog` names no
   * contributor and gains no edge.
   */
  'product.editor.tabs',
  /**
   * Below the sales-channel editor's identity form.
   *
   * Mounted **once** per channel, and only for a channel that already exists —
   * the create form has no id to pass. Props:
   * {@link SalesChannelEditorZoneProps}.
   *
   * The first member whose host is `sales_channels` and whose contributor is
   * `inventory`. The panel behind it is warehouse↔channel routing, which is a
   * fact about fulfilment rather than about the channel's identity, and its
   * four routes take `inventory:read` / `inventory:write`.
   */
  'sales_channel.editor.after',
  /**
   * The stack of panels an organization's detail screen ends with.
   *
   * Mounted **once** per organization, and the "once" is a rule rather than a
   * layout choice (§10.1): two mounts of this member on one screen, with no
   * prop to tell them apart, render **every** contribution twice and nothing in
   * the renderer can distinguish them. Props:
   * {@link OrganizationDetailZoneProps}.
   *
   * The first member with four contributors, and the first whose conversion
   * makes scattered panels contiguous: `sales_channels`' channel membership,
   * `price_lists`' display-mode override and `quick_order`'s ordering defaults
   * sat at three different depths of
   * `admin/src/modules/organizations/OrganizationDetail.tsx`, each imported by
   * path — the three keys of
   * `backend/scripts/ledgers/cross-module-imports/organizations.ts`, whose
   * shard this member deletes. `carts` joins them with the cart-approval
   * policy, whose panel this host owned and nothing rendered (§10.5).
   *
   * **Per-host and not a shared `entity.detail.after`** (§10 Z13): the
   * `unrendered-zone` refusal is computed per member, so one host's mount would
   * cover another host's absence. `customer.detail.after` is the twin, and the
   * cost of keeping them apart is one four-line wrapper in `quick_order`.
   *
   * It is the **Commerce** tab's stack: a panel about how the organization
   * buys belongs here; a panel about who sells to it belongs in
   * `organization.detail.sales` (issue #1452, UX audit DS-20).
   */
  'organization.detail.after',
  /**
   * The stack of panels on the organization detail's Overview tab: directly
   * under the host's moderation panel while the organization awaits
   * verification, is blocked or was rejected (issue #2550), and first on the
   * tab for an active one, whose moderation section then closes the tab.
   *
   * Mounted **once** per organization, on `organization.detail.after`'s terms:
   * every contribution is a **section** of the tab's card (the zone's default
   * `chrome="section"`), and an empty zone renders nothing at all, so the tab is
   * identical to one without the member. Props:
   * {@link OrganizationDetailOverviewZoneProps} — the id and the page's save
   * session, plus the organization's current `status`, so a panel about a
   * registration under review can render only while it is
   * `pending_verification`. The status is the page's: after a moderation
   * decision the host re-reads the organization and the zone renders again
   * with the new one.
   *
   * A panel that calls `useSaveParticipant` with the session joins the page's
   * one Save, and the host marks the Overview tab while it holds a change.
   * `organizations` names no contributor and gains no edge.
   */
  'organization.detail.overview',
  /**
   * The **body** of the organization detail's Sales tab, after the host's own
   * sales-rep section.
   *
   * Mounted **once** per organization, and named from the host's own word for
   * the place (Z14): `organizations`' `OrganizationDetail.tsx` calls the tab
   * `sales`. Props: {@link OrganizationDetailSalesZoneProps} — the id and **no**
   * save session, because the Sales tab is not part of the Commerce tab's one
   * Save, and a zone of such a host carries no handle.
   *
   * The tab is shown while the admin may assign sales reps **or**
   * `useAdminZone(name, props).length > 0` (Z15), so it is never drawn empty.
   * The first contributors are `crm`'s opportunities and `projects`' projects
   * of the organization, which sat in the Commerce tab until issue #1452 (UX
   * audit DS-20); `organizations` names no contributor and gains no edge.
   */
  'organization.detail.sales',
  /**
   * The tabs other modules add to the organization detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `organizations` draws the
   * strip, splices the contributed run after its last tab (History),
   * and owns `?tab=`, where Overview is the bare
   * address; the contributions order themselves by weight, then module id. The
   * screen's own tabs are reserved by the zone's {@link RECORD_TAB_HOSTS}
   * declaration. Not to be confused with `organization.detail.sales`, which
   * fills the body of the host's own Sales tab (OQ-5 = A).
   *
   * Mounted **once** per organization. Props:
   * {@link OrganizationDetailZoneProps} — the organization's id and the page's
   * save session. A panel that calls `useSaveParticipant` with it joins the
   * page's one Save (layer 2a,
   * `specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P2); one that does not is layer 1 and saves its own data, immediately,
   * through its own module's route and Command. `organizations` names no
   * contributor and gains no edge.
   */
  'organization.detail.tabs',
  /**
   * The stack of panels a customer's detail screen ends with.
   *
   * Mounted **once** per customer, on `organization.detail.after`'s terms and
   * for its reasons. Props: {@link CustomerDetailZoneProps}.
   *
   * One contributor: `quick_order`'s ordering defaults, which
   * `admin/src/modules/customers/CustomerDetail.tsx` imported by path — the
   * single key of `backend/scripts/ledgers/cross-module-imports/customers.ts`,
   * whose shard this member deletes.
   */
  'customer.detail.after',
  /**
   * The tabs other modules add to the customer detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `customers` draws the
   * strip, splices the contributed run between its Profile and Activity tabs
   * (Activity, the customer's history, stays last), and owns `?tab=`, Profile
   * being the bare address; the contributions order themselves by weight,
   * then module id. The screen's own tabs are reserved by the zone's
   * {@link RECORD_TAB_HOSTS} declaration.
   *
   * Mounted **once** per customer. Props: {@link CustomerDetailZoneProps} —
   * the customer's id and the page's save session. A panel that calls
   * `useSaveParticipant` with it joins the page's one Save (layer 2a,
   * `specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P2); one that does not is layer 1 and saves its own data, immediately,
   * through its own module's route and Command. `customers` names no
   * contributor and gains no edge.
   */
  'customer.detail.tabs',
  /**
   * What else ends with the account, asked in the dialog that deletes a customer.
   *
   * Mounted **once**, below the dialog's question, while the dialog is open.
   * Props: {@link CustomerDeleteChoicesZoneProps} — the customer's id and the
   * dialog's **own** save session, not the customer screen's. A contribution
   * that stages a choice with `useSaveParticipant` is written after the
   * deletion, through its own module's route; a choice that fails stays in the
   * dialog, which says so and offers to try again. A contribution with nothing
   * to ask renders nothing and stages nothing. The deletion's own route knows
   * none of this. `customers` names no contributor and gains no edge.
   */
  'customer.delete.choices',
  /**
   * What else ends with a member's account, asked in the dialog that removes a member on the
   * organization detail (issue #3115): `customer.delete.choices`, one screen over, and on its terms.
   *
   * Mounted **once**, while the dialog is open. Props: {@link CustomerDeleteChoicesZoneProps}, where
   * `customerId` is the member's account. `organizations` names no contributor and gains no edge.
   */
  'organization.member.remove.choices',
  /**
   * The **body** of the order detail's Payment tab.
   *
   * Mounted **once** per order, and named from the host's own word for the
   * place (Z14): `orders`' `OrderDetail.tsx` calls the tab `payment` and its
   * label `orderDetail.tabs.payment`. Props: {@link OrderDetailZoneProps}.
   *
   * The host keeps the tab strip and the label and stops knowing which module
   * fills it: the button is shown by `useAdminZone(name, props).length > 0`
   * (Z15), which has already applied both presence axes and the contributor's
   * permission. `orders` used to render `payments`' tab itself, gated on
   * `isVisible({ module: 'payments', requiredPermission: 'payments:read' })` —
   * the `visibility-gate` key of `backend/scripts/ledgers/foreign-module-ids.ts`
   * whose recorded retiring condition is this member.
   */
  'order.detail.payment',
  /**
   * The stack of panels an order's detail screen ends with.
   *
   * Mounted **once** per order, below the tab panels, so a contribution is
   * visible whichever tab is open — on `organization.detail.after`'s terms and
   * for its reasons: every contribution renders its own card, the host puts no
   * chrome around the zone, and an empty zone renders nothing at all, so the
   * screen is identical to one without the member. Props:
   * {@link OrderDetailZoneProps}, the order's id and nothing else (Z3).
   *
   * It is not `order.detail.payment`: that member is the body of one tab and
   * is named for what fills it. This one is for a module that has something to
   * say about the order as a whole: content about the record that needs the
   * page's width. A short fact list belongs in `order.detail.sidebar`, where
   * `crm`, `projects` and `tasks` moved in issue #1452 (UX audit DS-20); this
   * member stays declared and rendered for the contributors that keep it.
   */
  'order.detail.after',
  /**
   * The order detail's sidebar card.
   *
   * Mounted **once** per order. Every contribution is a **section** of one
   * card — an `EditorSection` takes the zone's `chrome="section"` — never a
   * card in a card, and it has a sidebar's width (20rem). The host draws the
   * sidebar column only while `useAdminZone(name, props).length > 0`, so an
   * empty zone leaves the screen identical to one without the member. Props:
   * {@link OrderDetailZoneProps}, the order's id and nothing else (Z3).
   *
   * The first contributors are `crm`'s linked opportunity, `projects`' Project
   * and `tasks`' Tasks (issue #1452, UX audit DS-20); `orders` names no
   * contributor and gains no edge.
   */
  'order.detail.sidebar',
  /**
   * The tabs other modules add to the order detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `orders` draws the strip,
   * splices the contributed run after Comments, its last tab, and owns
   * `?tab=`, where Overview is the bare address; the contributions order
   * themselves by weight, then module id. The screen's four own tabs are
   * reserved by the zone's {@link RECORD_TAB_HOSTS} declaration. Not to be
   * confused with `order.detail.payment`, which fills the body of the host's
   * own Payment tab (OQ-5 = A).
   *
   * Mounted **once** per order. Props: {@link OrderDetailZoneProps} — the
   * order's id and nothing else. The order detail has no Save: a panel here is
   * layer 1 and writes immediately, through its own module's route and
   * Command. `orders` names no contributor and gains no edge.
   */
  'order.detail.tabs',
  /**
   * The stack of panels a quote request's detail screen ends with.
   *
   * Mounted **once** per quote request, below the card that holds its tabs, so
   * a contribution is visible whichever tab is open — on
   * `order.detail.after`'s terms and for its reasons: every contribution
   * renders its own card, the host puts no chrome around the zone, and an
   * empty zone renders nothing at all, so the screen is identical to one
   * without the member. Props: {@link QuoteRequestDetailZoneProps}, the
   * request's id and nothing else (Z3).
   *
   * Content about the record that needs the page's width; a short fact list
   * belongs in `quote_request.detail.sidebar`, where `crm`, `projects` and
   * `tasks` moved in issue #1452 (UX audit DS-20). This member stays declared
   * and rendered for the contributors that keep it.
   */
  'quote_request.detail.after',
  /**
   * The quote request detail's sidebar card.
   *
   * Mounted **once** per quote request, on `order.detail.sidebar`'s terms and
   * for its reasons: every contribution is a section of one card, and the
   * column is drawn only while the zone has a contribution. Props:
   * {@link QuoteRequestDetailZoneProps}, the request's id and nothing else
   * (Z3).
   *
   * The first contributors are `crm`'s linked opportunity, `projects`' Project
   * and `tasks`' Tasks (issue #1452, UX audit DS-20); `quote_requests` names no
   * contributor and gains no edge.
   */
  'quote_request.detail.sidebar',
  /**
   * The tabs other modules add to the quote request detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `quote_requests` draws
   * the strip, splices the contributed run between its own `modify` and
   * `history` tabs (after `overview` on a closed request, which has no
   * Modify), and owns `?tab=`; the contributions order themselves by weight,
   * then module id. The screen's own tabs are reserved by the zone's
   * {@link RECORD_TAB_HOSTS} declaration.
   *
   * Mounted **once** per quote request. Props:
   * {@link QuoteRequestDetailZoneProps}, the request's id and nothing else
   * (Z3). A panel here is layer 1: it saves its own data through its own
   * module's route and Command, immediately; the Modify draft and its guard
   * do not count it, and the draft survives a switch to it.
   * `quote_requests` names no contributor and gains no edge.
   */
  'quote_request.detail.tabs',
  /**
   * The record a quote request being created comes from — the one that
   * opened its create screen — named on that screen.
   *
   * Mounted **once**, at the top of the create screen, and only while the
   * screen was opened from another record (`?originType=&originId=`,
   * `specs/143-crm-sales-opportunities/` US10). `quote_requests` hands the
   * origin on unread, as it does on the create request, so the module that
   * owns the origin type is the one that can name the record, and say whether
   * a link follows: `projects` answers `projects_project`. A contribution
   * renders nothing for an origin type that is not its own, and nothing when
   * it cannot read the record. Props: {@link QuoteRequestCreateOriginZoneProps}.
   * `quote_requests` names no contributor and gains no edge.
   */
  'quote_request.create.origin',
  /**
   * The stack of panels an Opportunity's detail screen ends with.
   *
   * Mounted **once** per Opportunity, after the card that holds its tabs, on
   * `order.detail.after`'s terms and for its reasons: every contribution
   * renders its own card, the host puts no chrome around the zone, and an
   * empty zone renders nothing at all, so the screen is identical to one
   * without the member. Props: {@link OpportunityDetailZoneProps}, the
   * Opportunity's id and nothing else (Z3).
   *
   * Content about the record that needs the page's width; a short fact list
   * belongs in `opportunity.detail.sidebar`, where `projects` and `tasks`
   * moved in issue #1452 (UX audit DS-20, WORK-12). This member stays declared
   * and rendered for the contributors that keep it.
   */
  'opportunity.detail.after',
  /**
   * The panels other modules add about an Opportunity, last in its sidebar.
   *
   * Mounted **once** per Opportunity, as the last sections of the
   * `OpportunitySidebar` card, on `task.detail.after`'s terms: every
   * contribution is a **section** of that card, never a card in a card, and an
   * empty zone renders nothing at all. Props: {@link OpportunityDetailZoneProps},
   * the Opportunity's id and nothing else (Z3).
   *
   * The first contributor is `projects`' Project (issue #1452, UX audit
   * DS-20); `tasks`' Tasks sat here until they became a tab of the record in
   * `opportunity.detail.tabs` (`specs/183-record-tab-contributions/`, issue
   * #1526, WORK-12). `crm` names no contributor and gains no edge.
   */
  'opportunity.detail.sidebar',
  /**
   * The tabs other modules add to an Opportunity's tab strip — the first
   * **record-tab zone** (`specs/183-record-tab-contributions/contracts/record-tab-zone.md`).
   *
   * A record-tab zone is a member listed in {@link RECORD_TAB_ZONE_NAMES}:
   * its contributions are **whole tabs** of the host's `RecordTabs`, each one
   * button with a label and an optional count, plus one panel, and every
   * contribution carries {@link RecordTabDeclarationSchema} data in `tab`
   * (RT1, RT2). The host draws the strip, decides where in it the contributed
   * tabs go — here after Events and before Notes, "what is planned for it" —
   * and owns `?tab=`; the contributions order themselves by weight, then
   * module id. It enumerates the zone with `useRecordTabZone(name, props)`,
   * which decides both presence axes, the permission and `match` before any
   * chunk or count loads, so a tab the reader cannot see costs nothing (RT3,
   * RT4). A contributed id that equals a host tab's id is not drawn.
   *
   * Mounted **once** per Opportunity. Props: {@link OpportunityDetailZoneProps},
   * the Opportunity's id and nothing else (Z3). The first contributor is
   * `tasks`' *Tasks* tab, counting the open Tasks; `crm` names no contributor
   * and gains no edge.
   */
  'opportunity.detail.tabs',
  /**
   * The per-row action cell of the order detail's Delivery tab.
   *
   * Mounted **once per shipment attempt**, each mount carrying that attempt's
   * own {@link OrderShipmentRowZoneProps} — the first member in this enum whose
   * contributions narrow themselves with `match` rather than by returning
   * `null`, which is the population Z13 reserves for it: one host, one place,
   * many mounts.
   *
   * `providerCode` and `status` are props **because** they are matched on. A
   * key the mount's props do not carry never agrees (fail-closed), so a
   * contribution matching a prop this interface omits renders nowhere and
   * nothing reports it — which is why the two are declared here and not left
   * for the contributor to read out of a payload.
   *
   * `orders` used to write `inpost`'s knowledge into its own JSX —
   * `providerDetails?.['provider'] === 'inpost' && status === 'success'`, under
   * an `isVisible({ module: 'inpost', … })` gate and an `inpost` translation
   * namespace, which is two of the three `foreign-module-ids` keys this member
   * retires.
   */
  'order.shipment.row.actions',
  /**
   * The footer action bar of the order detail's Delivery tab.
   *
   * Mounted **once** per tab, below the attempts table and beside the host's
   * own "generate again" button. Props:
   * {@link OrderShipmentsActionsZoneProps}.
   *
   * Its contributor is the carrier the ledgers could not see: `dhl_parcel` was
   * named by **delivery-method code** (`'dhl_parcel_courier'`,
   * `'dhl_parcel_pickup'`) rather than by module id, so
   * `check:admin-zones`' `foreign-module-id` predicate — which reads module ids
   * out of strings — never had it in its population and never will. The three
   * buttons behind those codes carried **no permission gate at all** while the
   * routes behind them enforce `dhl_parcel:read` and `dhl_parcel:write`; a
   * contribution declares one code, so the conversion closes that
   * over-exposure by construction.
   */
  'order.shipments.tab.actions',
  /**
   * The switch between the two ways of entering an order, above the entry form.
   *
   * **A tab strip rather than a stack**, and the only member so far whose
   * renderer is `<RouteTabsZone>`: the contributions are the tabs, the host
   * supplies the strip, and *"fewer than two tabs is not a choice"* is the
   * strip counting what `useAdminZone` already filtered rather than a rule any
   * module states. Props: {@link OrderEntryTabsZoneProps}, which carries
   * nothing — the mount has no identifier to pass, exactly as
   * `delivery_method.list.integrations` has none.
   *
   * **Two hosts and one place, which is the one exception Z13 leaves open and
   * is stated here rather than discovered.** Z13 refuses a member shared by
   * hosts that each have *a place of their own*, because one host's mount then
   * covers another's absence. This is not that: the place is a single
   * navigational switch, and it appears on **both** of the pages it switches
   * between — `orders`' order-create screen and `quick_order`'s on-behalf
   * screen — because a switch visible from only one side is not a switch. The
   * cost is real and is the one Z13 names: deleting the mount from one of the
   * two screens leaves the member rendered, so `unrendered-zone` would not
   * report it. What does report it is
   * `admin/test/modules/orders/order-entry-tabs-zone.test.tsx`, which asserts
   * both mounts by name.
   *
   * The contributors are the two modules the strip used to be filtered *by*:
   * `admin/src/components/OrderEntryTabs.tsx` held a two-element array naming
   * `orders` and `quick_order`, each with the other module's route and the
   * other module's label out of the `core` bundle — the last two keys of
   * `backend/scripts/ledgers/admin-surface.ts`, which this member empties. Each
   * module now contributes its own tab, with its own label in its own bundle.
   */
  'order.entry.tabs',
  /**
   * The switch between invoice-ledger deliveries, routing, and vendor adapter
   * connection screens.
   *
   * **A tab strip**, same renderer as `order.entry.tabs`: `<RouteTabsZone>`.
   * `invoice_ledger` contributes Deliveries and Routing, and asks a vendor
   * adapter's connection tab to weigh more than its own two so that it sorts
   * after the screens it is a vendor of. The sidebar keeps one **Invoice
   * ledger** row. Props: {@link LedgerSectionTabsZoneProps}.
   *
   * **No vendor is named here.** One was until 2026-09-22, and the vendors are
   * what feature 134's wave 4 takes out of this repository — a free package's
   * source naming a paid module id is the reach that sweep exists to remove
   * (and a string literal is the spelling no instrument sees).
   *
   * The name is `ledger.section.tabs` and not `invoice_ledger.section.tabs`
   * so an adapter file that mounts the strip does not spell a sibling module
   * id (`check:admin-zones` `foreign-module-id`).
   *
   * **Many hosts and one place**, the same Z13 exception `order.entry.tabs`
   * records: the switch must appear on every page it switches between or it
   * is not a switch. `unrendered-zone` is per zone rather than per host, so
   * that is asserted **per contributing package**, in each one's own
   * `src/admin/index.test.ts` over a relative read of its own screens — which
   * is where it keeps working once the vendors are installed from tarballs
   * rather than resolved in this workspace (feature 134 W2.2, D-262 clause 3).
   * The strip's own mechanism is driven in
   * `admin/test/modules/invoice_ledger/ledger-section-tabs-zone.test.tsx`.
   */
  'ledger.section.tabs',
  /**
   * The editor of a category's storefront page content, one language at a time.
   *
   * Mounted **once** on `catalog`'s category content screen
   * (`CategoryContentPage.tsx`), and named from the host's own words for the
   * place (Z14): the screen is the category's *content*, and the place is its
   * *editor*. Props: {@link CategoryContentEditorZoneProps}.
   *
   * **A zone that carries a value in and a value back, and that is the
   * decision this member records rather than an accident of it.** Z1 reads a
   * `data` / `onChange` signature as a published component the consumer
   * imports, which is how `blog` reaches `cms`' `PageBuilderEditor` — and
   * `blog` can, because it declares `cms` in its manifest `dependencies`.
   * `catalog` cannot: it is `nonDeactivatable` and `cms` is switchable, so a
   * declared edge would make `cms.enabled` a dead switch, and an undeclared
   * import would make every instance that installs the catalog install the
   * CMS to compile its admin. So the direction is inverted: the host owns the
   * document, its storage and its save, and whoever owns a Page Builder
   * contributes the canvas. `catalog` names no module, and a platform with no
   * contributor shows the host's own empty state (Z15) — the content already
   * stored stays stored and keeps rendering.
   */
  'category.content.editor',
  /**
   * The editor of one product content attribute's Page Builder document, one
   * language at a time (`specs/172-product-content-attributes/`).
   *
   * Mounted **once** on `catalog`'s product content screen
   * (`ProductContentPage.tsx`), named from the host's own words for the place
   * (Z14): the screen is the product's *content*, the place is its *editor*.
   * Props: {@link ProductContentEditorZoneProps}.
   *
   * **The direction is inverted, as on `category.content.editor` and for the
   * same reason.** `catalog` is `nonDeactivatable` and `cms` is switchable, so
   * `catalog` can neither declare an edge to the Page Builder's owner (it would
   * make `cms.enabled` a dead switch) nor import it undeclared. The host owns
   * the document, its storage and its save; whoever owns a Page Builder
   * contributes the canvas and reports edits through `onChange`. `catalog`
   * names no module. A platform with no contributor shows the host's own
   * notice (Z15) and offers no save, and the stored content stays stored —
   * unlike category content it is not rendered on the storefront while the
   * CMS is off (spec FR-051, owner ruling OR-7).
   */
  'product.content.editor',
  /**
   * The editor of one filter landing page version's Page Builder document — its
   * introduction or its footer — one language at a time
   * (`specs/218-filter-landing-pages/` research R-6, `contracts/admin-api.md` §6).
   *
   * Mounted by `filter_landing_pages`' landing page editor
   * (`FilterLandingPageEditor.tsx`) once per slot of the language on screen, and
   * named from the host's own words (Z14): the record is the *filter landing
   * page*, the place is its *content editor*. Props:
   * {@link FilterLandingPageContentEditorZoneProps}.
   *
   * **The direction of `category.content.editor`, for the same reason.**
   * `filter_landing_pages` owns the documents, their storage and their one save;
   * the module that owns a Page Builder contributes the canvas and reports edits
   * through `onChange`. `cms` is switchable, so the host names no module and
   * compiles against none: with no contributor it shows its own sentence, and the
   * stored documents stay stored. The contributor never saves.
   */
  'filter_landing_page.content.editor',
  /**
   * Below the field of one setting on the Settings screen.
   *
   * Mounted **once per setting row** by `settings`' row editor
   * (`SettingRowEditor.tsx`), each mount carrying that row's own
   * {@link SettingsSettingAfterZoneProps} — one host, one place, many mounts
   * (Z13), so a contributor narrows itself with
   * `match: { settingCode: '…' }` and its chunk is fetched only on a screen
   * that shows that setting.
   *
   * It exists so that the module that **declared** a setting can show what the
   * value in the field amounts to — a preview, a consequence, a warning —
   * without the `settings` module learning what any setting means. The first
   * contributor is `seo`'s preview of the `robots.txt` a sales channel serves;
   * `settings` names no contributor and gains no edge.
   *
   * **Read-only by construction.** The props carry the draft out and nothing
   * back: a contribution cannot change the field, and cannot delay or prevent
   * the row's save. A contribution that needs to write has a route of its own.
   *
   * **Not mounted for a `secret` setting.** A contribution must never be
   * handed a secret's draft, and a secret's stored value never reaches the
   * browser at all — so there is nothing for one to show.
   *
   * A row whose owning module is switched off is read-only and shows no
   * contribution of that module, through the renderer's own presence filter.
   */
  'settings.setting.after',
  /**
   * The control that edits one **reference setting** on the Settings screen
   * (`specs/208-quote-line-editing/` Q-11, Q-17): a `string` or `string_list`
   * setting whose manifest declares `referenceSource`, so its value names
   * records of another module by their stable key.
   *
   * Mounted **once per reference setting row** by `settings`' row editor, in
   * the place where any other setting has its field. Props:
   * {@link SettingsSettingInputZoneProps}. The module that owns the source
   * contributes the picker and narrows itself with
   * `match: { referenceSource: '<module>.<kind>' }`; `settings` names no
   * contributor and gains no edge.
   *
   * **The contributor reports, the host saves** — the contract of
   * `product.content.editor`. The control calls `onChange` with the next value
   * and never writes through an API of its own, so the row's draft, the page's
   * one Save and the settings write path (its type checks, the owning module's
   * write validator, the audit) are unchanged. With no contribution rendered —
   * the source module off, or an admin without the contribution's permission —
   * the host shows how many keys are stored and why the list is unavailable,
   * with no editable field.
   */
  'settings.setting.input',
  /**
   * The form that edits one **structured setting** on the Settings screen
   * (issue #3777): a `json` setting, which is otherwise edited as JSON text.
   *
   * Offered by `settings`' row editor for **every** `json` setting (a secret
   * is a type of its own and never one), in the place where the JSON box would
   * be. Props: {@link SettingsSettingEditorZoneProps}. The module that declared
   * the setting contributes the form and narrows itself with
   * `match: { settingCode: '…' }`; `settings` names no contributor and gains no
   * edge. The first contributor is `returns`' form for `returns.return_address`.
   *
   * **The contributor reports, the host saves** — the contract of
   * `settings.setting.input`. The form calls `onChange` with the next value and
   * never writes through an API of its own, so the row's draft, the page's one
   * Save and the settings write path (its type checks, the owning module's
   * write validator, the audit) are unchanged. A refused save's
   * `details[].path` come back as `errors`, keyed by path.
   *
   * Unlike `settings.setting.input` it is editable in a sales-channel view: a
   * structured setting may differ per channel, and `channelCode` says which
   * value is shown.
   *
   * **The JSON box stays** where no form can show the stored value without
   * losing part of it: with nothing contributed, when the stored text is not a
   * JSON object (or nothing), and when the form calls `onUnsupportedValue`
   * because the object is not one it edits. A stored value is never replaced
   * unseen.
   */
  'settings.setting.editor',
  /**
   * The panels other modules add about a Task, last in its sidebar.
   *
   * Mounted **once** per Task, as the last section of the screen's sidebar
   * card (issue #1524, UX audit 2026-11-17 WORK-02): every contribution is a
   * **section** of that card — an `EditorSection` takes the zone's
   * `chrome="section"` — never a card in a card, and it has a sidebar's
   * width. An empty zone renders nothing at all, so the screen is identical
   * to one without the member. Props: {@link TaskDetailZoneProps}, the Task's
   * id and nothing else (Z3).
   *
   * The first contributor is `projects`' Project panel
   * (`specs/163-projects-and-tasks/contracts/admin-surfaces.md` §3); `tasks`
   * names no contributor and gains no edge.
   *
   * This is the Task's **sidebar** zone, the twin of `order.detail.sidebar`
   * and `opportunity.detail.sidebar`; it keeps its `.after` name because a
   * rename is a removal, breaking for contributors (issue #1452).
   */
  'task.detail.after',
  /**
   * The tabs other modules add to the Task detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `tasks` draws the strip,
   * splices the contributed run between `attachments` and its last tab,
   * `history` (the audit trail), and owns `?tab=`; the contributions order
   * themselves by weight, then module id. The screen's own tabs are reserved
   * by the zone's {@link RECORD_TAB_HOSTS} declaration.
   *
   * Mounted **once** per Task. Props: {@link TaskDetailZoneProps}, the Task's
   * id and nothing else (Z3). A panel here is layer 1: it saves its own data
   * through its own module's route and Command, immediately, as the screen's
   * own inline edits do. `tasks` names no contributor and gains no edge.
   */
  'task.detail.tabs',
  /**
   * The stack of panels a Project's detail screen ends with (issue #1905).
   *
   * Mounted **once** per Project, after the card that holds its tabs, on
   * `order.detail.after`'s terms and for its reasons: every contribution
   * renders its own card, the host puts no chrome around the zone, and an
   * empty zone renders nothing at all, so the screen is identical to one
   * without the member. Props: {@link ProjectDetailZoneProps}, the Project's
   * id and nothing else (Z3).
   *
   * Content about the record that needs the page's width; a short fact list
   * belongs in `project.detail.sidebar`, and a whole view of its own — a
   * button in the tab strip and one panel — is a tab of `project.detail.tabs`.
   * No contributor yet; `projects` names none and gains no edge.
   *
   * The owner question this comment used to record — whether the Project's
   * tab strip takes contributed tabs at all
   * (`specs/183-record-tab-contributions/research.md` said it did not) — is
   * answered by `specs/197-universal-record-tabs/` (FR-022, WP-8): it does,
   * through `project.detail.tabs`, not through this member.
   */
  'project.detail.after',
  /**
   * The Project detail's sidebar card (issue #1905).
   *
   * Mounted **once** per Project, on `order.detail.sidebar`'s terms and for its
   * reasons: every contribution is a **section** of one card — an
   * `EditorSection` takes the zone's `chrome="section"` — never a card in a
   * card, at a sidebar's width (20rem), and the host draws the sidebar column
   * only while `useAdminZone(name, props).length > 0`, so with nothing
   * contributed the screen is the single column it was. Props:
   * {@link ProjectDetailZoneProps}, the Project's id and nothing else (Z3).
   *
   * No contributor yet; `projects` names none and gains no edge.
   */
  'project.detail.sidebar',
  /**
   * The tabs other modules add to the Project detail's tab strip — a
   * **record-tab zone** ({@link RECORD_TAB_ZONE_NAMES};
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7 – RT14).
   *
   * Each contribution is a whole tab — a button with a label and an optional
   * count, plus one panel — declared with `recordTabComponent` and carrying
   * {@link RecordTabDeclarationSchema} data in `tab`. `projects` draws the
   * strip, splices the contributed run before its last tab, `history` (the
   * audit trail), and owns `?tab=`; the contributions order themselves by
   * weight, then module id. The screen's own tabs are reserved by the zone's
   * {@link RECORD_TAB_HOSTS} declaration.
   *
   * Mounted **once** per Project. Props: {@link ProjectDetailZoneProps}, the
   * Project's id and nothing else (Z3). A panel here is layer 1: it saves its
   * own data through its own module's route and Command, immediately, as the
   * screen's own inline edits do. `projects` names no contributor and gains no
   * edge.
   */
  'project.detail.tabs',
  /**
   * The **body** of the signed-in admin's Profile *Security* tab
   * (`/profile/security`) — issue #1519 (UX audit SHELL-11, DEC-02): personal
   * two-step verification is about the admin's own account, so it lives under
   * Profile rather than in a sidebar section about the platform.
   *
   * Mounted **once**, by `admin-shell`'s `ProfilePage`, and named from the
   * host's own word for the place (Z14). The host keeps the tab strip and the
   * tab's label and stops knowing which module fills it, on
   * `order.detail.payment`'s terms: the tab is shown by
   * `useAdminZone(name, props).length > 0`, which has already applied both
   * presence axes and the contributor's permission, so with `mfa` off there is
   * no tab and `/profile/security` falls back to the profile.
   *
   * **No save session, on purpose.** The contribution's every write — enabling,
   * confirming, regenerating recovery codes, switching off — is an immediate
   * write confirmed with a one-time code, which cannot be staged into a Save;
   * and the tab is a separate view from the profile form, whose one Save covers
   * only that form. Props: {@link ProfileSecurityZoneProps}.
   */
  'profile.security',
  /**
   * A role's row in the role list (`admin_users`' `AdminRolesPage`): extra facts about the role
   * shown under its name and code — `specs/202-product-visibility-rules/` FR-024, research R-14.
   *
   * Mounted **once per role row**, inside the row's button, so a contribution renders **text
   * only**: no link, button or other control (a control inside a button is nested interactive
   * content). Read-only; it writes nothing, so it carries no save session. Props:
   * {@link AdminRoleZoneProps}.
   */
  'admin_users.roles.list.columns',
  /**
   * Beside the role editor's form (`admin_users`' `AdminRolesPage`): panels about the open role
   * that other modules own — `specs/202-product-visibility-rules/` FR-024, research R-14.
   *
   * Mounted **once** per open, saved role (never for a role not yet created). Read-only: a
   * contribution links to its own screen to change anything, so the editor's one Save is
   * unaffected and the zone carries no save session. Props: {@link AdminRoleZoneProps}.
   */
  'admin_users.roles.editor.aside',
  /**
   * Beside the role editor's permission list (`admin_users`' `AdminRolesPage`): a note about what
   * the codes currently ticked do in another module — issue #3238.
   *
   * Mounted for a saved role and for one not yet created, with the codes the draft holds, and not
   * while the role has full access. Read-only text: it writes nothing and carries no save
   * session. Props: {@link AdminRolePermissionsZoneProps}.
   */
  'admin_users.roles.editor.permissions',
])

export type AdminZoneName = z.infer<typeof AdminZoneNameSchema>;

/**
 * The members of {@link AdminZoneNameSchema} that are **record-tab zones**
 * (`specs/183-record-tab-contributions/` research R1): their contributions
 * are whole tabs of a host's record tab strip, not panels of a stack.
 *
 * Closed and exported, so the contribution schema (tab data required here and
 * forbidden elsewhere) and the kit's helper types (`zoneComponent` refuses
 * these, `recordTabComponent` takes nothing else) tell the two kinds apart
 * from one list rather than from a second registry. One member per host
 * screen, named `<host>.<screen>.tabs` from the host's own word for the
 * screen: `.detail.tabs` for a detail screen, `product.editor.tabs` for the
 * product editor (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md`
 * RT8, replacing 183's RT1 naming; Z13, Z14). Every member has a
 * {@link RECORD_TAB_HOSTS} declaration, added in the same merge request.
 */
export const RECORD_TAB_ZONE_NAMES = [
  'opportunity.detail.tabs',
  'product.editor.tabs',
  'organization.detail.tabs',
  'customer.detail.tabs',
  'order.detail.tabs',
  'quote_request.detail.tabs',
  'project.detail.tabs',
  'task.detail.tabs',
] as const satisfies readonly AdminZoneName[];

/** A zone whose contributions are whole tabs of the host's record tab strip. */
export type RecordTabZoneName = (typeof RECORD_TAB_ZONE_NAMES)[number];

/** Whether `zone` is a record-tab zone. */
export function isRecordTabZoneName(zone: string): zone is RecordTabZoneName {
  return (RECORD_TAB_ZONE_NAMES as readonly string[]).includes(zone);
}

/**
 * What a host publishes about its record tab strip
 * (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT7,
 * data-model §1, FR-002). It is data, so the kit reads the reserved ids from
 * it without the host passing them, and `check:admin-zones` can see a
 * contribution that collides with a host tab before anything runs.
 */
export interface RecordTabHostDeclaration {
  /** The module that renders the strip — informational, and for the checks. */
  readonly hostModule: string;
  /**
   * The host's own tab ids and every retired alias it still redirects. Never a
   * contributed id: a contribution claiming one is not drawn. Each is a plain
   * tab id (`^[a-z][a-z0-9-]{0,31}$`). A host that adds a tab of its own, or
   * retires one into an alias, adds the id here in the same merge request
   * (FR-024).
   */
  readonly reservedIds: readonly string[];
  /** Where an unknown or hidden `?tab=` lands. A member of `reservedIds`. */
  readonly defaultTab: string;
  /**
   * Layer 2a (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P1, FR-030): `true` when the host runs one Save and its zone props carry
   * `saveSession: EditorSaveSessionHandle`, so a contributed panel may join
   * that Save through `useSaveParticipant`. Absent or `false` on a host with no
   * session; a contributed panel there writes immediately (RT13). A type test
   * holds this flag equal to the props carrying the handle.
   */
  readonly saveSession?: boolean;
  /**
   * Layer 2b (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P1, P4, FR-050): the declared forms whose slot fields a contributor may
   * anchor to its own tab here, `{ tab, position }`. A host lists a form only
   * when it renders `renderPanel(id)` inside that form's `DeclaredFormProvider`,
   * so the kit's `ContributedTabFields` finds it, and the slot values ride in
   * the host's one request. Absent: no slot field may anchor to a tab here.
   */
  readonly slotForms?: readonly string[];
  /**
   * Layer 2b (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P1, P3, FR-040): the editor scope levels the host edits at, `global`
   * included. Absent, the host is not scoped and a contribution to its zone
   * declares no `scopes`. Present, a contribution may declare `tab.scopes`, a
   * subset of these that includes `global`, and the host shows its global-only
   * notice instead of the panel at a level outside it.
   */
  readonly scopeLevels?: readonly ScopeRef['level'][];
}

/**
 * One {@link RecordTabHostDeclaration} per member of
 * {@link RECORD_TAB_ZONE_NAMES}: a member without a declaration, or a
 * declaration without a member, does not type-check.
 *
 * Each host also holds a unit test asserting that its own tab constants equal
 * its declaration's `reservedIds` and `defaultTab`.
 */
export const RECORD_TAB_HOSTS = {
  // `customers`' `CUSTOMER_TAB_IDS` and `DEFAULT_TAB_ID`
  // (`packages/modules/customers/src/admin/lib/customer-detail-tabs.ts`).
  'customer.detail.tabs': {
    hostModule: 'customers',
    reservedIds: ['profile', 'activity', 'history'],
    defaultTab: 'profile',
    saveSession: true,
    slotForms: ['customer_account.edit'],
  },
  'opportunity.detail.tabs': {
    hostModule: 'crm',
    reservedIds: ['overview', 'links', 'events', 'notes', 'messages', 'attachments', 'history'],
    defaultTab: 'overview',
  },
  // `catalog`'s `TAB_IDS`, then the retired aliases of its `REMOVED_TABS`
  // (issue #1510: `attachments` lands on Media, `scopes` opens the Scope map).
  'product.editor.tabs': {
    hostModule: 'catalog',
    reservedIds: [
      'details',
      'attributes',
      'pricing',
      'variants',
      'composite',
      'media',
      'inventory',
      'links',
      'channels',
      'seo',
      'attachments',
      'scopes',
    ],
    defaultTab: 'details',
    saveSession: true,
    // The editor's scope switcher: Global, a channel, a channel and a language (feature 174).
    scopeLevels: ['global', 'channel', 'channel_language'],
    slotForms: ['product.edit'],
  },
  // `organizations`' `ORGANIZATION_TAB_IDS`; Overview is the bare address.
  'organization.detail.tabs': {
    hostModule: 'organizations',
    reservedIds: ['overview', 'members', 'commerce', 'tax', 'sales', 'history'],
    defaultTab: 'overview',
    saveSession: true,
    slotForms: ['organization.edit'],
  },
  // `orders`' `ORDER_TAB_IDS`; Overview is the bare address.
  'order.detail.tabs': {
    hostModule: 'orders',
    reservedIds: ['overview', 'payment', 'delivery', 'comments'],
    defaultTab: 'overview',
  },
  // `quote_requests`' `RFQ_TAB_IDS`; the screen redirects no retired alias.
  'quote_request.detail.tabs': {
    hostModule: 'quote_requests',
    reservedIds: ['overview', 'modify', 'history'],
    defaultTab: 'overview',
  },
  // `projects`' `PROJECT_TABS` ids, in their order; the screen redirects no retired alias.
  'project.detail.tabs': {
    hostModule: 'projects',
    reservedIds: [
      'overview',
      'stages',
      'tasks',
      'links',
      'stage-history',
      'notes',
      'messages',
      'attachments',
      'history',
    ],
    defaultTab: 'overview',
  },
  // `tasks`' `TASK_TABS`, in their order; the screen redirects no retired alias.
  'task.detail.tabs': {
    hostModule: 'tasks',
    reservedIds: ['comments', 'attachments', 'history'],
    defaultTab: 'comments',
  },
} as const satisfies Record<RecordTabZoneName, RecordTabHostDeclaration>;

// ---------------------------------------------------------------------------
// Zone props
// ---------------------------------------------------------------------------

/**
 * The host editor's save session, as a zone contribution sees it (feature 180,
 * `specs/180-one-save-zone-editors/contracts/save-participation.md` §1, FR-002).
 *
 * **Opaque, and carrying no function, on purpose.** The host's
 * `SaveSessionProvider` (`@endora-commerce/admin-kit/lib`) creates it, keeps it
 * stable for the session's life — so `AdminZone`'s per-factory lazy components
 * do not remount — and resolves it back to the live session when a
 * contribution calls `useSaveParticipant(handle, …)`. A function-typed member
 * here would pull React's types into this package.
 *
 * It is a prop of exactly the zones whose host editor has one Save covering its
 * panels (`spec.md` § *Editors that adopt the one Save*). A zone without it
 * offers no session, so a contribution there that tries to take part is a
 * `tsc` error rather than a draft nothing ever saves.
 */
export interface EditorSaveSessionHandle {
  readonly sessionId: string;
}

/** A zone mounted once per product editor. */
export interface ProductEditorZoneProps {
  readonly productId: string;
  /** Feature 180 — the product editor's one Save (FR-002). */
  readonly saveSession: EditorSaveSessionHandle;
}

/**
 * The product editor's record-tab zone, `product.editor.tabs`
 * (`specs/197-universal-record-tabs/` data-model §3, FR-007).
 *
 * The product's id, and what a contributed tab may narrow on or needs to
 * render: the product's type, as a string so `match` can compare it, the
 * scope the editor is at, and the editor's save session. A panel reads
 * everything else through routes of its own module; the host hands over none
 * of its data.
 */
export interface ProductEditorTabZoneProps {
  readonly productId: string;
  /**
   * `simple`, `configurable`, `grouped`, `bundle`, … — the product's type, for
   * `match: { productType: … }`. Empty until the editor has read the product,
   * so a contribution narrowed to a type is drawn only once it is known.
   */
  readonly productType: string;
  /**
   * The editor scope (Global, a channel, or a channel and a language). A tab
   * that is the same at every scope may ignore it; one that is not decides
   * what it shows here.
   */
  readonly scope: ScopeRef;
  /**
   * The editor's one Save (spec 197 layer 2a, FR-030): a panel that passes it to
   * `useSaveParticipant` takes part in it; the session belongs to the editor scope.
   */
  readonly saveSession: EditorSaveSessionHandle;
}

/**
 * The product editor's SEO zone (feature 174, `contracts/editor-ui.md` §5): the editor scope,
 * the SEO block of the scoped-values read, and the staging callback into catalog's one Save.
 */
export interface ProductEditorSeoZoneProps {
  readonly productId: string;
  readonly scope: ScopeRef;
  /** "Global", "<channel>" or "<channel> · <language>", already translated. */
  readonly scopeLabel: string;
  /** The scope one level up, already translated; `null` at Global. */
  readonly parentScopeLabel: string | null;
  readonly view: ScopedValuesData['seo'];
  /** The staged SEO cells, keyed by field (`title`, `description`, …). */
  readonly staged: ReadonlyMap<string, ScopedWriteOp<string>>;
  onStage(field: string, op: ScopedWriteOp<string> | undefined): void;
  readonly readOnly: boolean;
  /** Field → translated error message from the last save. */
  readonly errors: Readonly<Record<string, string>>;
  /**
   * The product's scope version (`scoped-values-api.md` R7) of the editor's last read, Save or
   * copy; `null` before the first read. A change means saved values moved, so the zone re-reads
   * what it derives from them.
   */
  readonly version: string | null;
}

/**
 * A zone mounted once on the delivery-methods list, carrying nothing.
 *
 * Empty **by measurement, not by omission**: the host renders one card per
 * shipping integration and has no identifier to name one by — a contributor is
 * the integration. Declared as a named interface rather than as `object`
 * inline so the map's entry reads like every other one and so a prop this zone
 * later needs has one place to arrive.
 */
export interface DeliveryMethodIntegrationsZoneProps {}

/** The payment-method integrations mount carries no host-owned data. */
export interface PaymentMethodIntegrationsZoneProps {}

/** The products list's header-actions mount carries no host-owned data. */
export interface ProductListActionsZoneProps {}

/**
 * The Profile *Security* tab carries no host-owned data: its subject is the
 * signed-in admin, whom every contributor already reads from the session.
 */
export interface ProfileSecurityZoneProps {}

/**
 * A zone mounted once at the end of the invoice detail's totals column.
 *
 * Three props and not just the id, read off the one contribution's declared
 * signature rather than from the rule of thumb that a detail member carries
 * its entity's id: `kind` decides whether a KSeF panel applies at all (a
 * proforma is never filed) and `ksefReferenceNumber` is the invoice's own
 * stored reference, which the contributor shows until its first submission
 * carries one. Both are already loaded by the host — the mount costs no
 * request — and neither is `ksef`'s to fetch.
 */
export interface InvoiceDetailZoneProps {
  readonly invoiceId: string;
  /** `proforma` | `invoice` | `correction` — {@link InvoiceKind}. */
  readonly kind: InvoiceKind;
  readonly ksefReferenceNumber: string | null;
}

/**
 * A zone mounted once at the end of the category editor's form, before its save
 * row (feature 180, FR-052).
 *
 * The category's id, the editor's Save, and a way to open another category in
 * the editor. `price_lists`' `DisplayModeOverrideRow` takes a scope and a target
 * id, and the scope is the contributor's constant — `catalog`'s editor is always
 * editing a category. `openCategory` serves a contributor that links to other
 * categories, as `sales_channels`' channel membership does from
 * `category.editor.immediate` (issue #2680).
 */
export interface CategoryEditorZoneProps {
  readonly categoryId: string;
  /** Feature 180 — the category editor's Save (FR-002, FR-050). */
  readonly saveSession: EditorSaveSessionHandle;
  /**
   * Issue #2680 — opens that category in the editor, through the editor's unsaved-changes
   * guard. A link a contributor renders to another category calls this instead of navigating,
   * and carries `data-own-unsaved-guard` so the operator is asked once, by the editor. Optional:
   * a host that cannot open a category in place leaves it out, and the contributor links to the
   * category tree instead.
   */
  readonly openCategory?: (categoryId: string) => void;
}

/**
 * A zone mounted once after the category editor's Save row, for the sections that write at once
 * (issue #2680, part 3b): the category editor's props without the save session, which such a
 * section never joins.
 */
export type CategoryEditorImmediateZoneProps = Omit<CategoryEditorZoneProps, 'saveSession'>;

/**
 * A zone mounted once on the category content screen, around one language's
 * Page Builder document.
 *
 * The document is `unknown` on both sides of the seam, as it is in
 * `cmsContentEnvelopeSchema`: the tree is the editor's own wire format, and a
 * host that typed it would be pinning a contributor's library version. The
 * host re-mounts the zone per language (`language` changes with the tab), so a
 * contributor may treat `data` as the document's initial value for that
 * language and report every edit through `onChange`.
 */
export interface CategoryContentEditorZoneProps {
  readonly categoryId: string;
  /** The content language being edited — a key of the stored envelope. */
  readonly language: string;
  /** That language's Page Builder document, or `null` when none is stored. */
  readonly data: unknown;
  /** Reports the edited document. The host saves; the contributor never does. */
  readonly onChange: (data: unknown) => void;
}

/**
 * A zone mounted on the filter landing page editor, around one slot's Page
 * Builder document in one language (`specs/218-filter-landing-pages/`
 * `contracts/admin-api.md` §6).
 *
 * {@link CategoryContentEditorZoneProps}' terms plus the slot: the document is
 * `unknown` on both sides of the seam, the host re-mounts the zone per language
 * and slot, and the host holds the draft and saves both documents with the rest
 * of the page in one request.
 */
export interface FilterLandingPageContentEditorZoneProps {
  /** The landing page, or `null` while it is being created. */
  readonly landingPageId: string | null;
  /** Which of the version's two documents: above the product grid or below it. */
  readonly slot: 'intro' | 'footer';
  /** The content language of the version being edited. */
  readonly language: string;
  /** That slot's Page Builder document, or `null` when none is stored. */
  readonly data: unknown;
  /** Reports the edited document. The host saves; the contributor never does. */
  readonly onChange: (data: unknown) => void;
}

/**
 * A zone mounted once on the product content screen, around one content
 * attribute's Page Builder document in one language.
 *
 * {@link CategoryContentEditorZoneProps}' terms: the document is `unknown` on
 * both sides of the seam, the host re-mounts the zone per language, and the
 * contributor reports every edit through `onChange` and never saves.
 */
export interface ProductContentEditorZoneProps {
  readonly productId: string;
  /** The content attribute being edited (its immutable key). */
  readonly attributeKey: string;
  /** The content language being edited — a key of the stored envelope. */
  readonly language: string;
  /** That language's Page Builder document, or `null` when none is stored. */
  readonly data: unknown;
  /** Reports the edited document. The host saves; the contributor never does. */
  readonly onChange: (data: unknown) => void;
}

/**
 * A zone mounted once below the sales-channel editor's identity form.
 *
 * The channel's **id**, not its code: every route the one contribution calls is
 * `/api/v1/admin/sales-channels/:channelId/warehouses`, and `channelId` there
 * is the id. The host has both loaded, so the mount costs no request.
 */
export interface SalesChannelEditorZoneProps {
  readonly channelId: string;
  /** Feature 180 — the identity form's Save (FR-002, FR-070). */
  readonly saveSession: EditorSaveSessionHandle;
}

/** A role-screen zone: the role it is about (`admin_users.roles.*`, spec 202 R-14). */
export interface AdminRoleZoneProps {
  readonly roleId: string;
}

/** Props of `admin_users.roles.editor.permissions` — issue #3238. */
export interface AdminRolePermissionsZoneProps {
  /** The permission codes ticked in the editor, saved or not, sorted. */
  readonly permissions: readonly string[];
}

/**
 * A zone mounted once at the end of an organization's detail screen.
 *
 * The organization's own id and nothing else, which is the union of what the
 * four contributions read: three of them take an entity id and their own
 * constant scope, and the fourth — `carts`' approval policy — reads its own
 * initial state from a route of its own rather than taking the boolean the
 * host used to pass (§10.5). A prop only one contributor wants is a prop the
 * other three would have to be given a reason for (Z3).
 *
 * Also the props of `organization.detail.tabs`, the tabs other modules add to
 * that screen's strip (`specs/197-universal-record-tabs/` data-model §3, layer
 * 2a): a contributed panel may join the same one Save.
 */
export interface OrganizationDetailZoneProps {
  readonly organizationId: string;
  /** Feature 180 — the organization screen's one Save (FR-002, FR-060). */
  readonly saveSession: EditorSaveSessionHandle;
  /**
   * How many times the page has changed the organization's addresses since it opened (issue #1294).
   * A panel that lists them reads them again when it changes; absent where the host passes none.
   */
  readonly addressesRevision?: number;
}

/**
 * A zone mounted once on an organization detail's Overview tab, under the
 * moderation panel unless the organization is active, and first on the tab
 * when it is (`organization.detail.overview`, issue #2550).
 *
 * {@link OrganizationDetailZoneProps} plus the organization's current status:
 * the one fact a panel there needs to decide whether it has anything to say —
 * a contribution about a registration under review renders only while the
 * status is `pending_verification`. The host passes the status it shows, so
 * after a moderation decision the panel renders again with the new one.
 */
export interface OrganizationDetailOverviewZoneProps extends OrganizationDetailZoneProps {
  /** The organization's current status, as the page shows it. */
  readonly status: OrganizationStatus;
}

/**
 * A zone mounted once as the body of an organization detail's Sales tab.
 *
 * The organization's id and nothing else. Not {@link OrganizationDetailZoneProps}:
 * the Sales tab is outside the Commerce tab's one Save, so the mount carries no
 * save session and a contribution that reaches for one is a `tsc` error.
 */
export interface OrganizationDetailSalesZoneProps {
  readonly organizationId: string;
}

/**
 * A zone mounted once at the end of a customer's detail screen.
 *
 * The customer's own id, on the same terms as its organization twin. Not
 * aliased to {@link OrganizationDetailZoneProps} and not merged with it: the
 * prop is named for the entity the mount carries, and the two members are two
 * places (Z13).
 *
 * Also the props of `customer.detail.tabs`, the tabs other modules add to that
 * screen's strip (`specs/197-universal-record-tabs/` data-model §3, layer 2a):
 * a contributed panel may join the same one Save.
 */
export interface CustomerDetailZoneProps {
  readonly customerId: string;
  /** Feature 180 — the customer screen's one Save (FR-002, FR-060). */
  readonly saveSession: EditorSaveSessionHandle;
}

/** The zones in the dialogs that delete a customer and remove a member: `customer.delete.choices`, `organization.member.remove.choices`. */
export interface CustomerDeleteChoicesZoneProps {
  readonly customerId: string;
  /** The dialog's one confirm button: the deletion first, then every staged choice. */
  readonly saveSession: EditorSaveSessionHandle;
}

/**
 * A zone mounted once as the body of the order detail's Payment tab.
 *
 * The order's own id and nothing else, which is what the one contribution
 * reads: the panel fetches the order's payments and its invoices from two
 * routes that take an order id, and it owns both requests.
 *
 * Also the props of `order.detail.tabs`, the tabs other modules add to that
 * screen's strip (`specs/197-universal-record-tabs/` data-model §3): the screen
 * has no Save, so a contributed panel carries no save session.
 */
export interface OrderDetailZoneProps {
  readonly orderId: string;
}

/**
 * A zone mounted once per quote request on its detail screen: at its end
 * (`quote_request.detail.after`), in its sidebar card, or as a tab of its
 * strip (`quote_request.detail.tabs`).
 *
 * The request's own id and nothing else: a contribution reads what it shows
 * through routes of its own, and the host hands over none of its data.
 */
export interface QuoteRequestDetailZoneProps {
  readonly quoteRequestId: string;
}

/**
 * `quote_request.detail.sidebar` alone (`specs/219-quote-base-document/`, research
 * R-10): beside the request's id, the id of the quote it is based on — passed
 * only when the reader may read that quote, absent otherwise. The other two
 * quote zones keep {@link QuoteRequestDetailZoneProps}.
 *
 * `quoteRequestVersion` is the request's version on screen: it grows when the
 * screen writes the request or re-reads it changed, so a panel that shows what
 * follows from the request knows to read again.
 */
export interface QuoteRequestDetailSidebarZoneProps extends QuoteRequestDetailZoneProps {
  readonly baseQuoteRequestId?: string;
  readonly quoteRequestVersion?: number;
}

/**
 * The create screen of a quote request opened from another record
 * (`quote_request.create.origin`): the origin's type and id, exactly as the
 * screen was handed them and as it will send them on the create request. No
 * request id exists yet, and the host reads neither value.
 */
export interface QuoteRequestCreateOriginZoneProps {
  readonly originType: string;
  readonly originId: string;
}

/**
 * A zone mounted once per Opportunity, at the end of its detail screen.
 *
 * The Opportunity's own id and nothing else: a contribution reads what it
 * shows through routes of its own, and the host hands over none of its data.
 */
export interface OpportunityDetailZoneProps {
  readonly opportunityId: string;
}

/**
 * A zone mounted once per Task, last in its detail screen's sidebar
 * (`task.detail.after`), or as a tab of its strip (`task.detail.tabs`,
 * `specs/197-universal-record-tabs/` WP-9).
 *
 * The Task's own id and nothing else: a contribution reads what it shows
 * through routes of its own, and the host hands over none of its data.
 */
export interface TaskDetailZoneProps {
  readonly taskId: string;
}

/**
 * A zone mounted once per Project — after its tabs, or in its sidebar (issue
 * #1905), or as a tab of its strip (`project.detail.tabs`,
 * `specs/197-universal-record-tabs/` WP-8).
 *
 * The Project's own id and nothing else: a contribution reads what it shows
 * through routes or ports of its own, and the host hands over none of its
 * data — not the Project's Organizations either, which a contribution reads
 * through `projectReadPort` or a route of its own, under the reader's access.
 */
export interface ProjectDetailZoneProps {
  readonly projectId: string;
}

/**
 * A zone mounted once per shipment attempt on the order detail's Delivery tab.
 *
 * Five props, and the last two are here **because a contribution matches on
 * them**. `match` compares by string value against the mount's props and a key
 * the props do not carry never agrees, so a `providerCode` or a `status` left
 * out of this interface would hide its contribution rather than widen it — the
 * one way this conversion can regress in silence, and a `tsc` error at the
 * mount rather than at the declaration.
 *
 * `providerCode` is nullable because an attempt the carrier never answered has
 * no provider envelope, and a `null` there is the fail-closed direction: no
 * carrier's contribution agrees with it.
 */
export interface OrderShipmentRowZoneProps {
  readonly orderId: string;
  readonly shipmentId: string;
  /** The order's delivery-method code, e.g. `dhl_parcel_courier`. */
  readonly deliveryMethodCode: string;
  /**
   * Which carrier opened *this attempt*, from the adapter's own envelope —
   * `inpost`, `dhl_parcel`, or `null` when nothing was recorded.
   *
   * A provider code and not a module id: they coincide for both carriers today
   * and the string is data the adapter deposited, which is why
   * `check:admin-zones` reads it as neither.
   */
  readonly providerCode: string | null;
  /** {@link ShipmentStatus} — the attempt's own state, matched on. */
  readonly status: ShipmentStatus;
}

/**
 * A zone mounted once in the footer action bar of the order detail's Delivery
 * tab.
 *
 * The **latest** attempt and not the list: every action a carrier offers here
 * acts on the most recent attempt, which is the only one an operator can still
 * do anything about, and the host already computes it. Both latest fields are
 * nullable for an order with no attempt yet — a contributor that needs one
 * renders nothing, which it decides for itself rather than through `match`,
 * because `match` compares strings and has no negation.
 */
export interface OrderShipmentsActionsZoneProps {
  readonly orderId: string;
  /** The order's delivery-method code, which is what `dhl_parcel` matches on. */
  readonly deliveryMethodCode: string;
  readonly latestShipmentId: string | null;
  /** {@link ShipmentStatus} of the latest attempt, or `null` when there is none. */
  readonly latestStatus: ShipmentStatus | null;
}

/**
 * A zone mounted on the order-entry tab strip, carrying nothing.
 *
 * Empty **by measurement, not by omission**, on
 * {@link DeliveryMethodIntegrationsZoneProps}' terms: the contributions *are*
 * the tabs, and the host has no identifier to name one by — it is a switch
 * between two entry modes, not a view of an entity. Declared as a named
 * interface rather than inline so the map's entry reads like every other one.
 */
export interface OrderEntryTabsZoneProps {}

/**
 * A zone mounted on the invoice-ledger section strip, carrying nothing.
 *
 * Empty on {@link OrderEntryTabsZoneProps}' terms: the contributions are the
 * tabs, and the host has no entity id to pass.
 */
export interface LedgerSectionTabsZoneProps {}

/**
 * A zone mounted below one setting's field on the Settings screen.
 *
 * `settingCode` and `ownerModule` are props **because they are matched on**:
 * `match` compares by string value and a key the props do not carry never
 * agrees.
 *
 * `draftText` is what is in the field **now**, saved or not, and `dirty` says
 * which — so a contribution can follow the operator's typing and must say, in
 * words, when what it shows is not yet in force.
 */
export interface SettingsSettingAfterZoneProps {
  /** The row's setting code, e.g. `seo.robots_txt_custom`. Matchable. */
  readonly settingCode: string;
  /** The module that declared the setting. Matchable. */
  readonly ownerModule: string;
  /** The sales channel being edited, or `null` for the all-channels value. */
  readonly channelCode: string | null;
  /** The field's current text, saved or not, for a string-typed setting; `null` otherwise. */
  readonly draftText: string | null;
  /** Whether `draftText` differs from what is stored. */
  readonly dirty: boolean;
}

/**
 * The control that edits one reference setting on the Settings screen.
 *
 * `settingCode`, `ownerModule` and `referenceSource` are props **because they
 * are matched on**. `multiple` follows the value type: `true` for a
 * `string_list` (an ordered list of keys), `false` for a `string` (one key,
 * `''` = none). Stored keys are data, never markup, and never a label: a key
 * the source cannot resolve is shown as unavailable, not as the key.
 */
export interface SettingsSettingInputZoneProps {
  /** The row's setting code. Matchable. */
  readonly settingCode: string;
  /** The module that declared the setting. Matchable. */
  readonly ownerModule: string;
  /** The source the keys name, e.g. `catalog.attribute`. Matchable. */
  readonly referenceSource: string;
  /** The manifest's opaque narrowing for a single reference (e.g. `single_select`), or `null`. */
  readonly referenceFilter: string | null;
  /** `true` for a `string_list` setting, `false` for a `string` one. */
  readonly multiple: boolean;
  /** The draft: a key (`''` = none) when not `multiple`, the ordered keys when `multiple`. */
  readonly value: string | readonly string[];
  /** Reports the next value; the host keeps it as the row's draft and saves it. */
  readonly onChange: (next: string | readonly string[]) => void;
  /** No `settings:write`, a switched-off owner, or a sales-channel view: show, do not edit. */
  readonly readOnly: boolean;
  /** The id of the row's description, for `aria-describedby`, or `undefined`. */
  readonly describedById: string | undefined;
}

/**
 * The form that edits one structured (`json`) setting on the Settings screen.
 *
 * `settingCode` and `ownerModule` are props **because they are matched on**.
 * `value` is the parsed draft — what is in the row now, saved or not — and is
 * always a JSON object, or `null` when nothing is stored: the host shows the
 * JSON box for any other value and never mounts the form with it.
 */
export interface SettingsSettingEditorZoneProps {
  /** The row's setting code, e.g. `returns.return_address`. Matchable. */
  readonly settingCode: string;
  /** The module that declared the setting. Matchable. */
  readonly ownerModule: string;
  /** The sales channel whose value is shown and edited, or `null` for the whole shop's. */
  readonly channelCode: string | null;
  /** The draft, parsed: a JSON object, or `null` when nothing is stored. */
  readonly value: Readonly<Record<string, unknown>> | null;
  /** Reports the next value; the host keeps it as the row's draft and saves it. */
  readonly onChange: (next: Readonly<Record<string, unknown>>) => void;
  /** No `settings:write`, or a switched-off owner: show, do not edit. */
  readonly readOnly: boolean;
  /** The id of the row's description, for `aria-describedby`, or `undefined`. */
  readonly describedById: string | undefined;
  /**
   * What the last refused save of this row said, by field: each `details[].path` of a `422
   * VALIDATION_FAILED` (`name`, `address.city`) and its `issue`. Empty when the last save went
   * through or none was refused. The issue is the server's text; a form words its own message.
   */
  readonly errors: Readonly<Record<string, string>>;
  /**
   * The form cannot show `value` without losing part of it (a key it does not know, a value of
   * the wrong type). The host then shows the JSON box for this stored value instead of the form,
   * so nothing is overwritten unseen. Call it while rendering nothing for that value.
   */
  readonly onUnsupportedValue: () => void;
}

/** A zone mounted beside one field of the product editor. */
export interface ProductEditorFieldZoneProps {
  readonly productId: string;
  /**
   * `name`, `description`, `categories`, `gallery`, `attachments`, or
   * `attributeValues.<key>`.
   */
  readonly fieldPath: string;
  /**
   * Feature 174 (FR-106) — the editor scope the field is shown at. Optional: a contributor
   * that ignores it keeps working.
   */
  readonly scope?: ScopeRef;
  /**
   * The locales this field is edited in, or `null` for a field that is not
   * language-scoped. Feature 174: the host passes `null` (protection is whole-field, FR-046).
   *
   * The host passes the set; a contributor that wants one control per locale
   * fans out over it. That is what collapses the two `LOCALES.map(...)` loops
   * the product editor used to write around a foreign module's component into
   * one mount, and it is why the parameter is a prop rather than a parameter in
   * the zone name — see the rejection recorded on
   * {@link AdminZoneNameSchema}'s contract.
   */
  readonly languageCodes: readonly string[] | null;
  /** Feature 180 — the product editor's one Save (FR-002). */
  readonly saveSession: EditorSaveSessionHandle;
}

/**
 * The props each zone carries, and the contract both ends are checked against.
 *
 * Declared as a `Record<AdminZoneName, object>`, so a member added to
 * {@link AdminZoneNameSchema} without a props type is a compile error in this
 * package — the half of the two-way refusal that needs no check.
 *
 * **`tsc` at both ends, and nothing at runtime.** The host writes
 * `<AdminZone name="product.editor.field.after" props={{ ... }} />`, generic on
 * the literal name; the contributor writes `zoneComponent('...', () => import(...))`,
 * whose type constrains its module's default export to
 * `ComponentType<AdminZoneProps<...>>`. The registry in the middle stays
 * `unknown` deliberately: both ends are checked against this one map, so the
 * map is the contract and the registry is a courier. A Zod schema parsed by the
 * renderer was rejected — the props flow host to contributor, so a wrong prop
 * is the first-party host's defect and `tsc` has already refused it, while the
 * failure a parse cannot catch (a contributor assuming a prop the zone does not
 * carry) is on the other side of the parse.
 */
export interface AdminZonePropsMap extends Record<AdminZoneName, object> {
  'product.editor.details.before': ProductEditorZoneProps;
  'product.editor.pricing.before': ProductEditorZoneProps;
  'product.editor.field.after': ProductEditorFieldZoneProps;
  'delivery_method.list.integrations': DeliveryMethodIntegrationsZoneProps;
  'payment_method.list.integrations': PaymentMethodIntegrationsZoneProps;
  'product.list.actions': ProductListActionsZoneProps;
  'invoice.detail.after': InvoiceDetailZoneProps;
  'category.editor.after': CategoryEditorZoneProps;
  'category.editor.immediate': CategoryEditorImmediateZoneProps;
  // Reused, not aliased: a props type is the shape the mount carries, and two
  // places in one editor that both carry a product id carry the same shape.
  'product.editor.pricing.after': ProductEditorZoneProps;
  'product.editor.channels': ProductEditorZoneProps;
  'product.editor.seo': ProductEditorSeoZoneProps;
  'product.editor.tabs': ProductEditorTabZoneProps;
  'sales_channel.editor.after': SalesChannelEditorZoneProps;
  'organization.detail.after': OrganizationDetailZoneProps;
  'admin_users.roles.list.columns': AdminRoleZoneProps;
  'admin_users.roles.editor.aside': AdminRoleZoneProps;
  'admin_users.roles.editor.permissions': AdminRolePermissionsZoneProps;
  'organization.detail.overview': OrganizationDetailOverviewZoneProps;
  'organization.detail.sales': OrganizationDetailSalesZoneProps;
  'organization.detail.tabs': OrganizationDetailZoneProps;
  'customer.detail.after': CustomerDetailZoneProps;
  'customer.detail.tabs': CustomerDetailZoneProps;
  'customer.delete.choices': CustomerDeleteChoicesZoneProps;
  'organization.member.remove.choices': CustomerDeleteChoicesZoneProps;
  'order.detail.payment': OrderDetailZoneProps;
  'order.detail.after': OrderDetailZoneProps;
  'order.detail.sidebar': OrderDetailZoneProps;
  'order.detail.tabs': OrderDetailZoneProps;
  'quote_request.detail.after': QuoteRequestDetailZoneProps;
  'quote_request.detail.sidebar': QuoteRequestDetailSidebarZoneProps;
  'quote_request.detail.tabs': QuoteRequestDetailZoneProps;
  'quote_request.create.origin': QuoteRequestCreateOriginZoneProps;
  'opportunity.detail.after': OpportunityDetailZoneProps;
  'opportunity.detail.sidebar': OpportunityDetailZoneProps;
  'opportunity.detail.tabs': OpportunityDetailZoneProps;
  'order.shipment.row.actions': OrderShipmentRowZoneProps;
  'order.shipments.tab.actions': OrderShipmentsActionsZoneProps;
  'order.entry.tabs': OrderEntryTabsZoneProps;
  'ledger.section.tabs': LedgerSectionTabsZoneProps;
  'category.content.editor': CategoryContentEditorZoneProps;
  'product.content.editor': ProductContentEditorZoneProps;
  'filter_landing_page.content.editor': FilterLandingPageContentEditorZoneProps;
  'settings.setting.after': SettingsSettingAfterZoneProps;
  'settings.setting.input': SettingsSettingInputZoneProps;
  'settings.setting.editor': SettingsSettingEditorZoneProps;
  'task.detail.after': TaskDetailZoneProps;
  'task.detail.tabs': TaskDetailZoneProps;
  'project.detail.after': ProjectDetailZoneProps;
  'project.detail.sidebar': ProjectDetailZoneProps;
  'project.detail.tabs': ProjectDetailZoneProps;
  'profile.security': ProfileSecurityZoneProps;
}

/** The props of one zone, by name. */
export type AdminZoneProps<Z extends AdminZoneName> = AdminZonePropsMap[Z];

// ---------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------

/**
 * The data half of a route declaration — everything a generator or a check can
 * read without evaluating the module's UI code.
 *
 * **Owner attribution is not a field.** The module id is the registry entry's
 * key, so a declaration cannot claim to belong to a module other than the one
 * that shipped it — the same reason a packaged migration is attributed to
 * `endora.id` and never to a path segment (D-142). An attribution a module can
 * write is an attribution a module can get wrong.
 */
export const AdminRouteDeclarationSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(255)
    .regex(adminRoutePathRe, 'Admin route must be a leading-slash ASCII path with no query string'),
  requiredPermission: PermissionRequirementSchema.optional(),
  /** Marks the module's landing route, so a nav entry can default to it. */
  index: z.boolean().optional(),
});

/**
 * The data half of a sidebar entry.
 *
 * Deliberately the same five fields `NAV` already carries in
 * `admin/src/components/AppShell.tsx`, so the sidebar renders
 * `[...hostNav, ...registryNav]` through the one existing predicate with no
 * second gate. Issue #230's finding — three surfaces answering the visibility
 * question three ways — does not get a fourth chance.
 */
export const AdminNavDeclarationSchema = z.object({
  to: z
    .string()
    .min(1)
    .max(255)
    .regex(adminRoutePathRe, 'Admin route must be a leading-slash ASCII path with no query string'),
  labelKey: z
    .string()
    .min(1)
    .max(255)
    .regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces'),
  icon: KnownIconNameSchema,
  section: AdminNavSectionNameSchema,
  /** Order within the section. Ties are broken by module id, so it is stable. */
  weight: z.number().int(),
  requiredPermission: PermissionRequirementSchema.optional(),
  /**
   * `specs/209-quote-led-crm/` R-11 — shown only while the surface flag `code` equals `equals`; a
   * flag the session does not carry reads as its declared default, `false` (`surfaceConditionHolds`).
   * The flag must be a boolean setting declared `surfaceFlag: true` (`whenSetting-undeclared`).
   */
  whenSetting: SurfaceSettingConditionSchema.optional(),
});

/**
 * A contributed tab id: lowercase, URL-safe, short — it is part of the host's
 * `?tab=`, so renaming one breaks every link somebody saved.
 *
 * Two shapes are accepted (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md`
 * RT7a, OQ-6 = C): the recommended `<moduleId>.<localId>`, where `<moduleId>`
 * is the contributing module's registry key and `<localId>` a plain id
 * (`quote_requests.notes`), and 183's plain id (`tasks`), which stays valid.
 * Every character is RFC 3986 unreserved, so `URLSearchParams` writes the id
 * unencoded; `:` was rejected because it does not. The schema checks the
 * shape only — whose prefix it is, `check:admin-zones` judges.
 */
const recordTabIdRe = /^(_?[a-z][a-z0-9_]*\.)?[a-z][a-z0-9-]{0,31}$/;

/** A dotted id's module part is unbounded by the pattern; the whole id is not. */
const RECORD_TAB_ID_MAX = 96;

/** The editor scope levels a tab may declare — `ScopeRef['level']`, as data. */
const recordTabScopeLevelSchema = z.enum(['global', 'channel', 'channel_language']);
// `tsc` keeps the enum and `ScopeRef['level']` equal in both directions.
type RecordTabScopeLevel = z.infer<typeof recordTabScopeLevelSchema>;
const scopeLevelsAgree: [RecordTabScopeLevel, ScopeRef['level']] extends [ScopeRef['level'], RecordTabScopeLevel]
  ? true
  : never = true;
void scopeLevelsAgree;

/**
 * The tab a contribution to a record-tab zone adds to the host's strip
 * (`specs/183-record-tab-contributions/data-model.md`, FR-002).
 *
 * Both keys are resolved in the **contributing** module's bundle — the module
 * is the registry entry's key (D-142), never a declared field.
 * `countLabelKey` is a template taking `{label}` and `{count}` that starts
 * with `{label}` (WCAG 2.5.3, as the kit's `TabItem.countLabel`); absent, the
 * kit names a counted tab "<label>, items: <n>".
 */
export const RecordTabDeclarationSchema = z.object({
  id: z
    .string()
    .max(RECORD_TAB_ID_MAX)
    .regex(
      recordTabIdRe,
      'Tab id must be a lowercase URL token of at most 32 characters, optionally prefixed with the module id and a dot',
    ),
  labelKey: z
    .string()
    .min(1)
    .max(255)
    .regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces'),
  countLabelKey: z
    .string()
    .min(1)
    .max(255)
    .regex(translationKeyRe, 'Translation key must be dot-separated camelCase namespaces')
    .optional(),
  /**
   * Layer 2b (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
   * P3, FR-040, FR-041): the editor scope levels the tab's panel supports.
   * Allowed only on a zone whose host declares `scopeLevels`, as a subset of
   * them, and always with `global`, because the host's notice outside them
   * offers *Edit at Global*. Absent, the tab renders at every scope, receives
   * the scope in its props and decides what it shows there.
   */
  scopes: z
    .array(recordTabScopeLevelSchema)
    .readonly()
    .refine((levels) => levels.includes('global'), "A tab's scopes must include 'global'")
    .refine((levels) => new Set(levels).size === levels.length, "A tab's scopes must not repeat a level")
    .optional(),
});

export type RecordTabDeclaration = z.infer<typeof RecordTabDeclarationSchema>;

/**
 * The data half of a contribution into another module's screen.
 *
 * A contribution declares **one** zone, so a component appearing in two zones
 * is two contributions — and only the one that needs narrowing carries a
 * {@link AdminZoneContributionSchema.shape.match}.
 *
 * `tab` is present exactly when the zone is a record-tab zone
 * ({@link RECORD_TAB_ZONE_NAMES}) and absent on every other one (FR-003): a
 * tab declared on a stack zone would render nowhere, and a record tab without
 * one has no label for the host's strip.
 */
export const AdminZoneContributionSchema = z.object({
  zone: AdminZoneNameSchema,
  weight: z.number().int(),
  requiredPermission: PermissionRequirementSchema.optional(),
  /**
   * Narrow this contribution to the mounts whose props agree with every key.
   *
   * The renderer includes the contribution when, for each key, the zone's props
   * carry that key with that value — or with a member of that array. Data only,
   * enumerable, and readable by a check.
   *
   * **It exists for FR-013 and not for tidiness.** One zone is mounted on many
   * screens; without `match` a contributor narrows by returning `null` for the
   * mounts it does not serve, which means its chunk is fetched and evaluated on
   * every one of them. `match` is decided **before** `React.lazy` is touched,
   * so the chunk is never requested. The alternative — a near-identical enum
   * member per case — is the openness the closed enum exists to refuse, wearing
   * a different hat.
   *
   * A key the zone's props do not carry never agrees, so a `match` naming a
   * prop that does not exist hides the contribution rather than widening it.
   */
  match: z
    .record(z.string(), z.union([z.string(), z.array(z.string()).readonly()]))
    .optional(),
  /** The tab this contribution adds — on a record-tab zone, and only there. */
  tab: RecordTabDeclarationSchema.optional(),
  /**
   * `specs/209-quote-led-crm/` R-11 — shown only while the surface flag `code` equals `equals`,
   * decided with presence and permission before any chunk is touched; a flag the session does not
   * carry reads as its declared default, `false` (`surfaceConditionHolds`).
   */
  whenSetting: SurfaceSettingConditionSchema.optional(),
  /**
   * `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` RT17 — this contribution adds
   * no tab of its own: it draws, in its record-tab zone's strip, the visible tabs of the
   * record-tab zone `from`, with props its `resolve` chunk derives from this zone's. Declared with
   * the kit's `recordTabForward()`. One level: a forward of a forward is ignored.
   */
  forward: z.object({ from: z.enum(RECORD_TAB_ZONE_NAMES) }).strict().optional(),
}).superRefine((contribution, context) => {
  const tabZone = isRecordTabZoneName(contribution.zone);
  if (contribution.forward !== undefined) {
    if (!tabZone) {
      context.addIssue({
        code: 'custom',
        path: ['forward'],
        message: `'${contribution.zone}' is not a record-tab zone; only a record-tab zone forwards tabs`,
      });
    }
    if (contribution.forward.from === contribution.zone) {
      context.addIssue({
        code: 'custom',
        path: ['forward', 'from'],
        message: `A forward of '${contribution.zone}' cannot draw its own zone's tabs`,
      });
    }
    if (contribution.tab !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['tab'],
        message: 'A forward draws the tabs of the zone it forwards from and declares no tab of its own',
      });
    }
    return;
  }
  if (tabZone && contribution.tab === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['tab'],
      message: `A contribution to the record-tab zone '${contribution.zone}' must declare its tab`,
    });
  }
  if (!tabZone && contribution.tab !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['tab'],
      message: `'${contribution.zone}' is not a record-tab zone; a tab declared there renders nowhere`,
    });
  }
  // Layer 2b (FR-041): `scopes` is the host's to allow, level by level.
  const scopes = contribution.tab?.scopes;
  if (isRecordTabZoneName(contribution.zone) && scopes !== undefined) {
    const host: RecordTabHostDeclaration = RECORD_TAB_HOSTS[contribution.zone];
    const levels: readonly string[] | undefined = host.scopeLevels;
    if (levels === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['tab', 'scopes'],
        message: `The host of '${contribution.zone}' declares no scope levels; a tab there declares no scopes`,
      });
    } else {
      const undeclared = scopes.filter((level) => !levels.includes(level));
      if (undeclared.length > 0) {
        context.addIssue({
          code: 'custom',
          path: ['tab', 'scopes'],
          message: `The host of '${contribution.zone}' does not edit at ${undeclared.map((level) => `'${level}'`).join(', ')}`,
        });
      }
    }
  }
});

/**
 * The data half of an editor renderer for one Page Builder block in one editor
 * (`specs/141-module-block-renderers/contracts/block-renderers.md` §4).
 *
 * **Three contexts and not the five a block may declare.** `invoice` is the
 * context invoice blocks are *declared* in, and their editor renderers are
 * contributed for `document` — the document-template editor of
 * `specs/152-compare-pdf-template/` draws every document type's blocks, and
 * which blocks a type offers is the type's registration, not the context;
 * `newsletter` is a palette the `email` context admits, rendered by the same
 * function, so a renderer contributed for `email` serves both and a second
 * spelling would be a second place to forget.
 *
 * **Label, category, default props and the field set are not here.** They come
 * from the block's manifest declaration, through the descriptor the backend
 * serves — a contribution that restated them would be a second statement of
 * what the palette shows, and the one the server cannot presence-filter.
 */
export const AdminBlockContributionSchema = z.object({
  name: z
    .string()
    .regex(blockNameRe, 'Block name must be <module>.<Name>, as the manifest declares it'),
  context: z.enum(['cms', 'email', 'document']),
});

/**
 * A lazily-loaded React component.
 *
 * Typed structurally rather than against `react`, because
 * `@endora-commerce/contracts` is compiled by the backend and must acquire no
 * React dependency: a module's admin layer resolves the application's own copy
 * of React through `@endora-commerce/admin-kit`'s peer dependencies, and the
 * declaration only has to say "a default export a bundler can split on".
 */
export type AdminComponentFactory = () => Promise<{ readonly default: unknown }>;

/** A route a module adds to the admin's route table. */
export interface AdminRouteDeclaration extends z.infer<typeof AdminRouteDeclarationSchema> {
  /**
   * A dynamic-import factory, and the **only** function-valued field.
   *
   * A statically imported component defeats FR-013 — an operator downloads the
   * page code of modules they cannot reach — and makes the registry evaluate
   * module UI code in order to be enumerated.
   */
  readonly component: AdminComponentFactory;
}

/** A sidebar entry a module adds. */
export type AdminNavDeclaration = z.infer<typeof AdminNavDeclarationSchema>;

/**
 * A lazily-loaded count loader for a record tab (`specs/183-record-tab-contributions/`
 * research R4).
 *
 * Structural, on {@link AdminComponentFactory}'s terms: the kit's
 * `recordTabComponent()` constrains the default export to
 * `(props: AdminZoneProps<Z>, signal: AbortSignal) => Promise<number>`.
 */
export type AdminCountFactory = () => Promise<{ readonly default: unknown }>;

/**
 * A lazily-loaded availability probe for a record tab (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md`
 * RT16). Structural, on {@link AdminComponentFactory}'s terms: the kit's `recordTabComponent()`
 * constrains the default export to `(props: AdminZoneProps<Z>, signal: AbortSignal) => Promise<boolean>`.
 */
export type AdminAvailabilityFactory = () => Promise<{ readonly default: unknown }>;

/**
 * A lazily-loaded props resolver for a record-tab forward (RT17). Structural: the kit's
 * `recordTabForward()` constrains the default export to
 * `(props: AdminZoneProps<To>, signal: AbortSignal) => Promise<AdminZoneProps<From> | null>`.
 */
export type AdminForwardResolverFactory = () => Promise<{ readonly default: unknown }>;

/**
 * A contribution a module makes into a zone another module's screen renders.
 *
 * One shape for a panel, a record tab and a record-tab forward (RT17), so a reader of `component`
 * written before forwards existed keeps compiling: a forward's `component` is a factory that
 * rejects, and the kit never calls it — it draws the tabs of `forward.from` with the props
 * `resolve` derives instead.
 */
export interface AdminZoneContribution extends z.infer<typeof AdminZoneContributionSchema> {
  readonly component: AdminComponentFactory;
  /**
   * The tab's count, for a contribution to a record-tab zone — a second
   * dynamic-import factory, fetched only for a tab that survives presence and
   * permission, so a tab nobody may see downloads nothing (091 FR-013).
   */
  readonly count?: AdminCountFactory;
  /**
   * RT16 — whether the tab is drawn for this record, for a contribution to a record-tab zone: a
   * chunk imported only for a tab that passed presence, permission, `whenSetting` and `match`,
   * run once per props value; the tab is drawn only after it answers `true`.
   */
  readonly available?: AdminAvailabilityFactory;
  /** RT17 — a forward's props resolver; present exactly when `forward` is. */
  readonly resolve?: AdminForwardResolverFactory;
}

/**
 * An editor renderer a module contributes for one of its own blocks.
 *
 * The factory's default export depends on the context, and neither shape is
 * nameable here — `contracts` is compiled by the backend and acquires no React
 * dependency: for `cms` it is a `PageBuilderBlockEditorConfig`
 * (`@endora-commerce/page-builder-core/contributions`), for `document` a
 * `DocumentBlockEditorConfig` (the same package), for `email` an
 * `EmailBlockRenderer` (`@endora-commerce/email-components`) — the same
 * function the send path runs, so the editor's preview cannot drift from what
 * is sent.
 */
export interface AdminBlockContribution extends z.infer<typeof AdminBlockContributionSchema> {
  readonly component: AdminComponentFactory;
}

/**
 * What a module package's `src/admin/index.ts` exports — and the only thing it
 * exports.
 *
 * Every array is optional, so a module shipping only a nav entry pointing
 * at a host route is legal and so is one shipping only a zone contribution.
 * The entry may not export a component, a hook or a service:
 * `check:module-boundary`'s D-171 rule designates a subpath as contract surface
 * when it emits **no runtime binding**, and `./admin` deliberately does not
 * qualify — it exports an object — so a consumer reaching into another module's
 * `./admin` is a counted boundary reach, which is the correct answer.
 */
export interface AdminContributions {
  readonly routes?: readonly AdminRouteDeclaration[];
  readonly nav?: readonly AdminNavDeclaration[];
  readonly zones?: readonly AdminZoneContribution[];
  readonly blocks?: readonly AdminBlockContribution[];
  // `specs/193-admin-form-extensions/` — admin form extensions, in their own block.
  /** Slot fields this module adds to another module's declared forms (`contracts/field-slots.md` §1). */
  readonly fields?: readonly AdminFieldContribution[];
  /** The components of the input controls this module's manifest declares in `inputControls`. */
  readonly controls?: readonly AdminInputControlContribution[];
  /** Masks and derivations: UI only, the server never runs them (`contracts/field-rules.md` §4). */
  readonly fieldBehaviours?: readonly AdminFieldBehaviour[];
}

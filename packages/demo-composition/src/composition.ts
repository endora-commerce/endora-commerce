/**
 * The Endora Commerce demo shop's composition (feature 113, T211;
 * `specs/113-module-owned-demo-data/contracts/module-demo-data-layer.md` §5).
 *
 * **§5.1** — *"any demo wiring that touches more than one module's rows is a
 * composition step and MUST NOT live in any module."* These are those steps:
 * which channel sells the demo products, which role each demo administrator
 * holds, the menu over the category tree, the prices, the stock, the demo
 * buyer, the attributes, the images, the attachments and the sales pipeline.
 *
 * ## Why it is a package, and not a file in the instance
 *
 * It was `backend/src/seeds/demo-composition.ts`, and only this repository's
 * host could reach it: an instance scaffolded by `endora new instance` has no
 * such file, so its `demo seed` ran every module's own rows and none of this —
 * 203 products that no channel sold, and administrators with no role, so the
 * admin sidebar was empty. Three rules decide where it can live instead:
 *
 *  - **Not in a module** — §5.1, above.
 *  - **Not in the platform** — a platform root naming `megamenu` and `catalog`
 *    is D-52/D-53's one rule with an exception (§5.3).
 *  - **Not written into a client's tree** — D-216: a client scaffolding an
 *    instance for their own trading receives no demo artefact, and an instance
 *    that asks for demo data gets it by *running* something (FR-121) rather than
 *    by receiving a file that becomes theirs to keep in step with ours.
 *
 * A published package meets all three. It names modules, as a composition is
 * allowed to; it is installed only by an instance that asks for demo data
 * (`endora install --demo` adds it to the module list, exactly as adding any
 * capability does); and a fix to it reaches every instance through
 * `pnpm update` with no file in their tree edited. The platform finds it by its
 * `package.json` `endora.type` — `"demo-composition"` — the way it finds a
 * module package by `"module"`, and names neither it nor any module to do so.
 * This repository's host depends on it like any instance would, so the demo
 * this repository seeds and the demo a client seeds are the same code.
 *
 * ## Two phases, and one of them is narrow on purpose (§5.5a)
 *
 * `STEPS` is the wiring and runs **after** every module's `seed`; it can only
 * run there, because a step that joins two modules' rows needs both to exist.
 * `FOUNDATION_STEPS` runs **before** the first `seed` and holds exactly what a
 * module's own body **reads** and no module may own — today the demo's two
 * sales channels, which are the kernel's table and which `inventory`'s body
 * enumerates to place its warehouse. The withdrawals are the exact reverse:
 * the wiring first, the foundation last.
 *
 * ## Every step is a query-shaped read (`research.md` § R3(b))
 *
 * A step asks the database for what it needs, because there is no process in
 * which two modules' demo bodies hold their rows in memory at once.
 *
 * ## Every statement goes through the EntityManager
 *
 * `em.execute(…)`, `em.nativeDelete(…)`, `em.flush()` — never
 * `em.getConnection().execute(…)`. A `demo reset` is one transaction (issue
 * #143; the platform's `demo/reset-transaction.ts`), and the `EntityManager`
 * this composition is built over is what carries it. The bare connection
 * carries no transaction context: a statement sent through it runs on a second
 * connection, commits on its own, cannot see what the reset has already
 * deleted, and waits on the rows the reset has locked.
 *
 * ## Every module is imported when its step runs, never at load
 *
 * An instance installs the modules it chose. A static import of a module
 * package this instance does not have would fail the whole composition before
 * its first guard was asked, so each step loads the packages it names after its
 * guard has answered — and the guard has already said that every one of them is
 * present (§5.4). The peer dependencies are optional for the same reason.
 *
 * ## The guard is per step and per module (§5.4)
 *
 * *"Every composition step MUST be guarded by an effective-presence question
 * about **every** module it touches, and a step whose modules are not all
 * present MUST be a reported skip carrying the reason."* Never a throw and
 * never a silence: an instance without `megamenu` is an ordinary instance whose
 * shop has no menu, and the operator reads why.
 *
 * The presence oracle is a **parameter**: the dispatcher passes
 * `effectiveState.isPresent`, the conjunction of both presence axes.
 */
import { findDemoOrganization } from './demo-organization.js';
import type { EntityManager, Opt } from '@mikro-orm/postgresql';
import type {
  DemoComposition,
  DemoCompositionInput,
  DemoCompositionResult,
} from '@endora-commerce/platform/demo';
import { landingFilterSignature, PRICING_SETTING_CODES } from '@endora-commerce/contracts';
import { SalesChannel, Setting, SettingValue, hashPassword } from '@endora-commerce/platform/kernel';
import { entityNamed } from '@endora-commerce/platform/packages';
import { createAttributeFixture, findAttributeDefinitionByKey } from './attribute-fixtures.js';
import { DEMO_USAGE_WITHDRAWAL_NAME, withdrawDemoUsage } from './demo-usage.js';
import { demoProjectsStep, demoProjectTasksStep } from './projects.js';
import { demoTasksStep } from './tasks.js';
import { demoSalesPipelineStep } from './sales-pipeline.js';

/** A sign-in detail the runner prints — the platform's own shape. */
type DemoCredential = NonNullable<DemoCompositionResult['credentials']>[number];

// ── the rows this composition reads and writes ─────────────────────────────
//
// A module package publishes one `entities` array and no entity class by name
// (D-168), so each class is taken off that array by `entityNamed` and the row
// type is a parameter. The host used to name it through an `import type` into
// the module package's built `dist/` — a path in this repository and in no
// client's install. These are the columns this file touches and nothing else;
// structural, so the class the array returns satisfies them, with `Opt<>` on
// every column the entity defaults so `em.create` does not demand it.

interface CategoryRow {
  id: Opt<string>;
  slug: string;
  name: Record<string, string>;
}
interface ProductRow {
  id: Opt<string>;
  slug: string;
  sku: string;
}
interface MegamenuRow {
  id: Opt<string>;
  name: string;
  description?: string | null;
}
interface MegamenuItemRow {
  id: Opt<string>;
  megamenuId: string;
  parentId: string | null;
  position: number;
  kind: string;
  labels: Record<string, string>;
  target: Record<string, unknown>;
  /** Feature 168 — set on a tab, absent below it. */
  presentation?: string | null;
  alignment?: string | null;
}
interface MegamenuBindingRow {
  id: Opt<string>;
  megamenuId: string;
  salesChannelId: string;
  language: string;
  active: boolean;
}
interface StockLevelRow {
  id: Opt<string>;
  productId: string;
  warehouseId: string;
  onHand: number;
}
interface WarehouseRow {
  id: Opt<string>;
  code: string;
}
interface CustomerAccountRow {
  id: Opt<string>;
  organizationId: string;
  email: string;
  passwordHash: string;
  passwordSetAt?: Date | null;
  firstName: string;
  lastName: string;
  organizationRoleId?: string;
  emailVerifiedAt?: Date | null;
}
interface OrganizationRow {
  id: Opt<string>;
  taxId: string | null;
}
interface AdminRoleRow {
  id: Opt<string>;
  code: string;
}
interface AdminUserRow {
  id: Opt<string>;
  email: string;
  adminRoleId?: string | null;
}
interface CreditLimitRow {
  id: Opt<string>;
  organizationId: string;
  grantedAmount: string;
  currency: string;
}
interface AttributeSetAttributeRow {
  id: Opt<string>;
  attributeSetId: string;
  customFieldDefinitionId: string;
  position: number;
}

interface FilterLandingPageRow {
  id: Opt<string>;
  salesChannelId: string;
  categoryId: string;
  code: string;
  filters: { attributeKey: string; values: string[] }[];
  filterSignature: string;
  version: number;
}
interface FilterLandingPageLanguageRow {
  id: Opt<string>;
  filterLandingPageId: string;
  salesChannelId: string;
  categoryId: string;
  languageCode: string;
  slug: string;
  title: string;
  metaDescription: Opt<string | null>;
  heading: string;
  contentChangedAt: Date;
}

// ── the modules, loaded when a step that names them runs ───────────────────

const CATALOG = '@endora-commerce/mod-catalog/backend';
const MEGAMENU = '@endora-commerce/mod-megamenu/backend';
const INVENTORY = '@endora-commerce/mod-inventory/backend';
const CUSTOMER_ACCOUNTS = '@endora-commerce/mod-customer-accounts/backend';
const ORGANIZATIONS = '@endora-commerce/mod-organizations/backend';
const ADMIN_ROLES = '@endora-commerce/mod-admin-roles/backend';
const ADMIN_USERS = '@endora-commerce/mod-admin-users/backend';
const CREDIT_LIMITS = '@endora-commerce/mod-credit-limits/backend';
const FILTER_LANDING_PAGES = '@endora-commerce/mod-filter-landing-pages/backend';

async function catalogRows() {
  const { entities } = await import('@endora-commerce/mod-catalog/backend');
  return {
    Category: entityNamed<CategoryRow>(entities, 'Category', CATALOG),
    Product: entityNamed<ProductRow>(entities, 'Product', CATALOG),
    AttributeSetAttribute: entityNamed<AttributeSetAttributeRow>(
      entities,
      'AttributeSetAttribute',
      CATALOG,
    ),
  };
}

async function megamenuRows() {
  const { entities } = await import('@endora-commerce/mod-megamenu/backend');
  return {
    Megamenu: entityNamed<MegamenuRow>(entities, 'Megamenu', MEGAMENU),
    MegamenuItem: entityNamed<MegamenuItemRow>(entities, 'MegamenuItem', MEGAMENU),
    MegamenuBinding: entityNamed<MegamenuBindingRow>(entities, 'MegamenuBinding', MEGAMENU),
  };
}

async function inventoryRows() {
  const { entities, DEFAULT_WAREHOUSE_ID } = await import('@endora-commerce/mod-inventory/backend');
  return {
    StockLevel: entityNamed<StockLevelRow>(entities, 'StockLevel', INVENTORY),
    Warehouse: entityNamed<WarehouseRow>(entities, 'Warehouse', INVENTORY),
    DEFAULT_WAREHOUSE_ID,
  };
}

async function customerAccountRows() {
  const { entities } = await import('@endora-commerce/mod-customer-accounts/backend');
  return {
    CustomerAccount: entityNamed<CustomerAccountRow>(entities, 'CustomerAccount', CUSTOMER_ACCOUNTS),
  };
}

async function organizationRows() {
  const { entities } = await import('@endora-commerce/mod-organizations/backend');
  return {
    Organization: entityNamed<OrganizationRow>(entities, 'Organization', ORGANIZATIONS),
  };
}

async function adminRows() {
  const [roles, users] = await Promise.all([
    import('@endora-commerce/mod-admin-roles/backend'),
    import('@endora-commerce/mod-admin-users/backend'),
  ]);
  return {
    AdminRole: entityNamed<AdminRoleRow>(roles.entities, 'AdminRole', ADMIN_ROLES),
    AdminUser: entityNamed<AdminUserRow>(users.entities, 'AdminUser', ADMIN_USERS),
  };
}

async function creditLimitRows() {
  const { entities } = await import('@endora-commerce/mod-credit-limits/backend');
  return {
    CreditLimit: entityNamed<CreditLimitRow>(entities, 'CreditLimit', CREDIT_LIMITS),
  };
}

async function filterLandingPageRows() {
  const { entities } = await import('@endora-commerce/mod-filter-landing-pages/backend');
  return {
    FilterLandingPage: entityNamed<FilterLandingPageRow>(entities, 'FilterLandingPage', FILTER_LANDING_PAGES),
    FilterLandingPageLanguage: entityNamed<FilterLandingPageLanguageRow>(
      entities,
      'FilterLandingPageLanguage',
      FILTER_LANDING_PAGES,
    ),
  };
}

/**
 * The demo shop's own vocabulary, which is this file's to hold.
 *
 * A composition describes *its* shop, so naming the demo's category slugs below
 * is not the "deterministic-id convention" R3.1 refuses — that one was a
 * *module* computing another module's ids behind the platform's back. This is
 * the demo shop's own composition saying which categories its menu mirrors, in
 * which order, under which labels. The order matters and cannot be recovered from the
 * database: the seeded categories carry no `sort_order` and their ids are
 * random, so "read them back sorted" would silently reorder the menu.
 *
 * The buyer's credentials are here because step 5 creates the account, and
 * that step declares them so the runner prints them beside the modules' own
 * (`DemoCompositionResult.credentials`, feature 113 T226).
 */
export const DEMO_BUYER_EMAIL = 'buyer@demo-org.example';
export const DEMO_BUYER_PASSWORD = 'ChangeMe!123';
const DEMO_ORG_TAX_ID = 'PL5210000099';
/** The demo's customer group, by the code `customer_accounts`' demo data assigns (feature 160). */
const DEMO_VIP_GROUP_CODE = 'demo-vip';
/** The demo's two sales channels, by the codes the foundation step assigns. */
const DEMO_RETAIL_CHANNEL_CODE = 'pl_retail';
/**
 * The code the platform's boot reconciler gives the system-default channel when
 * `DEFAULT_SALES_CHANNEL_CODE` is unset — `default-channel-reconciler.ts`' own
 * fallback. A channel carrying it is one whose code nobody chose.
 */
const PLATFORM_FALLBACK_CHANNEL_CODE = 'default';
const DEMO_VIP_CHANNEL_CODE = 'pl_b2b_vip';
/**
 * Feature 174's scope product (`specs/174-product-editor-scope-switcher/` T024),
 * by the SKU `catalog`'s demo data assigns it, and the texts it carries above
 * Global — which name a channel, so they are this file's (§5.1).
 *
 * The three states of the scope model on one product, over the demo's two
 * channels and their two languages: an own value at Channel (VIP's name) and at
 * Channel × language (retail × pl-PL's name and description, VIP × pl-PL's
 * name), a deliberately empty optional field (VIP × pl-PL's description,
 * `{"v": null}`), and inheritance, which is the absence of a row (retail
 * en-US inherits Global, VIP en-US inherits the VIP name). The Polish name
 * differs from the English one on purpose: a Polish shopper searching "drill"
 * on the retail channel finds nothing (FR-033).
 */
const DEMO_SCOPE_PRODUCT_SKU = 'DEMO-DRILL-X';
const DEMO_SCOPE_PRODUCT_TEXTS: readonly {
  readonly channel: 'retail' | 'vip';
  readonly languageCode: string | null;
  readonly key: 'name' | 'description';
  readonly value: string | null;
}[] = [
  { channel: 'retail', languageCode: 'pl-PL', key: 'name', value: 'Wiertarka X' },
  {
    channel: 'retail',
    languageCode: 'pl-PL',
    key: 'description',
    value: 'Wiertarka akumulatorowa X: 18 V, dwa biegi, uchwyt bezkluczykowy.',
  },
  { channel: 'vip', languageCode: null, key: 'name', value: 'Drill X Pro' },
  { channel: 'vip', languageCode: 'pl-PL', key: 'name', value: 'Wiertarka X Pro' },
  { channel: 'vip', languageCode: 'pl-PL', key: 'description', value: null },
];
const DEMO_MENU_NAME = 'Main navigation';
/** `catalog`'s demo root — the category the demo menu's tree expands from. */
const DEMO_ROOT_CATEGORY_SLUG = 'catalog';

/**
 * Which demo administrator holds which role (feature 113, T222).
 *
 * The instance's own statement about its shop, in the file that holds every
 * other one: `admin_users` creates the accounts and `admin_roles` creates the
 * roles, and neither may write the other's table, so the pairing has nowhere
 * else to live (§5.1). Keyed on the natural keys both modules assign — an
 * e-mail address and a role code — because ids are minted per run.
 */
const DEMO_ADMIN_ROLE_ASSIGNMENTS: readonly { readonly email: string; readonly roleCode: string }[] =
  [
    { email: 'admin@demo.local', roleCode: 'platform_admin' },
    { email: 'sales-rep@demo.local', roleCode: 'sales_representative' },
    { email: 'sales-rep-other@demo.local', roleCode: 'sales_representative' },
  ];

/** What the demo organisation may buy on account, and in which currency. */
const DEMO_CREDIT_LIMIT = { grantedAmount: '50000.00', currency: 'PLN' } as const;

/**
 * The demo's product attributes (feature 113, T224).
 *
 * Each one is a `custom_field_definitions` row paired 1:1 with a
 * `product_attributes` extension row — `custom_fields`' table and `catalog`'s,
 * written in one call — so the whole vocabulary is the composition's (§5.1).
 * That is a **correction to §3.3**, which proposed splitting the pair between
 * the two modules with an advisory `after` edge: `catalog` would have had to
 * read `custom_field_definitions` to find the id its extension row references,
 * and §2.2 forbids a demo body reading another module's table. The split has no
 * implementation, and the pair has always been composition — `attribute-
 * fixtures.ts` says so in its own header, and calling it from here is what keeps
 * FR-019's one copy of the helper.
 *
 * The set membership below is `catalog`'s `attribute_set_attributes`, which
 * references the same definition and is therefore the same step's.
 */
const DEMO_PRODUCT_ATTRIBUTES: readonly Parameters<typeof createAttributeFixture>[1][] = [
  {
    key: 'color',
    label: { 'en-US': 'Color' },
    labelDefault: 'Color',
    valueType: 'enum',
    isSearchable: true,
    isFilterable: true,
    // Feature 160 (E1): a price book may select on `color = red`, which only an
    // attribute flagged as a price rule allows (D-287 §5.9).
    isPriceRule: true,
    sortOrder: 0,
    options: ['red', 'green', 'blue', 'black', 'white'].map((value, index) => ({
      value,
      labelDefault: value,
      sortOrder: index,
    })),
  },
  {
    key: 'material',
    label: { 'en-US': 'Material' },
    labelDefault: 'Material',
    valueType: 'enum',
    isFilterable: true,
    sortOrder: 1,
    options: ['steel', 'aluminium', 'plastic', 'wood', 'glass'].map((value, index) => ({
      value,
      labelDefault: value,
      sortOrder: index,
    })),
  },
  {
    key: 'weight_kg',
    label: { 'en-US': 'Weight (kg)' },
    labelDefault: 'Weight (kg)',
    valueType: 'number',
    isFilterable: true,
    sortOrder: 2,
  },
  {
    key: 'certification',
    label: { 'en-US': 'Certification' },
    labelDefault: 'Certification',
    valueType: 'string',
    isSearchable: true,
    sortOrder: 3,
  },
  {
    key: 'internal_sku_notes',
    label: { 'en-US': 'Internal SKU notes' },
    labelDefault: 'Internal SKU notes',
    valueType: 'string',
    isSearchable: true,
    sortOrder: 4,
  },
  // Feature 002 — sample attributes of the new API-form types so the admin UI
  // editor can demonstrate `multiselect` and `price` paths.
  {
    key: 'compatible_systems',
    label: { 'en-US': 'Compatible systems' },
    labelDefault: 'Compatible systems',
    valueType: 'multiselect',
    isSearchable: true,
    isFilterable: true,
    sortOrder: 5,
    options: ['windows', 'macos', 'linux'].map((value, index) => ({
      value,
      labelDefault: value,
      sortOrder: index,
    })),
  },
  {
    key: 'manufacturer_price',
    label: { 'en-US': 'Manufacturer price' },
    labelDefault: 'Manufacturer price',
    valueType: 'price',
    isFilterable: true,
    displayAsSlider: true,
    sortOrder: 6,
  },
];

/**
 * The demo's filter landing page (issue #2977): the *Drills* category narrowed to `color = red`,
 * with a version in each language of the retail channel. The URL keys differ, so the page's
 * language alternates name two different addresses.
 */
const DEMO_LANDING_PAGE = {
  code: 'demo-red-drills',
  categorySlug: 'drills',
  filters: [{ attributeKey: 'color', values: ['red'] }],
  versions: [
    {
      languageCode: 'pl-PL',
      slug: 'czerwone',
      title: 'Czerwone wiertła',
      metaDescription: 'Czerwone wiertła do zastosowań przemysłowych i rzemieślniczych.',
      heading: 'Czerwone wiertła',
    },
    {
      languageCode: 'en-US',
      slug: 'red',
      title: 'Red drills',
      metaDescription: 'Red drills for industrial and trade use.',
      heading: 'Red drills',
    },
  ],
} as const;

/**
 * The system Default Attribute Set, created by a migration with a fixed id.
 *
 * Membership is definition-keyed (feature 061), so assigning to it is the same
 * two-module write as the attribute itself.
 */
const DEFAULT_ATTRIBUTE_SET_ID = 'defa0017-0000-4000-8000-000000000000';

/**
 * `?, ?, ?` for a list bound one value at a time.
 *
 * Written out rather than `= any(?)`: MikroORM's connection binds an array by
 * **expanding** it into a comma-separated list, so `any(?)` becomes
 * `any('a', 'b')` and Postgres refuses it — measured on the first composed run
 * of the attachment step.
 */
function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ');
}

/** The label each gallery position carries, in the order the demo mints them. */
const GALLERY_POSITION_LABELS = ['base_image', 'small_image', 'thumbnail'];

/** The two documents the demo attaches to its first three products. */
const DEMO_ATTACHMENT_ASSETS = [
  {
    filename: 'sample-certificate.pdf',
    typeCode: 'certificate',
    sizeBytes: 102400,
    url: 'https://example.test/sample-certificate.pdf',
    name: 'CE Marking',
    description: 'Manufacturer-issued conformity statement.',
  },
  {
    filename: 'sample-tech-spec.pdf',
    typeCode: 'tech_spec',
    sizeBytes: 204800,
    url: 'https://example.test/sample-tech-spec.pdf',
    name: 'Datasheet',
    description: null,
  },
] as const;

/**
 * A demo product's creation index, read back off its own slug.
 *
 * The host block held the products in an array and used the array index for the
 * image count and for the first three attachments' numbering. Once each module
 * seeds itself there is no such array, so the index is recovered from the slug
 * the demo mints — `demo-<leaf>-<i padded to 4>` — which is the same
 * query-shaped read the bridge step already makes for the leaf (§ R3(b)).
 * `null` for a slug that does not carry one, which is every composite.
 */
function demoProductOrdinal(slug: string): number | null {
  const tail = slug.slice(DEMO_PRODUCT_SLUG_PREFIX.length).split('-')[1];
  if (tail === undefined || !/^[0-9]{4}$/.test(tail)) return null;
  const parsed = Number(tail);
  return Number.isNaN(parsed) || parsed < 1 ? null : parsed;
}

/** The demo's simple products, in the order the host block created them. */
async function demoSimpleProducts(em: EntityManager): Promise<ProductRow[]> {
  const { Product } = await catalogRows();
  const products = await em.find(Product, {
    slug: { $like: `${DEMO_PRODUCT_SLUG_PREFIX}%` },
  });
  return products
    .filter((product) => demoProductOrdinal(product.slug) !== null)
    .sort((left, right) => demoProductOrdinal(left.slug)! - demoProductOrdinal(right.slug)!);
}
const KRAKOW_WAREHOUSE_CODE = 'pl-krk';
/** Every product the demo seeds slugs itself `demo-<leaf>-<index>`. */
const DEMO_PRODUCT_SLUG_PREFIX = 'demo-';

const MENU_SECTIONS: readonly { readonly slug: string; readonly leaves: readonly string[] }[] = [
  { slug: 'fasteners', leaves: ['screws', 'bolts'] },
  { slug: 'tools', leaves: ['wrenches', 'drills'] },
  { slug: 'electronics', leaves: ['cables', 'sensors'] },
  { slug: 'safety', leaves: ['gloves', 'helmets'] },
];

const MENU_LANGUAGES: readonly string[] = ['pl-PL', 'en-US'];

/**
 * What the dispatcher hands this composition: a forked `EntityManager` inside
 * its system scope, and effective presence per §5.4 — the conjunction of both
 * axes, never one of them, and never re-derived here.
 */
export type DemoCompositionDeps = DemoCompositionInput;

/**
 * One step: what it is called, whose rows it touches, and the two directions.
 *
 * `modules` is the guard's whole input. It lists the modules whose **rows** the
 * step writes or joins, and deliberately not the kernel: sales channels are the
 * kernel's table and the kernel has no activation control to ask about.
 */
export interface CompositionStep {
  readonly name: string;
  readonly modules: readonly string[];
  /**
   * Sign-in details this step creates, reported when — and only when — it runs.
   *
   * Declared rather than returned: they are constants of this instance's demo,
   * so a step that was skipped for an absent module must not advertise an
   * account nobody can sign in with, and that falls out of collecting them at
   * the same place the step is applied.
   */
  readonly credentials?: readonly DemoCredential[];
  apply(em: EntityManager): Promise<void>;
  withdraw(em: EntityManager): Promise<void>;
}

/**
 * The demo's placeholder product art (feature 113, T224).
 *
 * Moved here from the developer seed script with the block that uses it, and
 * the block is a **composition step**: every image mints an `assets` row —
 * `assets_library`'s table — and hands its id to four of `catalog`'s, so it is
 * two modules' rows in one statement (§5.1). T224's task text expected all four
 * content helpers to move into `catalog`; two of them describe an asset rather
 * than a product, and they went where the rows go.
 *
 * The images are inline `data:image/svg+xml`, built in-process: re-seeding is
 * stable, nothing is fetched at render time, and a generated catalogue costs the
 * same shipped bytes at 200 products as at 10 000 — which is the property the
 * Phase 3 budget assumes.
 */
/** Deterministic background colour (hex, no #) per leaf slug for demo images. */
function leafImageColor(slug: string): string {
  const palette: Record<string, string> = {
    screws: '1f6feb',
    bolts: '8250df',
    wrenches: 'bf8700',
    drills: 'cf222e',
    cables: '1a7f37',
    sensors: '0969da',
    gloves: 'bc4c00',
    helmets: '6e7781',
  };
  return palette[slug] ?? '30363d';
}

/**
 * Line-art product glyphs (viewBox 0 0 100 100, fill none, stroke) mirroring
 * the Storefront UI reference project (`specs/b2b-platform-storefront-ui/
 * project/industria-icons.jsx` → `ProductGlyph`). Keyed by demo leaf slug; the
 * default `box` glyph covers anything else. These replace the old
 * `placehold.co` text tiles with the design's own minimalist product art.
 */
const LEAF_GLYPHS: Record<string, string> = {
  screws: `<ellipse cx="50" cy="16" rx="18" ry="6"/><line x1="40" y1="16" x2="60" y2="16"/><path d="M40 20 V64 L50 86 L60 64 V20"/><line x1="40" y1="30" x2="60" y2="26"/><line x1="40" y1="42" x2="60" y2="38"/><line x1="40" y1="54" x2="60" y2="50"/>`,
  bolts: `<polygon points="34 16 50 8 66 16 66 34 50 42 34 34"/><line x1="50" y1="8" x2="50" y2="42"/><rect x="42" y="42" width="16" height="46" rx="1"/><line x1="42" y1="52" x2="58" y2="52"/><line x1="42" y1="62" x2="58" y2="62"/><line x1="42" y1="72" x2="58" y2="72"/>`,
  wrenches: `<path d="M70 14 a16 16 0 0 1 14 22 l-44 44 a8 8 0 0 1 -12 -12 l44 -44 a16 16 0 0 1 -2 -10 z"/><circle cx="78" cy="22" r="3"/>`,
  drills: `<rect x="44" y="10" width="12" height="16"/><path d="M44 26 h12 v40 l-6 20 -6 -20 z"/><path d="M44 34 l12 6 M44 46 l12 6 M44 58 l12 6"/>`,
  cables: `<path d="M14 30 C 30 30, 30 70, 50 70 S 70 30, 86 30"/><path d="M14 38 C 30 38, 30 78, 50 78 S 70 38, 86 38"/><path d="M14 46 C 30 46, 30 86, 50 86 S 70 46, 86 46"/>`,
  sensors: `<circle cx="50" cy="50" r="14"/><rect x="36" y="50" width="28" height="30" rx="2" transform="rotate(-90 50 50)"/><line x1="76" y1="36" x2="86" y2="36"/><line x1="76" y1="50" x2="86" y2="50"/><line x1="76" y1="64" x2="86" y2="64"/><circle cx="50" cy="50" r="5"/>`,
  gloves: `<path d="M34 86 V50 c0 -4 6 -4 6 0 V34 c0 -5 7 -5 7 0 v14 M47 48 V26 c0 -5 7 -5 7 0 v22 M54 48 V30 c0 -5 7 -5 7 0 v18 M61 48 V40 c0 -6 8 -5 8 2 v14 c0 18 -8 30 -18 30 H44 c-6 0 -10 -4 -10 -10 Z"/><line x1="34" y1="70" x2="69" y2="70"/>`,
  helmets: `<path d="M20 64 a30 30 0 0 1 60 0 Z"/><path d="M40 36 q10 -6 20 0"/><line x1="50" y1="34" x2="50" y2="64"/><rect x="16" y="64" width="68" height="8" rx="4"/>`,
};
const DEFAULT_GLYPH = `<rect x="20" y="30" width="60" height="50" rx="4"/><line x1="20" y1="44" x2="80" y2="44"/>`;

/**
 * Build an `data:image/svg+xml` product placeholder: a soft category-tinted
 * panel with the leaf's line-art glyph centred (60% box, matching the
 * reference `.gallery__main` layout) and a small monospace position index so
 * the 2–3 gallery images of a product stay visually distinct.
 */
function productPlaceholderSvg(leafSlug: string, bgHex: string, index: number): string {
  const glyph = LEAF_GLYPHS[leafSlug] ?? DEFAULT_GLYPH;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="800" height="800">` +
    `<rect width="100" height="100" fill="#fbfbfc"/>` +
    `<circle cx="50" cy="50" r="30" fill="#${bgHex}" opacity="0.06"/>` +
    `<g fill="none" stroke="#9ca3af" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" transform="translate(20 20) scale(0.6)">${glyph}</g>` +
    `<text x="92" y="94" font-size="6" fill="#c7ccd1" text-anchor="end" font-family="monospace">${String(index + 1).padStart(2, '0')}</text>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The categories the menu names, by slug, from the database. */
async function categoriesBySlug(em: EntityManager): Promise<Map<string, CategoryRow>> {
  const { Category } = await catalogRows();
  const wanted = MENU_SECTIONS.flatMap((section) => [section.slug, ...section.leaves]);
  const found = await em.find(Category, { slug: { $in: wanted } });
  return new Map(found.map((category) => [category.slug, category]));
}

/**
 * The channel every demo product is sold through.
 *
 * The system-default channel, resolved as such and not by code: exactly one
 * always exists (the install creates it and the boot reconciler keeps it), so
 * a "no channel" branch here would be a defect rather than a fallback.
 */
async function systemDefaultChannel(em: EntityManager): Promise<SalesChannel> {
  const channel = await em.findOne(SalesChannel, { systemDefault: true });
  if (channel === null) {
    throw new Error(
      'demo composition: no system-default sales channel. Exactly one always exists — ' +
        'the install creates it and the boot reconciler promotes one if it is missing — ' +
        'so this is a broken database rather than an instance without a channel.',
    );
  }
  return channel;
}

/**
 * The **foundation** (§5.5a, feature 113 T226): rows every module's demo body
 * already assumes, created before the first `seed` and withdrawn after the last
 * `reset`.
 *
 * One step, and the population is not expected to grow: a step belongs here
 * only when a module's own body **reads** what it creates and no module may own
 * it. Everything else is wiring and belongs after the modules, where it can see
 * the rows they wrote.
 *
 * This block was `backend/src/seeds/demo-host-residue.ts` — the last of the
 * 887-line `main()` — and it stayed there through four batches because it had
 * nowhere to go: `sales_channels` is the kernel's table, so §2.1 admits no
 * module declaration and the kernel carries no `demo` field, and the
 * composition's only position was *after* every module's `seed` while
 * `inventory`'s body reads every channel. The platform's runner grew the phase
 * (§5.5a) and the block moved here, which is where every other ownerless demo
 * write in this feature already lives.
 */
const FOUNDATION_STEPS: readonly CompositionStep[] = [
  {
    // ── 0. the demo's two sales channels ──────────────────────────────────
    //
    // The public retail channel doubles as the system default so header-less
    // requests (anonymous storefront, direct API hits) resolve here instead of
    // tripping the resolver's "registry empty" guard. Without it the reconciler
    // would promote the lexically-first channel — `pl_b2b_vip`, logged-in only,
    // the wrong default for a storefront.
    name: "the demo's two sales channels",
    // No module. `sales_channels` is the kernel's table and the kernel has no
    // activation control to ask about, so this step's guard has nothing to
    // guard and the empty list says so — `absent` is empty, the step always
    // runs. That is the same statement `CompositionStep`'s own doc block makes
    // about `modules` deliberately not listing the kernel.
    modules: [],
    async apply(em) {
      // The retail channel **adopts the instance's system-default channel if
      // there already is one**, and creates it otherwise. Both branches are
      // reached in practice and the difference is the database, not the entry
      // point: one of the boot reconcilers inserts a `default` system-default
      // channel into an empty table (D-47…D-51 — exactly one always exists, and
      // the platform is what guarantees it), so a composed run finds one.
      //
      // Creating a second one is not an option: `sales_channels_one_system_default`
      // is a real unique index and the insert fails outright. Nor is leaving the
      // platform's placeholder beside the demo's own channel: `sales_channel_id`
      // is what every channel-scoped setting, warehouse assignment and product
      // binding is keyed on, so a demo that ignores the incumbent leaves the
      // instance's *actual* default channel selling nothing.
      const incumbent = await em.findOne(SalesChannel, { systemDefault: true });
      const retail =
        incumbent ??
        em.create(SalesChannel, {
          code: DEMO_RETAIL_CHANNEL_CODE,
          systemDefault: true,
          defaultLanguage: 'pl-PL',
          defaultCurrency: 'PLN',
        });
      // **The code is renamed only when nobody chose it.** An instance's
      // default channel is created under `DEFAULT_SALES_CHANNEL_CODE`, and its
      // storefront is built against that same code (`X-Sales-Channel`). In this
      // repository's host the code is the platform's fallback, `default`, and
      // renaming it `pl_retail` was harmless; in an instance that chose one —
      // the paid demo's `pl_default` — the rename sold every demo product on a
      // channel the storefront never asks for. So a chosen code is kept, and
      // the demo's own name is given only to a channel that had none of its own.
      if (retail.code === PLATFORM_FALLBACK_CHANNEL_CODE) retail.code = DEMO_RETAIL_CHANNEL_CODE;
      retail.name = { 'en-US': 'PL Retail', 'pl-PL': 'PL Retail' };
      retail.languages = ['pl-PL', 'en-US'];
      retail.defaultLanguage = 'pl-PL';
      retail.currencies = ['PLN', 'EUR'];
      retail.defaultCurrency = 'PLN';
      retail.active = true;
      retail.status = 'active';
      em.persist(retail);
      // Probed rather than created outright — contract §2.4's idempotence
      // applied to a composition step. Until T224 this line was the *only*
      // thing in a demo seed a second run could not survive.
      const existingVip = await em.findOne(SalesChannel, { code: DEMO_VIP_CHANNEL_CODE });
      const b2bVip =
        existingVip ??
        em.create(SalesChannel, {
          code: DEMO_VIP_CHANNEL_CODE,
          name: { 'en-US': 'PL B2B VIP', 'pl-PL': 'PL B2B VIP' },
          languages: ['pl-PL', 'en-US'],
          defaultLanguage: 'pl-PL',
          currencies: ['PLN', 'EUR'],
          defaultCurrency: 'PLN',
        });
      await em.persist([retail, b2bVip]).flush();
    },
    async withdraw(em) {
      // **The VIP channel only, and the asymmetry is the adoption above.**
      // `pl_retail` is the instance's own system-default channel wearing the
      // demo's name: the demo did not create it and must not delete it —
      // exactly one system-default channel always exists (D-47…D-51), so a
      // withdrawal that removed it would take the platform's own invariant
      // away and leave every channel-scoped setting pointing at nothing.
      //
      // This replaces a `truncate sales_channels cascade`, which did remove it,
      // and the repair is the same one T213, T222 and T224 each made one table
      // at a time. Measured on a throwaway database before this landed: a
      // `demo reset` left `sales_channels` at 0 and `price_lists` at 0 — the
      // second being the platform's own `default` list, created by a migration
      // and destroyed by the same statement.
      // The assignment rows first, and by hand rather than by cascade: there is
      // **no foreign key** on `warehouse_channel_assignments.sales_channel_id`,
      // so the truncate this replaces left them dangling — measured, three
      // orphan rows pointing at channels that no longer existed. `inventory`'s
      // own `reset` has already removed the demo warehouse's; these are the
      // *system* warehouse's, made by that module's reconciler for a channel
      // this step created, and they go with the channel that caused them.
      await em.execute(
        `delete from warehouse_channel_assignments where sales_channel_id in
           (select id from sales_channels where code = ?)`,
        [DEMO_VIP_CHANNEL_CODE],
      );
      await em.execute(`delete from sales_channels where code = ?`, [
        DEMO_VIP_CHANNEL_CODE,
      ]);
    },
  },
];

const STEPS: readonly CompositionStep[] = [
  {
    // ── the demo administrators hold their roles — first, on purpose ──────
    // `admin_users`' demo data creates each account already holding its role,
    // so on a clean run this step finds nothing to do. It is kept, and kept
    // **first**, as the repair for an instance whose accounts were created
    // without one — by an earlier release, or by a run that stopped part-way:
    // an administrator without a role is refused everywhere, so the pairing
    // must not wait behind the megamenu, the stock and five hundred images,
    // any of which can fail. It depends on the two modules' rows and nothing
    // else.
    //
    // Which account holds which role is still stated here as well as in
    // `admin_users`' rows: the composition is the instance's own statement
    // about its shop, and it joins by the natural keys both modules assign.
    name: 'demo administrators take their roles',
    modules: ['admin_users', 'admin_roles'],
    async apply(em) {
      const { AdminRole, AdminUser } = await adminRows();
      const roles = await em.find(AdminRole, {
        code: { $in: DEMO_ADMIN_ROLE_ASSIGNMENTS.map((row) => row.roleCode) },
      });
      const byCode = new Map(roles.map((role) => [role.code, role]));
      for (const assignment of DEMO_ADMIN_ROLE_ASSIGNMENTS) {
        const role = byCode.get(assignment.roleCode);
        const account = await em.findOne(AdminUser, { email: assignment.email });
        // A role the demo did not create, or an account it did not create, is
        // an instance the operator has already changed. Skipped rather than
        // repaired: this step joins what is there and creates neither side.
        if (role === undefined || account === null) continue;
        // Only an account with **no** role: one somebody chose is theirs.
        if (!account.adminRoleId) account.adminRoleId = role.id;
      }
      await em.flush();
    },
    async withdraw() {
      // Nothing, deliberately. This used to unassign the roles so that no row
      // referenced one `admin_roles` was about to delete — and it ran at the
      // start of a reset, long before the accounts were removed, so a reset
      // that stopped in between left administrators with no role. The accounts
      // are deleted with their role still on them: `admin_users`' withdrawal
      // runs before `admin_roles`', the reverse of the order they are seeded
      // in, and that ordering is what the foreign key needs.
    },
  },
  {
    // ── 1. the megamenu over the category tree ────────────────────────────
    // A predefined navigation bar (feature 168): a *Wszystkie kategorie* tab
    // opening the catalogue panel over one live category tree — the seeded
    // tree's sections and their leaves, read from the catalogue on every
    // resolution, so a category added later appears without a menu edit — and
    // a Quick Order button at the end of the bar. Bound active for every
    // (channel, language) pair so the resolver always finds a menu whichever
    // scope the storefront asks for.
    name: 'megamenu over the category tree',
    modules: ['megamenu', 'catalog'],
    async apply(em) {
      const { Megamenu, MegamenuItem, MegamenuBinding } = await megamenuRows();
      const { Category } = await catalogRows();
      // Idempotent by the name this step creates the menu under, on contract
      // §2.4's terms — a composition step is as re-runnable as a module body or
      // it is the one thing that stops a second `endora demo seed` (SC-007).
      const held = await em.findOne(Megamenu, { name: DEMO_MENU_NAME });
      if (held !== null) return;
      const root = await em.findOne(Category, { slug: DEMO_ROOT_CATEGORY_SLUG });
      const menu = em.create(Megamenu, {
        name: DEMO_MENU_NAME,
        description: 'Predefined dev megamenu — a catalogue tab over the seeded category tree.',
      });
      await em.persist(menu).flush();

      const catalogTab = em.create(MegamenuItem, {
        megamenuId: menu.id,
        parentId: null,
        position: 0,
        kind: 'group',
        labels: { 'pl-PL': 'Wszystkie kategorie', 'en-US': 'All categories' },
        target: {},
        presentation: 'catalog',
        alignment: 'start',
      });
      const quickOrder = em.create(MegamenuItem, {
        megamenuId: menu.id,
        parentId: null,
        position: 1,
        kind: 'button',
        labels: { 'pl-PL': 'Szybkie zamówienie', 'en-US': 'Quick order' },
        target: { url: '/quick-order', variant: 'primary' },
        presentation: 'link',
        alignment: 'end',
      });
      await em.persist([catalogTab, quickOrder]).flush();
      await em.persist(
        em.create(MegamenuItem, {
          megamenuId: menu.id,
          parentId: catalogTab.id,
          position: 0,
          kind: 'category-tree',
          // No label: the tree's categories carry their own names (FR-015).
          labels: {},
          // The seeded root's sections and their leaves; the whole catalogue
          // when the root is gone, so the tab never opens empty.
          target: { rootCategoryId: root?.id ?? null, depth: 2 },
        }),
      ).flush();

      const channels = await em.find(SalesChannel, {});
      for (const channel of channels) {
        for (const language of MENU_LANGUAGES) {
          em.create(MegamenuBinding, {
            megamenuId: menu.id,
            salesChannelId: channel.id,
            language,
            active: true,
          });
        }
      }
      await em.flush();
    },
    async withdraw(em) {
      // The menu this step created, by the name it created it under. An
      // operator's own menu is a different row and is left alone.
      await em.execute(
        `delete from megamenu_bindings where megamenu_id in
           (select id from megamenus where name = ?)`,
        [DEMO_MENU_NAME],
      );
      await em.execute(
        `delete from megamenu_items where megamenu_id in
           (select id from megamenus where name = ?)`,
        [DEMO_MENU_NAME],
      );
      await em.execute(`delete from megamenus where name = ?`, [DEMO_MENU_NAME]);
    },
  },
  {
    // ── 2. the product↔category and channel↔product bridges ───────────────
    // Two join tables, neither of which either module owns alone. The leaf a
    // product belongs to is read off the product's **own slug**, which the
    // demo mints as `demo-<leaf>-<index>`: the previous shape kept a parallel
    // `productLeaves` array in memory beside the products, and an off-by-one
    // between the naming loop and the category loop once filed every product
    // under its neighbouring category.
    name: 'product↔category and channel↔product bridges',
    modules: ['catalog'],
    async apply(em) {
      const { Product } = await catalogRows();
      const channel = await systemDefaultChannel(em);
      const products = await em.find(Product, {
        slug: { $like: `${DEMO_PRODUCT_SLUG_PREFIX}%` },
      });
      const leafSlugs = new Set(MENU_SECTIONS.flatMap((section) => section.leaves));
      const categories = await categoriesBySlug(em);
      const firstLeaf = categories.get(MENU_SECTIONS[0]!.leaves[0]!);

      const categoryRows: string[] = [];
      const categoryParams: unknown[] = [];
      const channelRows: string[] = [];
      const channelParams: unknown[] = [];
      for (const product of products) {
        const segment = product.slug.slice(DEMO_PRODUCT_SLUG_PREFIX.length).split('-')[0];
        // A composite (`demo-grouped-set-0001`) names no leaf, and joins the
        // first one — which is what the previous shape did with `leaves[0]`.
        const leaf =
          segment !== undefined && leafSlugs.has(segment) ? categories.get(segment) : firstLeaf;
        if (leaf !== undefined) {
          categoryRows.push('(?, ?)');
          categoryParams.push(product.id, leaf.id);
        }
        channelRows.push('(?, ?)');
        channelParams.push(channel.id, product.id);
      }
      // `on conflict do nothing` rather than a probe, and the difference
      // matters here: both of these are pure join tables with a composite
      // primary key, so a **partially** bridged catalogue — a product added
      // after the last run — finishes bridging on the next one, which a
      // whole-table probe would skip.
      if (categoryRows.length > 0) {
        await em.execute(
          `insert into product_categories (product_id, category_id)
            values ${categoryRows.join(', ')}
            on conflict do nothing`,
          categoryParams,
        );
      }
      if (channelRows.length > 0) {
        await em.execute(
          `insert into sales_channel_products (sales_channel_id, product_id)
            values ${channelRows.join(', ')}
            on conflict do nothing`,
          channelParams,
        );
      }
      // Issue #2680 — the tree on the same channel. A channel with category assignments shows
      // only the categories assigned to it, with every ancestor assigned too, and a category
      // created through the admin is assigned to the default channel; the demo writes its rows
      // directly, so it assigns them here, root included.
      const { Category } = await catalogRows();
      const root = await em.findOne(Category, { slug: DEMO_ROOT_CATEGORY_SLUG });
      const treeIds = [...(root ? [root.id] : []), ...[...categories.values()].map((category) => category.id)];
      if (treeIds.length > 0) {
        await em.execute(
          `insert into sales_channel_categories (sales_channel_id, category_id)
            values ${treeIds.map(() => '(?, ?)').join(', ')}
            on conflict do nothing`,
          treeIds.flatMap((id) => [channel.id, id]),
        );
      }
    },
    async withdraw(em) {
      await em.execute(
        `delete from sales_channel_categories where category_id in
           (select id from categories where slug = any(?::text[]))`,
        [`{${[DEMO_ROOT_CATEGORY_SLUG, ...MENU_SECTIONS.flatMap((section) => [section.slug, ...section.leaves])].join(',')}}`],
      );
      await em.execute(
        `delete from product_categories where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
      await em.execute(
        `delete from sales_channel_products where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
    },
  },
  {
    // ── 2b. the scope product's texts above Global (feature 174) ──────────
    // `product_value_overrides` is `catalog`'s table, but every row names a
    // sales channel — the kernel's — so the step is the composition's, as the
    // bridges above are. The scope product is sold on the VIP channel as well,
    // so both channels' texts are reachable. `on conflict do nothing` on the
    // stores' own unique indexes: a text an operator has since edited is theirs.
    name: "the scope product's Channel and Channel × language texts",
    modules: ['catalog'],
    async apply(em) {
      const { Product } = await catalogRows();
      const product = await em.findOne(Product, { sku: DEMO_SCOPE_PRODUCT_SKU }, { fields: ['id'] });
      const vip = await em.findOne(SalesChannel, { code: DEMO_VIP_CHANNEL_CODE });
      if (product === null || vip === null) return;
      const retail = await systemDefaultChannel(em);
      await em.execute(
        `insert into sales_channel_products (sales_channel_id, product_id)
          values (?, ?)
          on conflict do nothing`,
        [vip.id, product.id],
      );
      const rows: string[] = [];
      const params: unknown[] = [];
      for (const text of DEMO_SCOPE_PRODUCT_TEXTS) {
        rows.push('(?, ?, ?, ?, ?, ?::jsonb, now(), now())');
        params.push(
          crypto.randomUUID(),
          product.id,
          text.key,
          text.channel === 'retail' ? retail.id : vip.id,
          text.languageCode,
          JSON.stringify({ v: text.value }),
        );
      }
      await em.execute(
        `insert into product_value_overrides
           (id, product_id, attribute_key, channel_id, language_code, value, created_at, updated_at)
          values ${rows.join(', ')}
          on conflict do nothing`,
        params,
      );
    },
    async withdraw(em) {
      await em.execute(
        `delete from product_value_overrides where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
    },
  },
  {
    // ── 3a. the demo organisation joins the VIP customer group ────────────
    // Feature 160 (FR-044, E3): *Acme B2B (demo)* is in *VIP*. The group is
    // `customer_accounts`' demo data and the organisation `organizations'`; the
    // membership is the organisation's column naming the group, so it is two
    // modules' rows and this step's (§5.1).
    name: 'demo organisation joins the VIP customer group',
    modules: ['organizations', 'customer_accounts'],
    async apply(em) {
      await em.execute(
        `update organizations set customer_group_id = (select id from customer_groups where code = ?)
          where tax_id = ? and customer_group_id is null`,
        [DEMO_VIP_GROUP_CODE, DEMO_ORG_TAX_ID],
      );
    },
    async withdraw(em) {
      await em.execute(
        `update organizations set customer_group_id = null
          where tax_id = ? and customer_group_id in (select id from customer_groups where code = ?)`,
        [DEMO_ORG_TAX_ID, DEMO_VIP_GROUP_CODE],
      );
    },
  },
  {
    // ── 3b. the demo's prices ──────────────────────────────────────────────
    // Feature 160 (FR-044, N12): a base price for every demo product in the
    // PLN base book, and the price books of the owner's scenarios E1–E3 on the
    // demo channel (E3's active, E1's and E2's drafts). Every row names a demo
    // product, the *Screws* category, the demo organisation or the VIP group,
    // so the step is the composition's; the writing is `price_lists`' own,
    // through the install surface it publishes, over the ids resolved here.
    // A product carries no price of its own any more, so nothing is read off
    // the catalogue but the products' SKUs.
    name: 'base prices and price books over the demo catalogue',
    modules: ['price_lists', 'catalog', 'organizations', 'customer_accounts'],
    async apply(em) {
      const [{ seedDemoPriceBooks }, { Product }, { Organization }] = await Promise.all([
        import('@endora-commerce/mod-price-lists/backend'),
        catalogRows(),
        organizationRows(),
      ]);
      const channel = await systemDefaultChannel(em);
      const products = await em.find(
        Product,
        { slug: { $like: `${DEMO_PRODUCT_SLUG_PREFIX}%` } },
        { fields: ['id', 'sku'] },
      );
      const screws = (await categoriesBySlug(em)).get('screws');
      const organization = await findDemoOrganization(em, Organization, DEMO_ORG_TAX_ID);
      const [group] = await em.execute<Array<{ id: string }>>(
        `select id from customer_groups where code = ?`,
        [DEMO_VIP_GROUP_CODE],
      );
      if (screws === undefined || organization === null || group === undefined) return;
      await seedDemoPriceBooks(em, {
        channelId: channel.id,
        products: products.map((product) => ({ id: product.id, sku: product.sku })),
        screwsCategoryId: screws.id,
        acmeOrganizationId: organization.id,
        vipCustomerGroupId: group.id,
      });
    },
    async withdraw(em) {
      const [{ withdrawDemoPriceBooks }, { Product }] = await Promise.all([
        import('@endora-commerce/mod-price-lists/backend'),
        catalogRows(),
      ]);
      const products = await em.find(
        Product,
        { slug: { $like: `${DEMO_PRODUCT_SLUG_PREFIX}%` } },
        { fields: ['id'] },
      );
      await withdrawDemoPriceBooks(
        em,
        products.map((product) => product.id),
      );
    },
  },
  {
    // ── 3c. the VIP channel hides prices until sign-in ────────────────────
    // Issue #492. The VIP channel used to be created as a non-public channel,
    // a flag that withheld prices from its signed-in B2B buyers as well as
    // from anonymous visitors. That flag is retired; "hide prices until
    // sign-in" is the display-mode chain's `pricing.unauthenticated_display_mode
    // = none`, set for this channel only, so its buyers see their prices and
    // the retail channel keeps publishing prices to everyone.
    //
    // A composition step rather than part of the foundation: the setting is
    // `price_lists`' declaration, so the step is guarded on that module like
    // any other. The rows are the kernel's (`settings`, `setting_values`), the
    // same two `PriceListService.setSettingsDisplayMode` writes. A value the
    // channel already carries is an operator's and is left alone.
    name: 'the VIP channel hides prices until sign-in',
    modules: ['price_lists'],
    async apply(em) {
      const channel = await em.findOne(SalesChannel, { code: DEMO_VIP_CHANNEL_CODE });
      const setting = await em.findOne(Setting, {
        code: PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE,
      });
      if (channel === null || setting === null) return;
      const existing = await em.findOne(SettingValue, {
        setting: setting.id,
        salesChannel: channel.id,
      });
      if (existing !== null) return;
      em.create(SettingValue, { setting, salesChannel: channel, value: 'none' });
      await em.flush();
    },
    async withdraw(em) {
      // The foundation's withdrawal deletes the channel later, and its values
      // with it (`on delete cascade`). Removed here as well, so this step's
      // withdrawal does not depend on another step having run.
      await em.execute(
        `delete from setting_values
          where setting_id in (select id from settings where code = ?)
            and sales_channel_id in (select id from sales_channels where code = ?)`,
        [PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE, DEMO_VIP_CHANNEL_CODE],
      );
    },
  },
  {
    // ── 4. the stock spread ───────────────────────────────────────────────
    // 60% of a deterministic per-product quantity in the system warehouse and
    // 40% in the demo's second one, so the inventory landing, the per-product
    // roster and the channel-binding panels all have real data. A product that
    // already carries stock is skipped, so a re-run doubles nothing.
    name: 'stock spread across the demo warehouses',
    modules: ['inventory', 'catalog'],
    async apply(em) {
      const [{ Product }, { StockLevel, Warehouse, DEFAULT_WAREHOUSE_ID }] = await Promise.all([
        catalogRows(),
        inventoryRows(),
      ]);
      const krakow = await em.findOne(Warehouse, { code: KRAKOW_WAREHOUSE_CODE });
      const products = await em.find(Product, {});
      let created = 0;
      for (const product of products) {
        const existing = await em.find(StockLevel, { productId: product.id });
        if (existing.length > 0) continue;
        const baseQuantity = 50 + (parseInt(product.id.replace(/-/g, '').slice(0, 8), 16) % 200);
        const defaultQuantity = Math.floor(baseQuantity * 0.6);
        em.persist(
          em.create(StockLevel, {
            productId: product.id,
            warehouseId: DEFAULT_WAREHOUSE_ID,
            onHand: defaultQuantity,
          }),
        );
        created += 1;
        // The second warehouse is `inventory`'s own demo row. Without it the
        // spread is simply the whole quantity in the default warehouse, which
        // is a coherent shop rather than a broken one.
        if (krakow !== null) {
          em.persist(
            em.create(StockLevel, {
              productId: product.id,
              warehouseId: krakow.id,
              onHand: baseQuantity - defaultQuantity,
            }),
          );
          created += 1;
        }
      }
      if (created > 0) await em.flush();
    },
    async withdraw(em) {
      await em.execute(
        `delete from stock_levels where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
    },
  },
  {
    // ── 5. the buyer↔organisation membership ──────────────────────────────
    // Principle XI: the Organization is the one tenant concept and every
    // transacting customer has one. Which organisation the demo buyer belongs
    // to is a statement about the shop, not about `customer_accounts` — so it
    // is the composition's.
    //
    // **It is the account's *creation* and not an update, because the schema
    // leaves no other shape.** `customer_accounts.organization_id` is
    // `NOT NULL`: the column was nullable for a year, three write paths
    // produced NULLs, and Principle XI closed it, because MikroORM applies its
    // tenant filter to `SELECT`/`UPDATE`/`DELETE` and not to `INSERT`, so a
    // `NOT NULL` column is the only refusal available for a tenant-less row.
    // So "create the buyer, then join it" cannot be written, and the entity's
    // own doc block says the account and its organisation are created in one
    // transaction. The composition is the only place that holds both.
    name: 'demo buyer joins the demo organisation',
    // The one sign-in the composed report could not print until T226 opened the
    // platform: the buyer is created here and by nothing else, because
    // `customer_accounts.organization_id` is `NOT NULL` (Principle XI).
    credentials: [
      { label: 'Organization Admin', value: `${DEMO_BUYER_EMAIL} / ${DEMO_BUYER_PASSWORD}` },
    ],
    modules: ['customer_accounts', 'organizations'],
    async apply(em) {
      const [{ Organization }, { CustomerAccount }] = await Promise.all([
        organizationRows(),
        customerAccountRows(),
      ]);
      const organization = await findDemoOrganization(em, Organization, DEMO_ORG_TAX_ID);
      if (organization === null) return;
      // Feature 154 — a buyer may shop only on the sales channels its
      // Organization is assigned, so the demo organisation is assigned the
      // system-default channel the retail store adopts. A bridge row like the
      // channel↔product ones above, and idempotent the same way.
      await em.execute(
        `insert into sales_channel_organizations (sales_channel_id, organization_id)
           select id, ? from sales_channels where system_default = true
           on conflict do nothing`,
        [organization.id],
      );
      // The buyer administers the demo organisation (`specs/170-organization-roles/`):
      // its predefined Administrator role, which the organisation's own insert
      // created. The role is written with the Organization — the composite
      // foreign key refuses a role of any other one.
      const [administrator] = (await em.execute(
        `select id from organization_roles where organization_id = ? and kind = 'administrator'`,
        [organization.id],
      )) as Array<{ id: string }>;
      if (administrator === undefined) {
        throw new Error('The demo organisation has no Administrator role — migration M2 has not run.');
      }
      const existing = await em.findOne(CustomerAccount, { email: DEMO_BUYER_EMAIL });
      if (existing !== null) {
        existing.organizationId = organization.id;
        existing.organizationRoleId = administrator.id;
        await em.flush();
        return;
      }
      const buyer = em.create(CustomerAccount, {
        organizationId: organization.id,
        email: DEMO_BUYER_EMAIL,
        passwordHash: await hashPassword(DEMO_BUYER_PASSWORD),
        // Issue #222 — the demo password is a real one, printed by the seed
        // and used to sign in with. An unstamped row would make the demo
        // database the one place where a usable password reads as "none on
        // record".
        passwordSetAt: new Date(),
        firstName: 'Demo',
        lastName: 'Buyer',
        organizationRoleId: administrator.id,
        emailVerifiedAt: new Date(),
      });
      await em.persist(buyer).flush();
    },
    async withdraw(em) {
      // The buyer this step created, and only that one. Whoever joined the
      // demo organisation since, and everything any of its accounts was used
      // to create, is withdrawn before any step (`demo-usage.ts`).
      const { Organization } = await organizationRows();
      const organization = await findDemoOrganization(em, Organization, DEMO_ORG_TAX_ID);
      if (organization !== null) {
        await em.execute(
          `delete from sales_channel_organizations where organization_id = ?`,
          [organization.id],
        );
      }
      const { CustomerAccount } = await customerAccountRows();
      const buyer = await em.findOne(CustomerAccount, { email: DEMO_BUYER_EMAIL });
      if (buyer === null) return;
      await em.remove(buyer).flush();
    },
  },
  {
    // ── 6. the product attributes and their Default-set membership ────────
    // A product attribute is a `custom_field_definitions` row paired 1:1 with a
    // `product_attributes` extension row (feature 061), created in one call, so
    // it is two modules' rows in one statement and no module's demo data
    // (§5.1). `attribute-fixtures.ts` is that call and is the one copy of it
    // (FR-019); its own header says a file writing both tables is composition.
    //
    // It runs after `catalog`'s products rather than before them, which the
    // host block did the other way round. Nothing depends on the order:
    // `products.attributeValues` is a JSONB blob naming these attributes by key
    // with no reference to them at all.
    name: 'product attributes over the demo catalogue',
    modules: ['catalog', 'custom_fields'],
    async apply(em) {
      const { AttributeSetAttribute } = await catalogRows();
      const definitions: { readonly id: string }[] = [];
      for (const attribute of DEMO_PRODUCT_ATTRIBUTES) {
        const existing = await findAttributeDefinitionByKey(em, attribute.key);
        if (existing !== null) {
          definitions.push(existing);
          continue;
        }
        const { definition } = await createAttributeFixture(em, attribute);
        definitions.push(definition);
      }

      // Feature 002 — every seeded attribute joins the system Default set, so
      // the admin Product editor lists them out of the box.
      for (const [index, definition] of definitions.entries()) {
        const existing = await em.findOne(AttributeSetAttribute, {
          attributeSetId: DEFAULT_ATTRIBUTE_SET_ID,
          customFieldDefinitionId: definition.id,
        });
        if (existing !== null) continue;
        em.persist(
          em.create(AttributeSetAttribute, {
            attributeSetId: DEFAULT_ATTRIBUTE_SET_ID,
            customFieldDefinitionId: definition.id,
            position: index,
          }),
        );
      }
      await em.flush();
    },
    async withdraw(em) {
      // By the seven keys this step created, and in the order the references
      // run. The host's reset deleted **every** product-host definition, which
      // took an operator's own attributes with it.
      const keys = DEMO_PRODUCT_ATTRIBUTES.map((attribute) => attribute.key);
      await em.execute(
        `delete from attribute_set_attributes where custom_field_definition_id in
           (select id from custom_field_definitions
             where entity_type = 'product' and key in (${placeholders(keys.length)}))`,
        keys,
      );
      await em.execute(
        `delete from product_attributes where custom_field_definition_id in
           (select id from custom_field_definitions
             where entity_type = 'product' and key in (${placeholders(keys.length)}))`,
        keys,
      );
      await em.execute(
        `delete from custom_field_options where definition_id in
           (select id from custom_field_definitions
             where entity_type = 'product' and key in (${placeholders(keys.length)}))`,
        keys,
      );
      await em.execute(
        `delete from custom_field_definitions where entity_type = 'product'
            and key in (${placeholders(keys.length)})`,
        keys,
      );
    },
  },
  {
    // ── 6b. one filter landing page ───────────────────────────────────────
    // Issue #2977. The page is `filter_landing_pages`' row, on the kernel's channel, over
    // `catalog`'s category and an attribute the step above creates, so it is a composition step.
    // A page with the same code or the same filters is left as it is.
    name: 'a filter landing page over the demo catalogue',
    modules: ['filter_landing_pages', 'catalog', 'custom_fields'],
    async apply(em) {
      const { FilterLandingPage, FilterLandingPageLanguage } = await filterLandingPageRows();
      const channel = await systemDefaultChannel(em);
      const category = (await categoriesBySlug(em)).get(DEMO_LANDING_PAGE.categorySlug);
      if (category === undefined) return;
      const filters = DEMO_LANDING_PAGE.filters.map((filter) => ({
        attributeKey: filter.attributeKey,
        values: [...filter.values],
      }));
      const filterSignature = landingFilterSignature(filters);
      const held = await em.findOne(FilterLandingPage, {
        salesChannelId: channel.id,
        $or: [{ code: DEMO_LANDING_PAGE.code }, { categoryId: category.id, filterSignature }],
      });
      if (held !== null) return;
      const page = em.create(FilterLandingPage, {
        salesChannelId: channel.id,
        categoryId: category.id,
        code: DEMO_LANDING_PAGE.code,
        filters,
        filterSignature,
        version: 1,
      });
      await em.persist(page).flush();
      const contentChangedAt = new Date();
      for (const version of DEMO_LANDING_PAGE.versions) {
        em.persist(
          em.create(FilterLandingPageLanguage, {
            ...version,
            filterLandingPageId: page.id,
            salesChannelId: channel.id,
            categoryId: category.id,
            contentChangedAt,
          }),
        );
      }
      await em.flush();
    },
    async withdraw(em) {
      // By the code this step gives it, on a demo category; its versions go with it
      // (`on delete cascade`).
      await em.execute(
        `delete from filter_landing_pages where code = ?
            and category_id in (select id from categories where slug = ?)`,
        [DEMO_LANDING_PAGE.code, DEMO_LANDING_PAGE.categorySlug],
      );
    },
  },
  {
    // ── 7. the product images ─────────────────────────────────────────────
    // Two or three placeholder images per simple product, so storefront cards
    // and the PDP render real `<img>` tags out of the box. Each mints an
    // `assets` row — `assets_library`'s table — and hands its id to
    // `product_assets`, `gallery_items` and `gallery_item_labels`, all
    // `catalog`'s: two modules' rows in one statement (§5.1).
    //
    // The gallery rows mirror the legacy `product_assets` ones so a seeded
    // product looks identical to one whose photos an operator uploaded through
    // the Assets Library — without them the admin Product card's Gallery table
    // reads empty while the storefront falls back to the legacy rows.
    name: 'placeholder images for the demo catalogue',
    modules: ['catalog', 'assets_library'],
    async apply(em) {
      const products = await demoSimpleProducts(em);
      const held = await em.execute<{ n: string }[]>(
        `select count(*)::text as n from product_assets where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
      // Idempotent by a probe on the join rather than per product: the images
      // are one deterministic batch, so either the demo has them or it has not.
      if (Number(held[0]?.n ?? '0') > 0 || products.length === 0) return;

      const assetRows: string[] = [];
      const assetParams: unknown[] = [];
      const productAssetRows: string[] = [];
      const productAssetParams: unknown[] = [];
      const galleryRows: string[] = [];
      const galleryParams: unknown[] = [];
      const labelRows: string[] = [];
      const labelParams: unknown[] = [];
      for (const [index, product] of products.entries()) {
        const leafSlug = product.slug.slice(DEMO_PRODUCT_SLUG_PREFIX.length).split('-')[0]!;
        const background = leafImageColor(leafSlug);
        const imageCount = 2 + (index % 2); // 2 or 3 images per product
        for (let position = 0; position < imageCount; position++) {
          const assetId = crypto.randomUUID();
          const url = productPlaceholderSvg(leafSlug, background, position);
          assetRows.push(`(?, 'image', ?, 'image/svg+xml', ?, ?, now(), now())`);
          assetParams.push(
            assetId,
            `${product.slug}-${position + 1}.svg`,
            Buffer.byteLength(url),
            url,
          );
          productAssetRows.push('(?, ?, ?)');
          productAssetParams.push(product.id, assetId, position);

          const galleryItemId = crypto.randomUUID();
          galleryRows.push('(?, ?, ?, ?, now(), now())');
          galleryParams.push(galleryItemId, product.id, assetId, position);
          const label = GALLERY_POSITION_LABELS[position];
          if (label) {
            labelRows.push('(?, ?, ?)');
            labelParams.push(galleryItemId, product.id, label);
          }
        }
      }
      await em.execute(
        `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
         values ${assetRows.join(', ')}`,
        assetParams,
      );
      await em.execute(
        `insert into product_assets (product_id, asset_id, position) values ${productAssetRows.join(', ')}`,
        productAssetParams,
      );
      await em.execute(
        `insert into gallery_items (id, product_id, asset_id, position, created_at, updated_at)
         values ${galleryRows.join(', ')}`,
        galleryParams,
      );
      await em.execute(
        `insert into gallery_item_labels (gallery_item_id, product_id, label) values ${labelRows.join(', ')}`,
        labelParams,
      );
    },
    async withdraw(em) {
      // The asset ids are collected before the joins that name them go, because
      // afterwards nothing in the database says which `assets` rows were the
      // demo's. An operator's own upload against a demo product is a different
      // row and survives: only assets this step created carry both a demo
      // product's slug in their filename and the `.svg` the generator writes.
      const like = `${DEMO_PRODUCT_SLUG_PREFIX}%`;
      const assets = await em.execute<{ id: string }[]>(
        `select a.id from assets a
           join product_assets pa on pa.asset_id = a.id
           join products p on p.id = pa.product_id
          where p.slug like ? and a.filename = p.slug || '-' || (pa.position + 1) || '.svg'`,
        [like],
      );
      const ids = assets.map((row) => row.id);
      await em.execute(
        `delete from gallery_item_labels where product_id in
           (select id from products where slug like ?)`,
        [like],
      );
      await em.execute(
        `delete from gallery_items where product_id in
           (select id from products where slug like ?)`,
        [like],
      );
      await em.execute(
        `delete from product_assets where product_id in
           (select id from products where slug like ?)`,
        [like],
      );
      if (ids.length > 0) {
        await em.execute(
          `delete from assets where id in (${placeholders(ids.length)})`,
          ids,
        );
      }
    },
  },
  {
    // ── 8. the sample attachments ─────────────────────────────────────────
    // Two PDF assets attached to the first three simple products as a
    // certificate and a tech spec, so the storefront PDP renders its
    // AttachmentsList without an operator uploading anything. Same two modules
    // as the images, and the same reason it is a step (§5.1).
    //
    // The attachment **types** are `catalog`'s own, created by a migration; a
    // deployment that removed one gets the other's attachments and no error,
    // which is the degrade the host block already took.
    name: 'sample attachments for the demo catalogue',
    modules: ['catalog', 'assets_library'],
    async apply(em) {
      const products = (await demoSimpleProducts(em)).slice(0, 3);
      if (products.length === 0) return;
      const productIds = products.map((product) => product.id);
      const held = await em.execute<{ n: string }[]>(
        `select count(*)::text as n from product_attachments
          where product_id in (${placeholders(productIds.length)})`,
        productIds,
      );
      if (Number(held[0]?.n ?? '0') > 0) return;

      const assetIdByFilename = new Map<string, string>();
      const assetRows: string[] = [];
      const assetParams: unknown[] = [];
      for (const asset of DEMO_ATTACHMENT_ASSETS) {
        const assetId = crypto.randomUUID();
        assetIdByFilename.set(asset.filename, assetId);
        assetRows.push(`(?, 'pdf', ?, 'application/pdf', ?, ?, now(), now())`);
        assetParams.push(assetId, asset.filename, asset.sizeBytes, asset.url);
      }
      await em.execute(
        `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
         values ${assetRows.join(', ')}`,
        assetParams,
      );

      const typeCodes = DEMO_ATTACHMENT_ASSETS.map((asset) => asset.typeCode);
      const types = await em.execute<{ id: string; code: string }[]>(
        `select id, code from attachment_types where code in (${placeholders(typeCodes.length)})`,
        typeCodes,
      );
      const typeIdByCode = new Map(types.map((row) => [row.code, row.id]));
      for (const [index, product] of products.entries()) {
        for (const [position, asset] of DEMO_ATTACHMENT_ASSETS.entries()) {
          const typeId = typeIdByCode.get(asset.typeCode);
          if (typeId === undefined) continue;
          await em.execute(
            `insert into product_attachments (id, product_id, asset_id, attachment_type_id, name, description, position, created_at, updated_at)
             values (?, ?, ?, ?, ?, ?, ?, now(), now())`,
            [
              crypto.randomUUID(),
              product.id,
              assetIdByFilename.get(asset.filename),
              typeId,
              `${asset.name} ${index + 1}`,
              asset.description,
              position,
            ],
          );
        }
      }
    },
    async withdraw(em) {
      await em.execute(
        `delete from product_attachments where product_id in
           (select id from products where slug like ?)`,
        [`${DEMO_PRODUCT_SLUG_PREFIX}%`],
      );
      const filenames = DEMO_ATTACHMENT_ASSETS.map((asset) => asset.filename);
      await em.execute(
        `delete from assets where kind = 'pdf'
           and filename in (${placeholders(filenames.length)})`,
        filenames,
      );
    },
  },
  {
    // ── 7. the credit limit granted to the demo organisation ──────────────
    // `credit_limits` owns the row and `organizations` owns the party it is
    // granted to, so the grant is two modules' rows in one statement and no
    // module's demo data (§5.1).
    //
    // It is what makes `payment_methods`' `credit_limit` method visible at
    // all: checkout hides that method from a buyer whose organisation holds no
    // grant, and again when the cart exceeds what is available. Without this
    // row the demo would offer an option no seeded buyer can ever see.
    name: 'credit limit granted to the demo organisation',
    modules: ['credit_limits', 'organizations'],
    async apply(em) {
      const [{ Organization }, { CreditLimit }] = await Promise.all([
        organizationRows(),
        creditLimitRows(),
      ]);
      const organization = await findDemoOrganization(em, Organization, DEMO_ORG_TAX_ID);
      if (organization === null) return;
      const existing = await em.findOne(CreditLimit, { organizationId: organization.id });
      // One row per organisation is a unique index on that table, so a second
      // run must probe rather than insert.
      if (existing !== null) return;
      em.create(CreditLimit, {
        organizationId: organization.id,
        grantedAmount: DEMO_CREDIT_LIMIT.grantedAmount,
        currency: DEMO_CREDIT_LIMIT.currency,
      });
      await em.flush();
    },
    async withdraw(em) {
      // By the organisation the demo created, in SQL rather than through the
      // ORM: `CreditLimit` is `@OrgScoped`, and a withdrawal that depended on
      // the ambient tenant would remove a different set on a different scope.
      await em.execute(
        `delete from credit_limits where organization_id in
           (select id from organizations where tax_id = ?)`,
        [DEMO_ORG_TAX_ID],
      );
    },
  },
  // ── the sales pipeline on CRM's board ───────────────────────────────────
  // A dozen Sales Opportunities for the demo organisation, assigned across the
  // demo Sales Reps, with the history, tags and notes a three-month-old
  // pipeline carries. `crm` owns the rows and four other modules own what they
  // name, so it is a step (§5.1); it is long, so it is a file of its own.
  //
  // After the buyer, whom some Opportunities name as their contact person. On
  // the way out it is therefore withdrawn before the buyer is — which is also
  // before `organizations`' own `reset`, the order the foreign key on
  // `crm_opportunities.organization_id` (`on delete restrict`) needs.
  demoSalesPipelineStep,
  // The demo Projects and their Template (`projects.ts`): after the pipeline,
  // and their Tasks after them. On the way out the Tasks go first, then the
  // Projects — before `organizations`' own reset, which the foreign key on
  // `project_organizations.organization_id` (`on delete restrict`) needs.
  demoProjectsStep,
  demoProjectTasksStep,
  // The Tasks of no Project (`tasks.ts`, `specs/165-task-management/` R-23):
  // they name no other step's rows, so their place is only by kind, after the
  // Project Tasks. On the way out they go first, before `admin_users`' reset.
  demoTasksStep,
];

/**
 * The reason an operator reads for a step that did not run.
 *
 * It names **which** module is absent, because "one of two modules is missing"
 * is not something anybody can act on.
 */
function absenceReason(absent: readonly string[]): string {
  const list = absent.join(', ');
  return absent.length === 1
    ? `'${list}' is not present in this instance, and this step writes its rows`
    : `these modules are not present in this instance: ${list}`;
}

/**
 * Build this instance's composition.
 *
 * Both directions run every step's guard afresh: `withdraw` over a module that
 * has since been switched off is the same reported skip `apply` would be, and
 * not a half-executed withdrawal.
 */
export function createDemoComposition(deps: DemoCompositionDeps): DemoComposition {
  const runSteps = async (
    direction: 'apply' | 'withdraw',
    steps: readonly CompositionStep[],
  ): Promise<DemoCompositionResult> => {
    const applied: string[] = [];
    const skipped: { step: string; reason: string }[] = [];
    const credentials: DemoCredential[] = [];
    // `withdraw` unwinds in the reverse of the order `apply` built (§5.5's
    // shape, one level down): the bridges and the stock hang off rows the
    // steps above them assume.
    const ordered = direction === 'apply' ? steps : [...steps].reverse();
    for (const step of ordered) {
      const absent = step.modules.filter((moduleId) => !deps.isPresent(moduleId));
      if (absent.length > 0) {
        skipped.push({ step: step.name, reason: absenceReason(absent) });
        continue;
      }
      await step[direction](deps.em);
      applied.push(step.name);
      // Only on the way in: a withdrawal that advertised a sign-in has just
      // deleted the account behind it.
      if (direction === 'apply' && step.credentials) credentials.push(...step.credentials);
    }
    return { applied, skipped, ...(credentials.length === 0 ? {} : { credentials }) };
  };

  return {
    // Every statement in this package goes through `deps.em` — see "Every
    // statement goes through the EntityManager" above, and the test that
    // reads these sources for anything else.
    withdrawsInsideTransaction: true,
    apply: () => runSteps('apply', STEPS),
    // What using the demo left behind goes first (`demo-usage.ts`): every later
    // step, and every module's own withdrawal, assumes nothing still refers to
    // the rows it removes.
    withdraw: async () => {
      // `organizations` holds the demo organisation everything below is found
      // through. Where it is not present there is no such organisation, and
      // the question is not put to the database at all — an instance holding
      // none of these modules is an ordinary instance.
      const usage: DemoCompositionResult = deps.isPresent('organizations')
        ? await withdrawDemoUsage({
            em: deps.em,
            organizationTaxId: DEMO_ORG_TAX_ID,
            buyerEmail: DEMO_BUYER_EMAIL,
            ...(deps.deleteFinancialRecords === true ? { deleteFinancialRecords: true } : {}),
          })
        : {
            applied: [],
            skipped: [
              { step: DEMO_USAGE_WITHDRAWAL_NAME, reason: absenceReason(['organizations']) },
            ],
          };
      const steps = await runSteps('withdraw', STEPS);
      return {
        applied: [...usage.applied, ...steps.applied],
        skipped: [...usage.skipped, ...steps.skipped],
        ...(usage.storedFiles === undefined ? {} : { storedFiles: usage.storedFiles }),
      };
    },
    // §5.5a. Declared rather than omitted even though `FOUNDATION_STEPS` holds
    // one step: the phase is what the runner calls, and an instance that grows
    // a second foundation step must not also have to remember to wire it.
    applyFoundation: () => runSteps('apply', FOUNDATION_STEPS),
    withdrawFoundation: () => runSteps('withdraw', FOUNDATION_STEPS),
  };
}

/** The step names, for a test that asserts the composition's shape. */
export const DEMO_COMPOSITION_STEP_NAMES: readonly string[] = STEPS.map((step) => step.name);

/** The foundation's step names (§5.5a), in the order they run. */
export const DEMO_FOUNDATION_STEP_NAMES: readonly string[] = FOUNDATION_STEPS.map(
  (step) => step.name,
);

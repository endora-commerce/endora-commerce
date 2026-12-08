import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  AdminRole,
  AdminUser,
  Order,
  Organization,
  OrganizationSalesRepAssignment,
} from './package-entities.js';
import { SEED_PRODUCT_101_ID } from './seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from './seed-commerce.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from './test-actors.js';
import type { BackendServerHandle } from './test-server.js';
import { bindOrganizationsToFixtureChannelsSql } from './sales-channel-access.js';

/**
 * Fixtures shared by the `crm` contract and integration tests
 * (`specs/143-crm-sales-opportunities/`).
 *
 * **Why the workflow is restored rather than truncated.** The harness empties
 * `crm_opportunities` and its children between files by cascade from
 * `organizations` and `sales_channels`, but the five configuration tables hang
 * off nothing — and three of them are seeded by the module's own migration, so
 * declaring them volatile would hand every later file an empty workflow. A
 * file that changes the configuration therefore calls
 * {@link restoreDefaultCrmWorkflow} in its `beforeAll` (it does not trust what
 * an earlier file left) **and** in its `afterAll` (it does not leave anything
 * for a later one). That makes each file independent of run order in both
 * directions, which a restore in `afterAll` alone would not: a file that died
 * mid-way never reaches it.
 */

export const CRM_API = '/api/v1/admin/crm';

/** The platform administrator — holds every permission and reaches every Organization. */
export const CRM_ADMIN = { b2b_session: 'stub-admin-session' };

/** The workflow the init migration seeds, stated again here as what a test may assume. */
const DEFAULT_STATUSES: ReadonlyArray<{
  code: string;
  name: Record<string, string>;
  defaultName: string;
  kind: 'open' | 'won' | 'lost';
  isInitial: boolean;
  weight: number;
  color: string;
}> = [
  { code: 'new', name: { en: 'New', pl: 'Nowa' }, defaultName: 'New', kind: 'open', isInitial: true, weight: 10, color: '#64748b' },
  { code: 'qualified', name: { en: 'Qualified', pl: 'Zakwalifikowana' }, defaultName: 'Qualified', kind: 'open', isInitial: false, weight: 20, color: '#3b82f6' },
  { code: 'proposal', name: { en: 'Proposal', pl: 'Oferta' }, defaultName: 'Proposal', kind: 'open', isInitial: false, weight: 30, color: '#8b5cf6' },
  { code: 'negotiation', name: { en: 'Negotiation', pl: 'Negocjacje' }, defaultName: 'Negotiation', kind: 'open', isInitial: false, weight: 40, color: '#f59e0b' },
  { code: 'won', name: { en: 'Won', pl: 'Wygrana' }, defaultName: 'Won', kind: 'won', isInitial: false, weight: 90, color: '#10b981' },
  { code: 'lost', name: { en: 'Lost', pl: 'Przegrana' }, defaultName: 'Lost', kind: 'lost', isInitial: false, weight: 100, color: '#ef4444' },
];

const DEFAULT_TRANSITIONS: ReadonlyArray<readonly [string, string]> = [
  ['new', 'qualified'],
  ['qualified', 'proposal'],
  ['proposal', 'negotiation'],
  ['negotiation', 'won'],
  ['proposal', 'won'],
  ['new', 'lost'],
  ['qualified', 'lost'],
  ['proposal', 'lost'],
  ['negotiation', 'lost'],
  ['lost', 'new'],
];

/**
 * Put the workflow configuration back to what the init migration seeds, and
 * drop every mapping and counting status. Opportunities are not touched: a
 * caller that needs none left creates its own and relies on the harness's
 * truncate for the rest.
 */
export async function restoreDefaultCrmWorkflow(em: EntityManager): Promise<void> {
  const conn = em.getConnection();
  await conn.execute('delete from "crm_order_status_mappings"');
  // `specs/203-quote-led-crm/` — the trigger mapping holds its stages (`on delete restrict`), and
  // the seed mark would stop the next file's switch-on from seeding.
  await conn.execute('delete from "crm_quote_trigger_mappings"');
  await conn.execute('delete from "crm_seed_marks"');
  await conn.execute('delete from "crm_value_counting_statuses"');
  await conn.execute('delete from "crm_opportunity_status_transitions"');
  await conn.execute('delete from "crm_opportunity_statuses"');
  for (const status of DEFAULT_STATUSES) {
    await conn.execute(
      `insert into "crm_opportunity_statuses"
         ("id", "code", "name", "default_name", "kind", "is_initial", "weight", "color", "created_at", "updated_at")
       values (gen_random_uuid(), ?, ?::jsonb, ?, ?, ?, ?, ?, now(), now())`,
      [
        status.code,
        JSON.stringify(status.name),
        status.defaultName,
        status.kind,
        status.isInitial,
        status.weight,
        status.color,
      ],
    );
  }
  for (const [from, to] of DEFAULT_TRANSITIONS) {
    await conn.execute(
      `insert into "crm_opportunity_status_transitions" ("id", "from_status_code", "to_status_code", "created_at")
       values (gen_random_uuid(), ?, ?, now())`,
      [from, to],
    );
  }
}

/**
 * An Order of `organizationId`, in the Order workflow's start status (`new`).
 * Written straight to the table, as `orders`' own port test does: the subject
 * of the CRM tests is what happens to an Order that already exists.
 */
export async function seedCrmOrder(
  em: EntityManager,
  overrides: {
    organizationId?: string;
    status?: string;
    total?: string;
    currency?: string;
    sourceQuoteRequestId?: string;
  } = {},
): Promise<{ id: string; businessId: string | null }> {
  const order = em.create(Order, {
    organizationId: overrides.organizationId ?? TEST_ORGANIZATION_ID,
    placedByCustomerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: randomUUID(),
    ...(overrides.status ? { status: overrides.status } : {}),
    deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'd', name: 'd', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'p', name: 'P', kind: 'bank_transfer', adapter: 'bank_transfer' },
    subtotal: '100.00',
    taxTotal: '23.00',
    deliveryTotal: '0.00',
    total: overrides.total ?? '123.00',
    currency: overrides.currency ?? 'PLN',
    placedAt: new Date(),
    ...(overrides.sourceQuoteRequestId ? { sourceQuoteRequestId: overrides.sourceQuoteRequestId } : {}),
  });
  await em.persist(order).flush();
  return { id: order.id, businessId: order.businessId ?? null };
}

/** A second Organization with a row behind it — `crm_opportunities` has a real foreign key. */
/**
 * The representative every fixture Organization is assigned to (issue #305).
 *
 * A sales representative reaches every Organization nobody else governs, so an
 * Organization with no assignment at all is in every representative's reach.
 * The fixtures model the B2B book instead: each Organization is somebody's, and
 * a representative reaches the ones {@link seedCrmSalesRep} gives them (they
 * share the assignment, so it is theirs) and no other. No admin account carries
 * this id; it exists only as the assignment's other party.
 */
export const CRM_BOOK_REP_ID = randomUUID();

/**
 * Issue #305 — put an Organization the harness seeds (`TEST_ORGANIZATION_ID`,
 * `OTHER_TEST_ORGANIZATION_ID`) into the book of {@link CRM_BOOK_REP_ID}, so a
 * representative not given it does not reach it. Returns the undo, which a case
 * runs in `finally` so the assignment does not stand for the rest of its file;
 * the next file starts with none either way (issue #1056).
 */
export async function assignToCrmBook(
  em: EntityManager,
  organizationIds: readonly string[],
): Promise<() => Promise<void>> {
  for (const organizationId of organizationIds) {
    await em.getConnection().execute(
      `insert into "organization_sales_rep_assignments" ("id", "organization_id", "admin_user_id", "created_at")
       values (gen_random_uuid(), ?, ?, now()) on conflict do nothing`,
      [organizationId, CRM_BOOK_REP_ID],
    );
  }
  return async () => {
    await em
      .getConnection()
      .execute(
        `delete from "organization_sales_rep_assignments" where "admin_user_id" = ? and "organization_id" = any(?::uuid[])`,
        [CRM_BOOK_REP_ID, `{${organizationIds.join(',')}}`],
      );
  };
}

export async function seedCrmOrganization(em: EntityManager, label: string): Promise<string> {
  const organization = em.create(Organization, {
    name: `CRM ${label} ${randomUUID().slice(0, 8)}`,
    taxId: `PL${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}`,
    status: 'active',
    vatStatus: 'vat_payer',
    registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
  });
  await em.persist(organization).flush();
  await em.persist(
    em.create(OrganizationSalesRepAssignment, { organizationId: organization.id, adminUserId: CRM_BOOK_REP_ID }),
  ).flush();
  // Feature 154 — an Organization with no sales channel may not shop anywhere;
  // bind the stores the harness seeds.
  await bindOrganizationsToFixtureChannelsSql(em, [organization.id]);
  return organization.id;
}

/**
 * An administrator holding exactly `permissions`, reaching every Organization
 * (any role other than the sales representative's does). Returns the session
 * cookie and an `undo` for `afterAll`.
 */
export async function seedCrmAdmin(
  em: EntityManager,
  label: string,
  permissions: string[],
): Promise<{ cookies: { b2b_session: string }; adminUserId: string; undo: () => void }> {
  const suffix = randomUUID().slice(0, 8);
  const role = em.create(AdminRole, {
    code: `crm_${label}_${suffix}`,
    name: `CRM ${label}`,
    permissions,
  });
  await em.persist(role).flush();
  return registerAdmin(em, role.id, `crm-${label}-${suffix}`);
}

/**
 * A Sales Representative confined to `organizationIds` — the allowed-set tenant
 * context — holding `permissions` on top of whatever the role already carries.
 * The role's code is the platform's own: it is what makes the scope narrow.
 *
 * **The assignments last until the end of the file, and the harness owns their
 * cleanup** (issue #1056): `organizations` declares
 * `organization_sales_rep_assignments` volatile, so the next file's
 * `setupBackendServer` starts with none. Inside one file they do stand for
 * every later case — and since a representative reaches every Organization
 * nobody is assigned to, they narrow what *other* representatives reach too. A
 * case that needs an assignment the rest of its file must not see takes
 * {@link assignToCrmBook}'s undo in a `finally` instead.
 */
export async function seedCrmSalesRep(
  em: EntityManager,
  organizationIds: string[],
  permissions: string[],
): Promise<{ cookies: { b2b_session: string }; adminUserId: string; undo: () => void }> {
  let role = await em.findOne(AdminRole, { code: 'sales_representative' });
  if (!role) {
    role = em.create(AdminRole, {
      code: 'sales_representative',
      name: 'Sales Representative',
      permissions,
    });
  } else {
    role.permissions = [...new Set([...role.permissions, ...permissions])];
  }
  await em.persist(role).flush();
  const admin = await registerAdmin(em, role.id, `crm-rep-${randomUUID().slice(0, 8)}`);
  for (const organizationId of organizationIds) {
    em.create(OrganizationSalesRepAssignment, { organizationId, adminUserId: admin.adminUserId });
  }
  await em.flush();
  return admin;
}

async function registerAdmin(
  em: EntityManager,
  adminRoleId: string,
  slug: string,
): Promise<{ cookies: { b2b_session: string }; adminUserId: string; undo: () => void }> {
  const admin = em.create(AdminUser, {
    email: `${slug}@crm.local`,
    passwordHash: 'x'.repeat(60),
    adminRoleId,
    firstName: 'Crm',
    lastName: slug,
    status: 'active',
  });
  await em.persist(admin).flush();
  const cookie = `stub-${slug}`;
  ADMIN_COOKIES[cookie] = { adminUserId: admin.id };
  return {
    cookies: { b2b_session: cookie },
    adminUserId: admin.id,
    undo: () => {
      delete ADMIN_COOKIES[cookie];
    },
  };
}

/** `POST /opportunities` as the platform administrator; fails the test on anything but 201. */
export async function createCrmOpportunity(
  h: BackendServerHandle,
  body: Record<string, unknown> = {},
  cookies: Record<string, string> = CRM_ADMIN,
): Promise<{ id: string; number: string; version: number; status: { code: string } }> {
  const response = await h.app.inject({
    method: 'POST',
    url: `${CRM_API}/opportunities`,
    cookies,
    payload: { title: 'Fixture opportunity', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN', ...body },
  });
  if (response.statusCode !== 201) {
    throw new Error(`createCrmOpportunity: ${response.statusCode} ${response.body}`);
  }
  return (response.json() as { data: { id: string; number: string; version: number; status: { code: string } } }).data;
}

/** `POST /opportunities/:id/transition`; returns the raw response for the caller to judge. */
export function transitionCrmOpportunity(
  h: BackendServerHandle,
  opportunityId: string,
  to: string,
  cookies: Record<string, string> = CRM_ADMIN,
  reason?: string,
) {
  return h.app.inject({
    method: 'POST',
    url: `${CRM_API}/opportunities/${opportunityId}/transition`,
    cookies,
    payload: { to, ...(reason ? { reason } : {}) },
  });
}

/** `POST /opportunities/:id/links` for an Order. */
export function linkCrmOrder(
  h: BackendServerHandle,
  opportunityId: string,
  orderId: string,
  options: { syncStatus?: boolean; cookies?: Record<string, string> } = {},
) {
  return h.app.inject({
    method: 'POST',
    url: `${CRM_API}/opportunities/${opportunityId}/links`,
    cookies: options.cookies ?? CRM_ADMIN,
    payload: {
      documentKind: 'order',
      documentId: orderId,
      ...(options.syncStatus === undefined ? {} : { syncStatus: options.syncStatus }),
    },
  });
}

/** `PUT /order-status-mappings` with forward mappings `{ opportunityStatus: orderStatus }`. */
export function setCrmForwardMappings(h: BackendServerHandle, mappings: Record<string, string>) {
  return h.app.inject({
    method: 'PUT',
    url: `${CRM_API}/order-status-mappings`,
    cookies: CRM_ADMIN,
    payload: {
      mappings: Object.entries(mappings).map(([opportunityStatusCode, orderStatusCode]) => ({
        direction: 'opportunity_to_order',
        opportunityStatusCode,
        orderStatusCode,
      })),
    },
  });
}

/** `PUT /order-status-mappings` with the whole set, both directions, as given. */
export function setCrmMappings(
  h: BackendServerHandle,
  mappings: ReadonlyArray<{
    direction: 'opportunity_to_order' | 'order_to_opportunity';
    opportunityStatusCode: string;
    orderStatusCode: string;
    requireAllOrders?: boolean;
  }>,
) {
  return h.app.inject({
    method: 'PUT',
    url: `${CRM_API}/order-status-mappings`,
    cookies: CRM_ADMIN,
    payload: { mappings },
  });
}

/**
 * Change an Order's status through the **Orders admin endpoint** — the way an
 * operator does it — and wait until every subscriber of the resulting
 * `order.status_changed.v1` has finished.
 *
 * The bus dispatches to its handlers one after another and awaits each, so a
 * handler registered here, after the composed application's own, runs once
 * theirs have returned. That is what lets a test assert "nothing moved"
 * without sleeping.
 */
export async function changeOrderStatusAsOperator(
  h: BackendServerHandle,
  orderId: string,
  to: string,
): Promise<void> {
  let off: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    off = h.eventBus.on('order.status_changed.v1', (payload: unknown) => {
      const event = payload as { orderId?: string; to?: string };
      if (event.orderId === orderId && event.to === to) resolve();
    });
  });
  try {
    const response = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/status`,
      cookies: CRM_ADMIN,
      payload: { to },
    });
    if (response.statusCode !== 200) {
      throw new Error(`changeOrderStatusAsOperator: ${response.statusCode} ${response.body}`);
    }
    await settled;
  } finally {
    off();
  }
}

/**
 * Assign `adminUserId` to `organizationId` as its Sales Rep, as of `assignedAt`
 * — the row `organizations` keeps, written directly so a test can state which
 * assignment is the longest-standing.
 */
export async function assignCrmSalesRep(
  em: EntityManager,
  organizationId: string,
  adminUserId: string,
  assignedAt: Date = new Date(),
): Promise<void> {
  em.create(OrganizationSalesRepAssignment, { organizationId, adminUserId, createdAt: assignedAt });
  await em.flush();
}

/**
 * Drop every CRM tag (and, by cascade, every tagging). `crm_tags` is platform
 * configuration that hangs off nothing the harness truncates, so a file that
 * creates tags clears them in `beforeAll` and `afterAll`, for the reason
 * {@link restoreDefaultCrmWorkflow} is called in both.
 */
export async function clearCrmTags(em: EntityManager): Promise<void> {
  await em.getConnection().execute('delete from "crm_tags"');
}

/** `POST /tags` as the platform administrator; fails the test on anything but 201. */
export async function createCrmTag(
  h: BackendServerHandle,
  name: string,
  color?: string,
): Promise<{ id: string; name: string; color: string; usageCount: number }> {
  const response = await h.app.inject({
    method: 'POST',
    url: `${CRM_API}/tags`,
    cookies: CRM_ADMIN,
    payload: { name, ...(color ? { color } : {}) },
  });
  if (response.statusCode !== 201) throw new Error(`createCrmTag: ${response.statusCode} ${response.body}`);
  return (response.json() as { data: { id: string; name: string; color: string; usageCount: number } }).data;
}

/**
 * A file in the media library, as an upload leaves it — written straight to
 * `assets`, as the library's own reference tests do: the subject of the CRM
 * tests is what an Opportunity does with a file that already exists. `private`
 * unless said otherwise, which is what an attachment has to be.
 */
export async function seedCrmAsset(
  em: EntityManager,
  overrides: { visibility?: 'public' | 'private'; filename?: string; mimeType?: string; sizeBytes?: number } = {},
): Promise<{ id: string; filename: string; mimeType: string; sizeBytes: number }> {
  const id = randomUUID();
  const filename = overrides.filename ?? `brief-${id.slice(0, 8)}.pdf`;
  const mimeType = overrides.mimeType ?? 'application/pdf';
  const sizeBytes = overrides.sizeBytes ?? 2048;
  const locator = `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}.pdf`;
  await em.getConnection().execute(
    `insert into "assets"
       ("id", "kind", "filename", "mime_type", "size_bytes", "storage_url", "visibility",
        "storage_backend", "storage_locator", "created_at", "updated_at")
     values (?, 'pdf', ?, ?, ?, ?, ?, 'local', ?, now(), now())`,
    [id, filename, mimeType, sizeBytes, locator, overrides.visibility ?? 'private', locator],
  );
  return { id, filename, mimeType, sizeBytes };
}

/** Remove fixture assets: `assets` hangs off nothing the harness truncates. */
export async function removeCrmAssets(em: EntityManager, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await em
    .getConnection()
    .execute(`delete from "assets" where "id" in (${ids.map(() => '?').join(', ')})`, [...ids]);
}

const CUSTOM_FIELDS_API = '/api/v1/admin/custom-fields';

/**
 * Define a custom field for Opportunities through the real admin route, so the
 * definitions cache and the Command's audit entry are the product's own.
 */
export async function defineCrmCustomField(
  h: BackendServerHandle,
  definition: {
    key: string;
    valueType: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'multiselect';
    required?: boolean;
    labelDefault?: string;
    label?: Record<string, string>;
    options?: readonly string[];
  },
): Promise<{ id: string; key: string }> {
  const response = await h.app.inject({
    method: 'POST',
    url: `${CUSTOM_FIELDS_API}/definitions`,
    cookies: CRM_ADMIN,
    payload: {
      entityType: 'opportunity',
      key: definition.key,
      label: definition.label ?? {},
      labelDefault: definition.labelDefault ?? definition.key,
      valueType: definition.valueType,
      required: definition.required ?? false,
      sortOrder: 0,
      config: {},
      options: (definition.options ?? []).map((value, index) => ({
        value,
        label: {},
        labelDefault: value,
        isDefault: false,
        sortOrder: index,
      })),
    },
  });
  if (response.statusCode !== 201) {
    throw new Error(`defineCrmCustomField: ${response.statusCode} ${response.body}`);
  }
  return (response.json() as { data: { id: string; key: string } }).data;
}

/**
 * Remove every custom field defined for Opportunities — through the route, so
 * the cache forgets them too. A required field left behind would refuse every
 * Opportunity a later test file creates.
 */
export async function removeCrmCustomFields(h: BackendServerHandle): Promise<void> {
  const list = await h.app.inject({
    method: 'GET',
    url: `${CUSTOM_FIELDS_API}/definitions?entityType=opportunity`,
    cookies: CRM_ADMIN,
  });
  if (list.statusCode !== 200) throw new Error(`removeCrmCustomFields: ${list.statusCode} ${list.body}`);
  for (const definition of (list.json() as { data: Array<{ id: string }> }).data) {
    const removed = await h.app.inject({
      method: 'DELETE',
      url: `${CUSTOM_FIELDS_API}/definitions/${definition.id}`,
      cookies: CRM_ADMIN,
    });
    if (removed.statusCode !== 204) {
      throw new Error(`removeCrmCustomFields: ${removed.statusCode} ${removed.body}`);
    }
  }
}

/** The storefront customer of the test Organization. */
export const CRM_CUSTOMER = { b2b_session: 'stub-customer-session' };

/**
 * Run `act` and wait until every subscriber of the `eventName` it causes has
 * finished — the event that satisfies `matches`.
 *
 * The bus dispatches to its handlers one after another and awaits each, so a
 * handler registered here, after the composed application's own, runs once
 * theirs have returned. That is what lets a test assert what a subscriber did,
 * or that it did nothing, without sleeping.
 */
export async function whenCrmEventSettled<T>(
  h: BackendServerHandle,
  eventName: string,
  matches: (payload: Record<string, unknown>) => boolean,
  act: () => Promise<T>,
): Promise<T> {
  let off: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    off = h.eventBus.on(eventName as never, (payload: unknown) => {
      if (matches((payload ?? {}) as Record<string, unknown>)) resolve();
    });
  });
  try {
    const result = await act();
    await settled;
    // A placed document whose commit was still in flight when its event
    // arrived is handled off the bus's chain; wait for that as well.
    await crmPlacedDocumentsHandled(h);
    return result;
  } finally {
    off();
  }
}

/** Resolves once the module has no placed document left to look at again. */
export async function crmPlacedDocumentsHandled(h: BackendServerHandle): Promise<void> {
  await (
    h.container.resolve('crmOpportunityAutoCreateService') as { idle(): Promise<void> }
  ).idle();
}

/**
 * A Quote Request submitted by the test Organization's customer through the
 * storefront API — `Pending`, one line of the seeded product.
 */
export async function submitCrmQuoteRequest(
  h: BackendServerHandle,
  line: { quantity?: number; desiredUnitPrice?: number } = {},
): Promise<{ id: string; businessId: string; version: number }> {
  const response = await h.app.inject({
    method: 'POST',
    url: '/api/v1/quote-requests',
    cookies: CRM_CUSTOMER,
    payload: {
      items: [
        {
          productId: SEED_PRODUCT_101_ID,
          quantity: line.quantity ?? 7,
          desiredUnitPrice: line.desiredUnitPrice ?? 12,
        },
      ],
    },
  });
  if (response.statusCode !== 201) {
    throw new Error(`submitCrmQuoteRequest: ${response.statusCode} ${response.body}`);
  }
  return (response.json() as { data: { id: string; businessId: string; version: number } }).data;
}

/** `POST /opportunities/:id/links` for a Quote Request. */
export function linkCrmQuoteRequest(
  h: BackendServerHandle,
  opportunityId: string,
  quoteRequestId: string,
  cookies: Record<string, string> = CRM_ADMIN,
) {
  return h.app.inject({
    method: 'POST',
    url: `${CRM_API}/opportunities/${opportunityId}/links`,
    cookies,
    payload: { documentKind: 'quote_request', documentId: quoteRequestId },
  });
}

/** `PUT /value-counting-statuses`; returns the raw response for the caller to judge. */
export function setCrmCountingStatuses(
  h: BackendServerHandle,
  counting: { order: string[]; quoteRequest: string[] },
  cookies: Record<string, string> = CRM_ADMIN,
) {
  return h.app.inject({
    method: 'PUT',
    url: `${CRM_API}/value-counting-statuses`,
    cookies,
    payload: counting,
  });
}

/**
 * One Order placed the way a customer places it: a line in the cart, then
 * `POST /api/v1/orders` — the storefront route, with everything placement does
 * behind it. Stock is the caller's to provide.
 */
export async function placeCrmOrder(h: BackendServerHandle): Promise<{ id: string; businessId: string }> {
  const added = await h.app.inject({
    method: 'POST',
    url: '/api/v1/cart/items',
    cookies: CRM_CUSTOMER,
    payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
  });
  if (added.statusCode !== 200) throw new Error(`placeCrmOrder (cart): ${added.statusCode} ${added.body}`);
  const placed = await h.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    cookies: CRM_CUSTOMER,
    payload: {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    },
  });
  if (placed.statusCode !== 201) throw new Error(`placeCrmOrder: ${placed.statusCode} ${placed.body}`);
  return (placed.json() as { data: { id: string; businessId: string } }).data;
}

/**
 * `PUT /api/v1/admin/settings/:code/value` for every Sales Channel — the write
 * the Settings screen makes. Returns the raw response for the caller to judge.
 */
export function writeCrmSetting(h: BackendServerHandle, code: string, value: unknown) {
  return h.app.inject({
    method: 'PUT',
    url: `/api/v1/admin/settings/${code}/value`,
    cookies: CRM_ADMIN,
    payload: { scope: 'all', value },
  });
}

/** {@link writeCrmSetting}, failing the test on a refusal. */
export async function setCrmSetting(h: BackendServerHandle, code: string, value: unknown): Promise<void> {
  const response = await writeCrmSetting(h, code, value);
  if (response.statusCode >= 400) throw new Error(`setCrmSetting ${code}: ${response.statusCode} ${response.body}`);
}

/** Take an Organization back from a Sales Rep: they no longer reach it. */
export async function unassignCrmSalesRep(
  em: EntityManager,
  organizationId: string,
  adminUserId: string,
): Promise<void> {
  await em.nativeDelete(OrganizationSalesRepAssignment, { organizationId, adminUserId });
}

/** One row of `crm_opportunity_value_changes` — what an Opportunity's write changed, with the values (#470). */
export interface CrmValueChangeRow {
  id: string;
  opportunityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/**
 * The value-store row a `crm.opportunity.*` audit entry points at by
 * `valueChangeId` (issue #470), read raw — or `null` when the entry points at
 * none or the row is not there. Since #470 the audit entry names what changed
 * and the values are here.
 */
export async function crmValueChangeOf(
  h: BackendServerHandle,
  entry: { stateBefore?: Record<string, unknown> | null; stateAfter?: Record<string, unknown> | null },
): Promise<CrmValueChangeRow | null> {
  const pointer = entry.stateAfter?.valueChangeId ?? entry.stateBefore?.valueChangeId;
  if (typeof pointer !== 'string') return null;
  const rows = (await h.orm.em
    .getConnection()
    .execute(
      `select "id", "opportunity_id" as "opportunityId", "before", "after" from "crm_opportunity_value_changes" where "id" = ?`,
      [pointer],
    )) as CrmValueChangeRow[];
  return rows[0] ?? null;
}

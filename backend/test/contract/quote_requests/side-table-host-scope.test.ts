import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort, OrganizationDetailsPort } from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runToken, seedCustomer, seedOrganization } from '../../helpers/admin-search-fixtures.js';
import {
  entityExtensionProbe,
  withProbeReads,
  type EntityExtensionProbe,
  type ProbeLoad,
} from '../../helpers/entity-extension-probe.js';
import { QuoteRequestAccountPolicy, QuoteRequestOrgPolicy } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #1980 — a side table is read through its host's scope
 * (`specs/conventions/module-migrations.md` item 4b, `specs/187-side-table-extensions/`
 * research R-6, owner ruling OR-9 of D-294).
 *
 * The subjects are the two side tables `quote_requests` declares in `extends`,
 * read by a loader of the shape the published guide shows — one `em.find` on
 * the side entity by primary key, nothing else:
 *
 *  - `quote_request_account_policies` on `customer_accounts`, an `@OrgScoped`
 *    host. The side entity is `@TransitivelyScoped('CustomerAccount', …)`,
 *    which registers a chain and attaches **no** query filter, so the side
 *    table has no tenant guard of its own: a direct read returns another
 *    organization's row. Through the host's read port it does not, because the
 *    port's own tenant filter decides which ids the loader is handed.
 *  - `quote_request_org_policies` on `organizations`, the tenant root and a
 *    `@GlobalEntity`. The host port answers any organization to any caller and
 *    hands its id to the loader, so on this host the side entity's own
 *    decorator is the guard: `@OrgScoped()` keyed by the primary key answers
 *    nothing across tenants, and a loader that reads without a filter would
 *    answer.
 *
 * Every case documents behaviour that holds today; the file pins it so that
 * the rule the guide states keeps a test, and so that a platform filter on
 * transitive side entities (option B of OR-9) turns the first case red and
 * sends whoever lands it to the guide.
 */

const T = runToken();
const INCLUDE = { include: ['extensions.acme_probe'] as const };

let h: BackendServerHandle;
let organizationA = '';
let organizationB = '';
let accountA = '';
let accountB = '';

/** As an administrator confined to Organization A. */
const asA = <R>(body: () => Promise<R>): Promise<R> =>
  runWithTenantContext(
    resolveTenantContext(
      { kind: 'admin', adminUserId: randomUUID() },
      { allowAll: false, allowedOrganizationIds: [organizationA] },
    ),
    body,
  );
const fork = (): EntityManager => h.orm.em.fork() as EntityManager;

/** The guide's loader shape over the account side table. */
const loadAccountPolicies: ProbeLoad = async (ids, { em }) => {
  const rows = await em.find(QuoteRequestAccountPolicy, { customerAccountId: { $in: [...ids] } });
  return new Map(rows.map((row) => [row.customerAccountId, { marker: `policy:${String(row.priceProposalsAllowed)}` }]));
};

/** The guide's loader shape over the organization side table. */
const loadOrgPolicies: ProbeLoad = async (ids, { em }) => {
  const rows = await em.find(QuoteRequestOrgPolicy, { organizationId: { $in: [...ids] } });
  return new Map(rows.map((row) => [row.organizationId, { marker: `policy:${String(row.priceProposalsAllowed)}` }]));
};

beforeAll(async () => {
  h = await setupBackendServer();
  await withSystemScope('test seed: side-table host scope (#1980)', async () => {
    const em = h.em();
    organizationA = (await seedOrganization(em, { name: `Host Scope A ${T}` })).id;
    organizationB = (await seedOrganization(em, { name: `Host Scope B ${T}` })).id;
    accountA = (await seedCustomer(em, organizationA, { email: `host-scope-a-${T}@example.com` })).id;
    accountB = (await seedCustomer(em, organizationB, { email: `host-scope-b-${T}@example.com` })).id;
    em.persist(em.create(QuoteRequestAccountPolicy, { customerAccountId: accountA, priceProposalsAllowed: true }));
    em.persist(em.create(QuoteRequestAccountPolicy, { customerAccountId: accountB, priceProposalsAllowed: false }));
    em.persist(em.create(QuoteRequestOrgPolicy, { organizationId: organizationA, priceProposalsAllowed: true }));
    em.persist(em.create(QuoteRequestOrgPolicy, { organizationId: organizationB, priceProposalsAllowed: false }));
    await em.flush();
  });
}, 600_000);

afterAll(async () => {
  await teardownBackendServer(h);
});

describe('a side table on an org-scoped host (customer_accounts) has no tenant guard of its own', () => {
  it('a direct em.find on the transitive side entity returns another organization’s row — not the sanctioned path', async () => {
    const rows = await asA(() =>
      fork().find(QuoteRequestAccountPolicy, { customerAccountId: { $in: [accountA, accountB] } }),
    );
    expect(rows.map((row) => row.customerAccountId).sort()).toEqual([accountA, accountB].sort());
  });

  it('the same loader, reached through the host’s read port, answers only the caller’s tenant', async () => {
    const probe: EntityExtensionProbe = entityExtensionProbe(
      'customer_accounts.CustomerAccount',
      'customer_accounts',
      loadAccountPolicies,
    );
    const port = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');

    const many = await withProbeReads(h.container, probe, () => asA(() => port.findByIds([accountA, accountB], INCLUDE)));
    expect(many.map((record) => record.id)).toEqual([accountA]);
    expect(many[0]?.extensions).toEqual({ acme_probe: { marker: 'policy:true' } });

    const foreign = await withProbeReads(h.container, probe, () => asA(() => port.findById(accountB, INCLUDE)));
    expect(foreign).toBeNull();

    // The loader was never handed the foreign id.
    expect(probe.calls).toEqual([[accountA]]);
  });
});

describe('a side table on the tenant root (organizations) is guarded by its own decorator', () => {
  it('the host port hands the loader any organization’s id: the host scope is global', async () => {
    // The probe's default loader reads without a tenant filter, as a
    // `@GlobalEntity()` side entity would.
    const probe = entityExtensionProbe('organizations.Organization', 'organizations');
    const port = h.container.resolve<OrganizationDetailsPort>('organizationDetailsPort');
    const record = await withProbeReads(h.container, probe, () => asA(() => port.findById(organizationB, INCLUDE)));
    expect(record?.id).toBe(organizationB);
    expect(record?.extensions).toEqual({ acme_probe: { marker: `probe:${organizationB}` } });
    expect(probe.calls).toEqual([[organizationB]]);
  });

  it('an @OrgScoped side entity keyed by the primary key answers nothing across tenants', async () => {
    const probe = entityExtensionProbe('organizations.Organization', 'organizations', loadOrgPolicies);
    const port = h.container.resolve<OrganizationDetailsPort>('organizationDetailsPort');
    const records = await withProbeReads(h.container, probe, () =>
      asA(() => port.findByIds([organizationA, organizationB], INCLUDE)),
    );
    const byId = new Map(records.map((record) => [record.id, record.extensions]));
    expect(byId.get(organizationA)).toEqual({ acme_probe: { marker: 'policy:true' } });
    expect(byId.get(organizationB)).toEqual({ acme_probe: null });
    expect(probe.calls).toHaveLength(1);
    expect([...probe.calls[0]!].sort()).toEqual([organizationA, organizationB].sort());
  });
});

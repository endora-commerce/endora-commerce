import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUOTE_REQUEST_DOCUMENT_TYPE, aggregateCommandSourceSchema, type QuoteRequestCommandPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry, type ModuleContext } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues, type AuditSentinel } from '@endora-commerce/test-kit/audit';
import { cliCommands } from '@endora-commerce/mod-quote-requests';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { insertOrganizationPair, mergeSql } from '../../helpers/organization-merge-conformance.js';
import { makeOrganization } from '../related_payers/fixtures.js';
import { QUOTE_REQUEST_AUDIT_KEYS } from '../../../../packages/modules/quote_requests/src/backend/services/quote-request-audit-state.js';
import { makeQuoteRequestMergeReassignCommand } from '../../../../packages/modules/quote_requests/src/backend/commands/quote-request-merge-reassign.command.js';

/**
 * The audit-state rule for `quote_requests` (`specs/conventions/audit-state.md` §6, D-288,
 * issue #470). A Quote Request is tenant-scoped, and the platform audit log is one global table
 * read under `audit_log:read` without Organization reach, so every entry a Quote Request Command
 * writes carries **names and structure** — ids, codes, booleans, counts, dates and the names of
 * what changed — and never the request's notes, line notes, descriptions, prices, reasons,
 * custom-field values, its share validity in days, or its Organization and customer account.
 *
 * `quote_request.change_parties` and `.fill_parties` record the payer by id — another record —
 * the version and `changedFields`; the quote's own branch and contact are named there, never
 * recorded (§2). The payer preset of the test Organization is that Organization, so their
 * entries are held to every sentinel but its id, and to the absence of both anchor keys.
 *
 * Every Command is run here against the database, through the routes, `quoteRequestCommandPort`,
 * the module's CLI or the composed Command Bus, with the values it could record seeded as
 * sentinels: the entries it wrote are handed to `expectNoAuditValues`, and their top-level keys
 * to `QUOTE_REQUEST_AUDIT_KEYS`. The last test checks that every action of `EXPECTED_ACTIONS`
 * was seen. `quote_request.send_document`, `.custom_fields.carry`, `.convert_to_order` and
 * `.prepare_customer_basket` are held to the same rule through the real Command Bus in the
 * module's `quote-request-audit-sentinels.test.ts`.
 */

const EXPECTED_ACTIONS = [
  'quote_request.create',
  'quote_request.patch_draft',
  'quote_request.modify',
  'quote_request.respond_to_revision',
  'quote_request.resubmit',
  'quote_request.approve',
  'quote_request.create_on_behalf',
  'quote_request.custom_fields.update',
  'quote_request.set_document_template',
  'quote_request.assign',
  'quote_request.change_parties',
  'quote_request.share',
  'quote_request.cancel',
  'quote_request.complete_line_variant',
  'quote_request.fill_parties',
  'quote_request_policy.organization.set',
  'quote_request_policy.customer_account.set',
  'quote_request.merge_reassign',
] as const;

/** Free text, personal data and custom-field values an entry must never carry. */
const S = {
  headerNote: 'S470-HEADER-NOTE',
  headerNoteEdit: 'S470-HEADER-EDIT',
  lineNote: 'S470-LINE-NOTE',
  adminLineNote: 'S470-ADMIN-LINE-NOTE',
  description: 'S470-DESC',
  rejectReason: 'S470-REJECT-REASON',
  approveNote: 'S470-APPROVE-NOTE',
  cancelReason: 'S470-CANCEL-REASON',
  customField: 'S470-CF',
  templateName: 'S470-TEMPLATE',
  contactEmail: 's470-contact@example.test',
  mergeNote: 'S470-MERGE-NOTE',
} as const;
/** The buyer's desired price and the agreed price. */
const DESIRED = 4704.47;
const AGREED = 4707.47;
/** The share validity in days: named in `changedFields`, never recorded as a number. */
const VALIDITY = 347;

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const QR = '/api/v1/admin/quote-requests';

type Entry = Pick<AuditLogEntry, 'action' | 'objectType' | 'objectId' | 'stateBefore' | 'stateAfter' | 'callerSource'>;

const topLevelKeys = (entries: readonly Entry[]): string[] =>
  [...new Set(entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]))].sort();

/** Every number at any depth of the entries' states. */
function numbersOf(entries: readonly Entry[]): number[] {
  const out: number[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'number') out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk);
  };
  for (const entry of entries) {
    walk(entry.stateBefore);
    walk(entry.stateAfter);
  }
  return out;
}

describe('quote_requests — the audit log carries names, never values (D-288, #470)', () => {
  let h: BackendServerHandle;
  const seen = new Set<string>();
  /** Every sentinel, the request's tenant anchor included. */
  const sentinels: AuditSentinel[] = [...Object.values(S), DESIRED, AGREED, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID];
  /** The party writes name the payer, here the test Organization itself; every other sentinel applies. */
  const partySentinels: AuditSentinel[] = [...Object.values(S), DESIRED, AGREED, TEST_CUSTOMER_ID];

  /** Neither side of any entry carries the quote's own Organization or customer account (§2). */
  function expectNoAnchorKeys(entries: readonly Entry[]): void {
    for (const entry of entries) {
      for (const state of [entry.stateBefore, entry.stateAfter]) {
        expect(state ?? {}, entry.action).not.toHaveProperty('organizationId');
        expect(state ?? {}, entry.action).not.toHaveProperty('customerAccountId');
      }
    }
  }

  const ok = async <R extends { statusCode: number; body: string }>(run: Promise<R>): Promise<R> => {
    const res = await run;
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res;
  };
  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;
  const sql = <T>(query: string, params: unknown[] = []) => h.em().fork().getConnection().execute<T[]>(query, params);

  /** The entries written about `objectId`, oldest first; every action is marked seen. */
  async function entriesOf(objectId: string, where: Record<string, unknown> = {}): Promise<Entry[]> {
    const rows = await h.em().fork().find(AuditLogEntry, { objectId, ...where }, { orderBy: { actedAt: 'asc' } });
    for (const row of rows) seen.add(row.action);
    return rows;
  }

  function only(entries: readonly Entry[], action: string): Entry {
    const found = entries.filter((e) => e.action === action);
    expect(found, action).toHaveLength(1);
    return found[0]!;
  }

  function expectClean(entries: readonly Entry[], extra: readonly AuditSentinel[] = []): void {
    expectNoAuditValues(entries, [...sentinels, ...extra]);
    expect(entries.length, 'no audit entry to classify').toBeGreaterThan(0);
    expect(topLevelKeys(entries).filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
    expect(numbersOf(entries)).not.toContain(VALIDITY);
    expectNoAnchorKeys(entries);
  }

  async function account(organizationId: string, email = `470-${randomUUID().slice(0, 8)}@audit-state.example`): Promise<string> {
    const em = h.em().fork();
    const created = em.create(CustomerAccount, {
      organizationId,
      email,
      passwordHash: 'x',
      firstName: '470',
      lastName: 'sentinel',
    });
    await em.persist(created).flush();
    return created.id;
  }

  /** The buyer raises a request with a header note, a line note and a desired price. */
  async function raised(): Promise<{ id: string; version: number; currentRevisionNumber: number }> {
    return dataOf(
      await ok(
        h.app.inject({
          method: 'POST',
          url: '/api/v1/quote-requests',
          cookies: CUSTOMER,
          payload: {
            headerNote: S.headerNote,
            items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, desiredUnitPrice: DESIRED, lineNote: S.lineNote }],
          },
        }),
      ),
    );
  }

  /** The operator prices it, with a line note of their own. */
  async function priced(rfq: { id: string; version: number }): Promise<{ id: string; version: number; currentRevisionNumber: number }> {
    return dataOf(
      await ok(
        h.app.inject({
          method: 'PATCH',
          url: `${QR}/${rfq.id}`,
          cookies: ADMIN,
          headers: { 'if-match': `"${rfq.version}"` },
          payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: AGREED, lineNote: S.adminLineNote }] },
        }),
      ),
    );
  }

  /** The operator's quote for the test customer, with a description and a share validity. */
  async function onBehalf(extra: Record<string, unknown> = {}): Promise<{ id: string; version: number }> {
    return dataOf(
      await ok(
        h.app.inject({
          method: 'POST',
          url: QR,
          cookies: ADMIN,
          payload: {
            organizationId: TEST_ORGANIZATION_ID,
            customerAccountId: TEST_CUSTOMER_ID,
            headerNote: S.headerNote,
            items: [
              { productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: AGREED, lineNote: S.lineNote, lineDescription: S.description },
            ],
            ...extra,
          },
        }),
      ),
    );
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 5 * 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('the buyer raises, edits, declines and resubmits; the operator prices — names only', async () => {
    const rfq = await raised();
    await ok(
      h.app.inject({
        method: 'PATCH',
        url: `/api/v1/quote-requests/${rfq.id}`,
        cookies: CUSTOMER,
        headers: { 'if-match': `"${rfq.version}"` },
        payload: { headerNote: S.headerNoteEdit },
      }),
    );
    const offer = await priced(dataOf(await ok(h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${rfq.id}`, cookies: CUSTOMER }))));
    await ok(
      h.app.inject({
        method: 'POST',
        url: `/api/v1/quote-requests/${rfq.id}/reject-revision`,
        cookies: CUSTOMER,
        payload: { expectedRevisionNumber: offer.currentRevisionNumber, reason: S.rejectReason },
      }),
    );
    const again = dataOf<{ id: string }>(
      await ok(h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${rfq.id}/resubmit`, cookies: CUSTOMER, payload: {} })),
    );

    const entries = await entriesOf(rfq.id);
    const resubmitted = await entriesOf(again.id);
    expectClean([...entries, ...resubmitted]);
    expect(only(entries, 'quote_request.create').stateAfter).toMatchObject({ status: 'Pending', itemCount: 1 });
    expect(only(entries, 'quote_request.patch_draft').stateAfter).toEqual({ currentRevisionNumber: rfq.currentRevisionNumber + 1 });
    expect(only(entries, 'quote_request.modify').stateAfter).toMatchObject({ status: 'Pending' });
    expect(only(entries, 'quote_request.respond_to_revision').stateAfter).toMatchObject({ decision: 'reject', status: 'Canceled' });
    expect(only(resubmitted, 'quote_request.resubmit').stateAfter).toMatchObject({ status: 'Pending', itemCount: 1 });
  });

  it('the operator approves a priced request with a note — the status, never the note', async () => {
    const rfq = await priced(await raised());
    await ok(
      h.app.inject({
        method: 'POST',
        url: `${QR}/${rfq.id}/approve`,
        cookies: ADMIN,
        headers: { 'if-match': `"${rfq.version}"` },
        payload: { note: S.approveNote },
      }),
    );
    const entries = await entriesOf(rfq.id);
    expectClean(entries);
    expect(only(entries, 'quote_request.approve')).toMatchObject({ stateBefore: { status: 'Pending' }, stateAfter: { status: 'Approved' } });
  });

  it('the operator’s quote — created, given a field and a template, assigned, handed over, shared and cancelled', async () => {
    const port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
    const contact = await account(TEST_ORGANIZATION_ID, S.contactEmail);
    const quote = await onBehalf({ expiresInDays: VALIDITY });

    await withSystemScope('470: an integration sets a custom field', () =>
      port.setCustomFieldValues(quote.id, async (bag) => ({ ...bag, qr_risk: S.customField }), { source: 'erp' }),
    );
    const templateId = dataOf<{ id: string }>(
      await ok(
        h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/document-templates',
          cookies: ADMIN,
          payload: { documentType: QUOTE_REQUEST_DOCUMENT_TYPE, name: S.templateName, salesChannelId: null, source: { kind: 'built_in' }, setDefault: false },
        }),
      ),
    ).id;
    await ok(h.app.inject({ method: 'PUT', url: `${QR}/${quote.id}/document-template`, cookies: ADMIN, payload: { documentTemplateId: templateId } }));
    await ok(h.app.inject({ method: 'POST', url: `${QR}/${quote.id}/assign`, cookies: ADMIN, payload: { adminUserId: TEST_ADMIN_ID } }));
    await ok(h.app.inject({ method: 'PATCH', url: `${QR}/${quote.id}/parties`, cookies: ADMIN, payload: { customerAccountId: contact } }));
    await ok(h.app.inject({ method: 'POST', url: `${QR}/${quote.id}/share`, cookies: ADMIN }));
    await ok(h.app.inject({ method: 'POST', url: `${QR}/${quote.id}/cancel`, cookies: ADMIN, payload: { reason: S.cancelReason } }));

    const entries = await entriesOf(quote.id);
    const parties = entries.filter((e) => e.action === 'quote_request.change_parties');
    const rest = entries.filter((e) => e.action !== 'quote_request.change_parties');
    expectClean(rest);
    // §2: the contact change is named; neither the old nor the new contact is recorded.
    expectNoAuditValues(parties, [...partySentinels, contact]);
    expect(topLevelKeys(parties).filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
    expectNoAnchorKeys(entries);

    const created = only(entries, 'quote_request.create_on_behalf').stateAfter!;
    expect(created).toMatchObject({ status: 'Created from admin', itemCount: 1, sharedWithCustomer: false, changedFields: ['shareValidityDays'] });
    expect(created).not.toHaveProperty('shareValidityDays');
    expect(only(entries, 'quote_request.custom_fields.update').stateAfter).toEqual({ changedCustomFields: ['qr_risk'] });
    expect(only(entries, 'quote_request.custom_fields.update').callerSource).toBe('erp');
    expect(only(entries, 'quote_request.set_document_template').stateAfter).toEqual({ documentTemplateId: templateId });
    expect(only(entries, 'quote_request.assign').stateAfter).toEqual({ assignedAdminUserId: TEST_ADMIN_ID });
    expect(only(entries, 'quote_request.change_parties').stateAfter).toMatchObject({ changedFields: ['customerAccountId'] });
    const shared = only(entries, 'quote_request.share');
    expect(shared.stateBefore).toMatchObject({ sharedWithCustomer: false });
    expect(shared.stateAfter).toMatchObject({ sharedWithCustomer: true });
    expect(typeof (shared.stateAfter as { expiresAt?: unknown }).expiresAt).toBe('string');
    expect(only(entries, 'quote_request.cancel').stateAfter).toEqual({ status: 'Canceled', hasReason: true });
    // Every recorded caller code is a code (`aggregateCommandSourceSchema`), never free text, and it
    // is the entry's own column: no state carries a `source` (issue #2672).
    for (const entry of entries) {
      const source = entry.callerSource;
      if (source !== null && source !== undefined) {
        expect(aggregateCommandSourceSchema.safeParse(source).success, String(source)).toBe(true);
      }
      expect(entry.stateAfter ?? {}, entry.action).not.toHaveProperty('source');
    }

    await ok(h.app.inject({ method: 'PUT', url: `${QR}/${quote.id}/document-template`, cookies: ADMIN, payload: { documentTemplateId: null } }));
    await sql(`delete from "document_templates" where "id" = ?`, [templateId]);
  });

  it('the payer fill — the payer by id and the name of what it filled', async () => {
    const quote = await onBehalf();
    await sql(`update "quote_requests" set "payer_organization_id" = null where "id" = ?`, [quote.id]);
    const ctx = { module: { id: 'quote_requests' }, cradle: () => h.container.cradle } as unknown as ModuleContext;
    const fill = cliCommands.find((c) => c.name === 'parties-fill')!;
    const lines: string[] = [];
    expect(await fill.run({ ctx, argv: ['--apply'], out: (l) => lines.push(l), err: (l) => lines.push(l) }), lines.join('\n')).toBe(0);

    const entries = (await entriesOf(quote.id)).filter((e) => e.action === 'quote_request.fill_parties');
    expectNoAuditValues(entries, partySentinels);
    expect(topLevelKeys(entries).filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
    expectNoAnchorKeys(entries);
    expect(only(entries, 'quote_request.fill_parties').stateAfter).toMatchObject({
      payerOrganizationId: TEST_ORGANIZATION_ID,
      changedFields: ['payerOrganizationId'],
    });
  });

  it('the negotiation policies — a boolean and a code, never the Organization or the account', async () => {
    const organizationId = await makeOrganization(h.em().fork(), '470 policy');
    const customerAccountId = await account(organizationId);
    await ok(
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/organizations/${organizationId}/quote-price-negotiation`,
        cookies: ADMIN,
        payload: { priceProposalsAllowed: false },
      }),
    );
    await ok(
      h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/customers/${customerAccountId}/quote-price-negotiation`,
        cookies: ADMIN,
        payload: { override: 'allowed' },
      }),
    );
    const entries = [...(await entriesOf(organizationId)), ...(await entriesOf(customerAccountId))].filter((e) =>
      e.action.startsWith('quote_request_policy.'),
    );
    expectClean(entries, [organizationId, customerAccountId]);
    expect(only(entries, 'quote_request_policy.organization.set').stateAfter).toEqual({ priceProposalsAllowed: false });
    expect(only(entries, 'quote_request_policy.customer_account.set').stateAfter).toEqual({ override: 'allowed' });
  });

  it('the operator sets the variant of a line — the ids, never the product’s name (#3558)', async () => {
    const productId = randomUUID();
    const variantId = randomUUID();
    const quote = await onBehalf();
    await sql(
      `insert into "products" ("id", "sku", "slug", "name", "type", "status", "created_at", "updated_at")
       values (?, ?, ?, ?::jsonb, 'configurable', 'active', now(), now())`,
      [productId, `S470-${productId.slice(0, 8)}`, `s470-${productId.slice(0, 8)}`, JSON.stringify({ 'en-US': 'S470-PRODUCT-NAME' })],
    );
    await sql(
      `insert into "product_variants" ("id", "parent_product_id", "sku", "created_at", "updated_at") values (?, ?, ?, now(), now())`,
      [variantId, productId, `S470-V-${productId.slice(0, 8)}`],
    );
    // A line stored before the rule: its product was simple then.
    const [line] = await sql<{ id: string }>(
      `update "quote_request_items" set "product_id" = ?, "variant_id" = null, "product_name" = 'S470-PRODUCT-NAME' where "quote_request_id" = ? returning "id"`,
      [productId, quote.id],
    );
    try {
      await ok(
        h.app.inject({
          method: 'PUT',
          url: `${QR}/${quote.id}/items/${line!.id}/variant`,
          cookies: ADMIN,
          headers: { 'if-match': `"${quote.version}"` },
          payload: { variantId },
        }),
      );
      const entries = await entriesOf(quote.id, { action: 'quote_request.complete_line_variant' });
      expectClean(entries, ['S470-PRODUCT-NAME']);
      expect(only(entries, 'quote_request.complete_line_variant').stateAfter).toMatchObject({ itemId: line!.id, productId, variantId });
    } finally {
      await sql(`delete from "product_variants" where "id" = ?`, [variantId]);
      await sql(`delete from "products" where "id" = ?`, [productId]);
    }
  });

  it('an Organization merge — the merge, the other Organization and the requests moved, by id', async () => {
    const { survivorId, loserId } = await insertOrganizationPair(h);
    const quoteId = randomUUID();
    const [channel] = await sql<{ id: string; default_currency: string }>(
      `select "id", "default_currency" from "sales_channels" order by "created_at" limit 1`,
    );
    await mergeSql(
      h,
      `insert into "quote_requests" ("id","business_id","organization_id","customer_account_id","status","submitted_at","sales_channel_id","currency","header_note","custom_field_values","created_at","updated_at")
       values (?, ?, ?, ?, 'Pending', now(), ?, ?, ?, ?::jsonb, now(), now())`,
      [quoteId, `QR-470-${quoteId.slice(0, 8)}`, loserId, randomUUID(), channel!.id, channel!.default_currency, S.mergeNote, JSON.stringify({ qr_risk: S.customField })],
    );
    const mergeId = randomUUID();
    const commandBus = h.container.resolve<CommandBus>('commandBus');
    await withSystemScope('470: an Organization merge step', () =>
      commandBus.run(
        makeQuoteRequestMergeReassignCommand('records', { mergeId, hostType: 'organization', survivorId, loserId, hostContext: {}, batchSize: 50 }),
      ),
    );
    const entries = (await entriesOf(survivorId)).filter((e) => e.action === 'quote_request.merge_reassign');
    expectClean(entries);
    expect(only(entries, 'quote_request.merge_reassign').stateAfter).toEqual({ mergeId, loserId, moved: 1, ids: [quoteId] });
  });

  it('saw every action quote_requests records', () => {
    expect([...EXPECTED_ACTIONS].filter((action) => !seen.has(action))).toEqual([]);
  });
});

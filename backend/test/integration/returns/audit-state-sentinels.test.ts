import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { expectNoAuditValues, type AuditSentinel } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { useTemporaryAssetStore } from '../../helpers/crm-attachment-upload.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { expectComposedOrganizationParticipant, mergeSql, seedRows } from '../../helpers/organization-merge-conformance.js';
import { Order, OrderItem, Organization } from '../../helpers/package-entities.js';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import {
  RETURN_CASE_AUDIT_KEYS,
  RETURNS_AUDIT_KEYS,
  RETURNS_CONFIGURATION_AUDIT_KEYS,
} from '../../../../packages/modules/returns/src/backend/services/return-audit-state.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import {
  runReturnsHousekeepingJob,
  type ReturnsHousekeepingJobDeps,
} from '../../../../packages/modules/returns/src/backend/workers/returns-housekeeping-worker.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SMALL_PDF, allowOffPlatform, complaintReasonId, file, noOrderBody, upload } from './off-platform-fixtures.js';
import { allowGuests, fileGuestCase, trackComment, trackUpload } from './guest-fixtures.js';
import { makeMember, makeOrganization, orderPlacedBy, releaseMembers, submitCase, type ReturnsFixtureMember } from './organization-fixtures.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * The audit-state rule for `returns` (`specs/conventions/audit-state.md` §6, D-288,
 * issue #470). A return case is `@OrgScoped`, and the platform audit log is one global
 * table read under `audit_log:read` without Organization reach, so every entry written
 * about a case or a row of one carries **names and structure** — ids, codes, booleans,
 * counts, dates — and never the case's contact, address, comments, file names, notes,
 * reasons, amounts, or its Organization and customer account.
 *
 * Every audited `returns` write is run here against the database, through the routes,
 * the real Command Bus and the real audit port, with each value it could record seeded
 * as a sentinel: the entries it wrote are handed to `expectNoAuditValues`, and their
 * top-level keys to `RETURN_CASE_AUDIT_KEYS` (or, for the platform-global workflow
 * configuration, `RETURNS_CONFIGURATION_AUDIT_KEYS`). The last test checks that every
 * action of `EXPECTED_ACTIONS` was seen.
 *
 * `audit.test.ts` holds the dedicated `return_case.select_delivery_method` case (#470);
 * here it is one step of an order case's flow.
 */

/** Every action `returns` records an audit entry under. */
const EXPECTED_ACTIONS = [
  // About a case, or a row of one.
  'return_case.create',
  'return.status_changed',
  'return.settled',
  'return.settlement_decided',
  'return_case.attachment.add',
  'return_case.select_delivery_method',
  'return_shipment.create',
  'return_shipment.receive',
  'return_case.alternative_consent.record',
  'return_case.alternative_consent.revoke',
  'return_case.delivery_refused.set',
  'return_case.erase_personal_data',
  'return_case.guest_data.erase',
  'return_case.tracking_link.reissue',
  'return_case.comment.add_by_guest',
  'return_case.merge_reassign',
  'return_case.debit_note.record',
  'return_case.refund_payout.record',
  'return_case.withdrawal_received_at.set',
  'return_case.reimbursement_exclusion.set',
  'return_case.consumer_withdrawal.classify',
  'return_case.withdrawal_acknowledgement.send',
  // The platform-global workflow configuration.
  'return_case_clause.create',
  'return_case_clause.update',
  'return_case_clause.delete',
  'return_status.create',
  'return_status.update',
  'return_status.delete',
  'return_status.replace_transitions',
  'return_reason.create',
  'return_reason.update',
  'return_reason.delete',
  'return_delivery_method.create',
  'return_delivery_method.update',
  'return_delivery_method.delete',
] as const;

/** Sentinels: free text, personal data and amounts a case's entry must never carry. */
const S = {
  product: 'S470-PRODUCT',
  model: 'S470-MODEL',
  description: 'S470-DESCRIPTION',
  serial: 'S470-SERIAL',
  proofNumber: 'S470-PROOF-NUMBER',
  contactName: 'S470-CONTACT-NAME',
  contactEmail: 's470-contact@example.test',
  contactPhone: '+48 470 470 470',
  street: 'S470-STREET',
  city: 'S470-CITY',
  comment: 'S470-COMMENT',
  fileName: 'S470-FILE.pdf',
  proofFileName: 'S470-PROOF-FILE.pdf',
  transitionReason: 'S470-TRANSITION-REASON',
  rejectReason: 'S470-REJECT-REASON',
  settlementNote: 'S470-SETTLEMENT-NOTE',
  consentNote: 'S470-CONSENT-NOTE',
  shipmentReference: 'S470-SHIPMENT-REF',
  guestName: 'S470-GUEST-NAME',
  guestStreet: 'S470-GUEST-STREET',
  guestComment: 'S470-GUEST-COMMENT',
  guestFileName: 'S470-GUEST-FILE.pdf',
  mergeNote: 'S470-MERGE-NOTE',
  mergeFileName: 'S470-MERGE-FILE.pdf',
  damagesReason: 'S470-REASON-DAMAGES',
  feeReason: 'S470-REASON-FEE',
} as const;
/** The order line's price and the refund approved for it. */
const LINE_AMOUNT = 4704.47;
/** A return delivery method's cost: the configuration records it, a case's entry never does. */
const RETURN_COST = 47047.47;
/** Issue #2787 (PR 3) — what the operator withheld on a line: the case stores it, its entry never does. */
const WITHHELD = 470470.47;

type Entry = Pick<AuditLogEntry, 'action' | 'objectType' | 'objectId' | 'stateBefore' | 'stateAfter'>;

const topLevelKeys = (entries: readonly Entry[]): string[] =>
  [...new Set(entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]))].sort();

/** The actions of these entries, sorted: entries one transaction writes share a timestamp. */
const actionsOf = (entries: readonly Entry[]): string[] => entries.map((e) => e.action).sort();

/** The one entry of `action` among these. */
function only(entries: readonly Entry[], action: string): Entry {
  const found = entries.filter((e) => e.action === action);
  expect(found, action).toHaveLength(1);
  return found[0]!;
}

/** The local stand-in for `expectClassifiedKeys`: every top-level key is on `allowed`. */
function expectClassifiedKeys(entries: readonly Entry[], allowed: ReadonlySet<string>): void {
  expect(entries.length, 'no audit entry to classify').toBeGreaterThan(0);
  expect(topLevelKeys(entries).filter((key) => !allowed.has(key))).toEqual([]);
}

describe('returns — the audit log carries names, never values (D-288, #470)', () => {
  let h: BackendServerHandle;
  const undo: Array<() => Promise<void>> = [];
  const seen = new Set<string>();
  let complaintReason: string;
  let caseSentinels: AuditSentinel[];

  const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const ok = async <R extends { statusCode: number; body: string }>(run: Promise<R>): Promise<R> => {
    const res = await run;
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res;
  };
  const dataOf = <T>(res: { json: () => unknown }): T => (res.json() as { data: T }).data;

  /** The entries written about these objects, oldest first; every action is marked seen. */
  async function entriesOf(objectIds: readonly string[], where: Record<string, unknown> = {}): Promise<Entry[]> {
    const rows = await h.em().fork().find(
      AuditLogEntry,
      { objectId: { $in: [...objectIds] }, ...where },
      { orderBy: { actedAt: 'asc' } },
    );
    for (const row of rows) seen.add(row.action);
    return rows;
  }

  function expectCaseEntriesClean(entries: readonly Entry[], extra: readonly AuditSentinel[] = []): void {
    expectNoAuditValues(entries, [...caseSentinels, ...extra]);
    expectClassifiedKeys(entries, RETURN_CASE_AUDIT_KEYS);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    undo.push((await useTemporaryAssetStore(h)).undo);
    undo.push(await allowOffPlatform(h));
    undo.push(await allowGuests(h));
    complaintReason = await complaintReasonId(h.em());
    caseSentinels = [...Object.values(S), LINE_AMOUNT, RETURN_COST, WITHHELD, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID];
  }, 5 * 60_000);

  afterAll(async () => {
    for (const step of undo.reverse()) await step();
    await resetReturnGraph(h.em());
    releaseMembers();
    await teardownBackendServer(h);
  });

  it('an order case — filed, rejected or moved, given a method, a file and shipments, then refunded', async () => {
    // A line whose price, and so the refund approved for it, is a sentinel.
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { lines: [{ quantity: 1, name: S.product }] });
    const em = h.em().fork();
    await em.nativeUpdate(OrderItem, { id: itemIds[0]! }, { unitPrice: LINE_AMOUNT.toFixed(2), lineTotal: LINE_AMOUNT.toFixed(2) });
    await em.nativeUpdate(Order, { id: orderId }, { subtotal: LINE_AMOUNT.toFixed(2), total: LINE_AMOUNT.toFixed(2) });
    const reasonId = await anyReasonId(h.em());
    const filed = await ok(
      h.app.inject({
        method: 'POST',
        url: '/api/v1/returns',
        cookies: CUSTOMER_COOKIE,
        payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }] },
      }),
    );
    const { id: caseId, items } = dataOf<{ id: string; items: Array<{ id: string }> }>(filed);

    // A second case of another order, rejected with a reason.
    const other = await seedReturnableOrder(h.em());
    const rejectedId = dataOf<{ id: string }>(
      await ok(
        h.app.inject({
          method: 'POST',
          url: '/api/v1/returns',
          cookies: CUSTOMER_COOKIE,
          payload: { orderId: other.orderId, kind: 'return', lines: [{ orderItemId: other.itemIds[0], quantity: 1, reasonId }] },
        }),
      ),
    ).id;
    await ok(admin('POST', `/api/v1/admin/returns/${rejectedId}/reject`, { reason: S.rejectReason }));

    // return.status_changed with a reason; the case goes on to `received` through its shipment.
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'authorized', reason: S.transitionReason }));

    // return_case.select_delivery_method — a method whose cost is a sentinel.
    const methodId = dataOf<{ id: string }>(
      await ok(admin('POST', '/api/v1/admin/returns/delivery-methods', { deliveryMethodId: randomUUID(), returnCost: RETURN_COST, currency: 'PLN' })),
    ).id;
    await ok(
      h.app.inject({
        method: 'POST',
        url: `/api/v1/returns/${caseId}/select-delivery-method`,
        cookies: CUSTOMER_COOKIE,
        payload: { returnDeliveryMethodId: methodId },
      }),
    );
    await ok(admin('PATCH', `/api/v1/admin/returns/delivery-methods/${methodId}`, { isActive: false }));

    // return_case.attachment.add — a file named with a sentinel.
    await ok(upload(h, { type: 'other', filename: S.fileName, mime: 'application/pdf', value: SMALL_PDF }, { caseId, returnCaseItemId: items[0]!.id }));

    // return_shipment.create / .receive.
    const shipmentId = dataOf<{ id: string }>(
      await ok(admin('POST', `/api/v1/admin/returns/${caseId}/shipments`, { direction: 'inbound', externalReference: S.shipmentReference })),
    ).id;
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/shipments/${shipmentId}/receive`));

    // return.settled — a refund of the sentinel amount.
    await ok(
      admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: items[0]!.id, approvedRefundAmount: LINE_AMOUNT }],
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        createCorrectiveInvoice: true,
      }),
    );

    const entries = await entriesOf([caseId, rejectedId, shipmentId]);
    expect(new Set(entries.map((e) => e.action))).toEqual(
      new Set([
        'return_case.create',
        'return.status_changed',
        'return_case.select_delivery_method',
        'return_case.attachment.add',
        'return_shipment.create',
        'return_shipment.receive',
        'return.settlement_decided',
        'return.settled',
      ]),
    );
    expectCaseEntriesClean(entries);

    const of = (action: string, objectId = caseId) => entries.filter((e) => e.action === action && e.objectId === objectId);
    expect(of('return.status_changed', rejectedId).map((e) => e.stateAfter)).toContainEqual({ statusCode: 'rejected', hasReason: true });
    expect(of('return.status_changed').map((e) => e.stateAfter)).toContainEqual({ statusCode: 'authorized', hasReason: true });
    expect(of('return.status_changed').map((e) => e.stateAfter)).toContainEqual({ statusCode: 'received', hasReason: false });
    const [selected] = of('return_case.select_delivery_method');
    expect(selected!.stateAfter).not.toHaveProperty('appliedReturnCost');
    expect(selected!.stateAfter).toMatchObject({ returnDeliveryMethodId: methodId });
    expect(of('return_case.attachment.add')[0]!.stateAfter).toEqual({ attachmentId: expect.any(String), type: 'other' });
    expect(of('return_shipment.create', shipmentId)[0]!.stateAfter).toEqual({ returnCaseId: caseId, direction: 'inbound' });
    expect(of('return.settled')[0]!.stateAfter).toMatchObject({ resolutionType: 'refund', currency: 'PLN' });
  });

  // Issue #2787 (PR 3) — the deduction a settlement stores: the entry names its
  // kind by line, never the amount withheld or the operator's reason.
  it('a return withholding damages and a fee — the kind by line, never the amount or the reason', async () => {
    const lineAmount = (WITHHELD + 100).toFixed(2);
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      lines: [
        { quantity: 1, name: S.product },
        { quantity: 1, name: S.product },
      ],
    });
    const em = h.em().fork();
    for (const id of itemIds) await em.nativeUpdate(OrderItem, { id }, { unitPrice: lineAmount, lineTotal: lineAmount });
    const orderTotal = (2 * (WITHHELD + 100)).toFixed(2);
    await em.nativeUpdate(Order, { id: orderId }, { subtotal: orderTotal, total: orderTotal });
    const reasonId = await anyReasonId(h.em());
    const filed = await ok(
      h.app.inject({
        method: 'POST',
        url: '/api/v1/returns',
        cookies: CUSTOMER_COOKIE,
        payload: { orderId, kind: 'return', lines: itemIds.map((orderItemId) => ({ orderItemId, quantity: 1, reasonId })) },
      }),
    );
    const { id: caseId, items } = dataOf<{ id: string; items: Array<{ id: string; orderItemId: string }> }>(filed);
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/authorize`));
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'received' }));
    // Settled while `invoices` is off: the note is `unavailable`, and the operator
    // issues it once `invoices` is back (`return_case.debit_note.record`). The
    // note's seller is configured, so the note can be issued at all.
    await setSellerSettings(h);
    await withModuleOff('invoices', 'deactivated', async () => {
      await ok(
        admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
          resolutionType: 'refund',
          refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
          createCorrectiveInvoice: false,
          lines: [
            { returnCaseItemId: items[0]!.id, approvedRefundAmount: 100, deductionKind: 'damages', deductionReason: S.damagesReason },
            { returnCaseItemId: items[1]!.id, approvedRefundAmount: 100, deductionKind: 'fee', deductionReason: S.feeReason },
          ],
        }),
      );
    });
    const issued = dataOf<{ outcome: string; id: string; number: string }>(await ok(admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`)));
    expect(issued.outcome).toBe('issued');
    await ok(admin('PUT', `/api/v1/admin/returns/${caseId}/refund-payout`, { paidOut: true }));

    const entries = await entriesOf([caseId]);
    expectCaseEntriesClean(entries, [lineAmount]);
    const settled = only(entries, 'return.settled').stateAfter as { deductions: unknown[]; debitNote: unknown };
    expect(settled.deductions).toHaveLength(2);
    expect(settled.deductions).toEqual(
      expect.arrayContaining([
        { itemId: items[0]!.id, kind: 'damages' },
        { itemId: items[1]!.id, kind: 'fee' },
      ]),
    );
    expect(settled.debitNote).toBe('unavailable');
    expect(only(entries, 'return_case.debit_note.record').stateAfter).toEqual({ debitNote: 'issued', debitNoteId: issued.id });
  });

  it('a case without a platform order — its contact, lines, comment and proof, settled outside with a note', async () => {
    const proof = dataOf<{ uploadId: string }>(
      await ok(upload(h, { type: 'proof_of_purchase', filename: S.proofFileName, mime: 'application/pdf', value: SMALL_PDF })),
    ).uploadId;
    const filed = await ok(
      file(
        h,
        noOrderBody(complaintReason, {
          lines: [{ modelName: S.model, quantity: 1, reasonId: complaintReason, description: S.description, serialNumber: S.serial }],
          purchase: { proofNumber: S.proofNumber, date: '2026-10-01' },
          contact: { name: S.contactName, email: S.contactEmail, phone: S.contactPhone },
          returnAddress: { name: S.contactName, street: S.street, postalCode: '47-047', city: S.city, countryCode: 'PL' },
          comment: S.comment,
          attachments: [{ uploadId: proof }],
        }),
        { headers: { 'x-sales-channel': 'default' } },
      ),
    );
    const caseId = dataOf<{ id: string }>(filed).id;
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/authorize`));
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { lines: [], resolutionType: 'settled_outside', resolutionNote: S.settlementNote }));

    const entries = await entriesOf([caseId]);
    // Settling also moves the case to `resolved`; entries of one transaction share a timestamp.
    expect(actionsOf(entries)).toEqual(['return.settled', 'return.status_changed', 'return.status_changed', 'return_case.create']);
    expectCaseEntriesClean(entries, ['47-047']);
    expect(only(entries, 'return_case.create').stateAfter).toMatchObject({ offPlatform: true, lineCount: 1, attachmentCount: 1 });
    expect(only(entries, 'return.settled').stateAfter).toMatchObject({ resolutionType: 'settled_outside', hasNote: true });
  });

  it('a consumer withdrawal — consent recorded with a note and revoked, then refunded', async () => {
    const em = h.em();
    const personalId = randomUUID();
    em.create(Organization, {
      id: personalId,
      name: `S470 Consumer ${personalId.slice(0, 8)}`,
      taxId: null,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    } as never);
    await em.flush();
    await bindOrganizationsToFixtureChannelsSql(em, [personalId]);
    await em.nativeUpdate(Organization, { id: personalId }, { path: `/${personalId}/` } as never);
    const consumer: ReturnsFixtureMember = await makeMember(em, personalId, 'administrator', { label: 'S470Consumer' });
    const order = await orderPlacedBy(em, consumer);
    const caseId = dataOf<{ id: string }>(await ok(submitCase(h, consumer, order))).id;
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/authorize`));
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'received' }));

    const consentGivenAt = new Date().toISOString();
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/alternative-consent`, { resolution: 'credit', consentGivenAt, note: S.consentNote }));
    await ok(admin('DELETE', `/api/v1/admin/returns/${caseId}/alternative-consent`));
    // Issue #905 — a return an older version left unclassified is classified by the hourly job.
    await h
      .em()
      .getConnection()
      .execute('update "return_cases" set "consumer_withdrawal" = null, "reimbursement_due_at" = null where "id" = ?', [caseId]);
    await runWithoutTenantContext(() =>
      runReturnsHousekeepingJob(h.container.resolve('returnsHousekeepingDeps') as ReturnsHousekeepingJobDeps),
    );
    // Issue #905 — what an operator states about the deadline to reimburse it: the words stay on the case.
    const receivedAt = new Date(Date.now() - 86_400_000).toISOString();
    await ok(admin('PUT', `/api/v1/admin/returns/${caseId}/withdrawal-received-at`, { receivedAt, note: S.consentNote }));
    await ok(admin('PUT', `/api/v1/admin/returns/${caseId}/reimbursement-exclusion`, { reason: S.consentNote }));
    // Issue #2787 — the refused-parcel mark: a boolean before and after.
    await ok(admin('PUT', `/api/v1/admin/returns/${caseId}/delivery-refused`, { deliveryRefused: true }));
    const detail = dataOf<{ items: Array<{ id: string }> }>(await ok(admin('GET', `/api/v1/admin/returns/${caseId}`)));
    // A refused parcel is refunded in full (issue #2787, coordinator's ruling on PR 2): the
    // settlement approves the line's default, which the line's sentinel amount gives.
    const prefill = dataOf<{ items: Array<{ defaultRefundAmount: number }> }>(await ok(admin('GET', `/api/v1/admin/returns/${caseId}/settlement`)));
    await ok(
      admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: detail.items[0]!.id, approvedRefundAmount: prefill.items[0]!.defaultRefundAmount }],
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        createCorrectiveInvoice: false,
      }),
    );

    const entries = await entriesOf([caseId]);
    expect(actionsOf(entries)).toEqual([
      'return.settled',
      'return.settlement_decided',
      'return.status_changed',
      'return.status_changed',
      'return.status_changed',
      'return_case.alternative_consent.record',
      'return_case.alternative_consent.revoke',
      'return_case.consumer_withdrawal.classify',
      'return_case.create',
      'return_case.delivery_refused.set',
      'return_case.reimbursement_exclusion.set',
      'return_case.withdrawal_received_at.set',
    ]);
    expectCaseEntriesClean(entries, [personalId, consumer.id, consumer.email, 47.47]);
    expect(only(entries, 'return_case.delivery_refused.set').stateAfter).toEqual({ deliveryRefused: true });
    expect(only(entries, 'return_case.create').stateAfter).toMatchObject({ consumerWithdrawal: true });
    expect(only(entries, 'return_case.consumer_withdrawal.classify').stateAfter).toEqual({ consumerWithdrawal: true });
    expect(only(entries, 'return_case.alternative_consent.record').stateAfter).toEqual({ resolution: 'credit', at: consentGivenAt, source: 'operator_recorded' });
    expect(only(entries, 'return_case.alternative_consent.revoke').stateAfter).toEqual({ resolution: null, at: null, source: null });
    expect(only(entries, 'return.settled').stateAfter).toMatchObject({ resolutionType: 'refund', consumerWithdrawal: true, refundMethodDiffers: expect.any(Boolean) });
  });

  it('a withdrawal’s acknowledgement sent again by an operator — whether it went out, never the address or the name', async () => {
    const em = h.em();
    const personalId = randomUUID();
    em.create(Organization, {
      id: personalId,
      name: `S470 Ack ${personalId.slice(0, 8)}`,
      taxId: null,
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    } as never);
    await em.flush();
    await bindOrganizationsToFixtureChannelsSql(em, [personalId]);
    await em.nativeUpdate(Organization, { id: personalId }, { path: `/${personalId}/` } as never);
    const consumer: ReturnsFixtureMember = await makeMember(em, personalId, 'member', { label: 'S470Ack' });
    const order = await orderPlacedBy(em, consumer);
    const withdrawn = await ok(
      h.app.inject({
        method: 'POST',
        url: `/api/v1/orders/${order.orderId}/withdrawal`,
        cookies: { b2b_session: consumer.cookie },
        payload: {
          submissionId: randomUUID(),
          consumerName: S.contactName,
          confirmationEmail: S.contactEmail,
          scope: 'whole_order',
          comment: S.comment,
          confirm: true,
        },
      }),
    );
    const caseId = dataOf<{ returnCase: { id: string } }>(withdrawn).returnCase.id;
    await ok(admin('POST', `/api/v1/admin/returns/${caseId}/withdrawal-acknowledgement/send`));

    const entries = await entriesOf([caseId], { action: 'return_case.withdrawal_acknowledgement.send' });
    expect(entries).toHaveLength(1);
    expectCaseEntriesClean(entries, [personalId, consumer.id, consumer.email]);
    expect(entries[0]!.stateAfter).toMatchObject({ acknowledged: expect.any(Boolean), acknowledgementOutcome: expect.any(String) });
  });

  it('a guest’s case — filed, commented on and given a file through the link, the link reissued, the data erased', async () => {
    const email = `s470-guest-${randomUUID().slice(0, 8)}@example.test`;
    const filed = await fileGuestCase(h, complaintReason, {
      email,
      over: {
        lines: [{ modelName: S.model, quantity: 1, reasonId: complaintReason, description: S.description, serialNumber: S.serial }],
        contact: { name: S.guestName, phone: S.contactPhone },
        returnAddress: { name: S.guestName, street: S.guestStreet, postalCode: '47-047', city: S.city, countryCode: 'PL' },
      },
    });
    await ok(trackComment(h, filed.trackingToken, S.guestComment));
    await ok(trackUpload(h, filed.trackingToken, { type: 'other', filename: S.guestFileName, mime: 'application/pdf', value: SMALL_PDF }));
    await ok(admin('POST', `/api/v1/admin/returns/${filed.caseId}/guest/tracking-link`));
    await ok(admin('POST', `/api/v1/admin/returns/${filed.caseId}/guest/erase`, { confirm: true }));

    const entries = await entriesOf([filed.caseId]);
    expect(actionsOf(entries)).toEqual([
      'return_case.attachment.add',
      'return_case.comment.add_by_guest',
      'return_case.create',
      'return_case.guest_data.erase',
      'return_case.tracking_link.reissue',
    ]);
    expectCaseEntriesClean(entries, [email, email.split('@')[0]!, filed.sessionToken, filed.trackingToken, '47-047']);
    expect(only(entries, 'return_case.comment.add_by_guest').stateAfter).toEqual({ commentId: expect.any(String), length: S.guestComment.length, by: 'guest' });
    expect(only(entries, 'return_case.attachment.add').stateAfter).toEqual({ attachmentId: expect.any(String), type: 'other', by: 'guest' });
    expect(only(entries, 'return_case.guest_data.erase').stateAfter).toMatchObject({ trigger: 'request', fields: expect.arrayContaining(['contact', 'returnAddress']) });
  });

  it('a customer’s erasure — the cases and files counted, the fields cleared named', async () => {
    const organizationId = await makeOrganization(h.em(), 'S470 erasure');
    const member = await makeMember(h.em(), organizationId, 'member', { label: 'S470Erased' });
    const cookies = { b2b_session: member.cookie };
    const proof = dataOf<{ uploadId: string }>(
      await ok(upload(h, { type: 'proof_of_purchase', filename: S.proofFileName, mime: 'application/pdf', value: SMALL_PDF }, { cookies })),
    ).uploadId;
    await ok(
      file(
        h,
        noOrderBody(complaintReason, {
          contact: { name: S.contactName, email: S.contactEmail, phone: S.contactPhone },
          returnAddress: { name: S.contactName, street: S.street, postalCode: '47-047', city: S.city, countryCode: 'PL' },
          attachments: [{ uploadId: proof }],
        }),
        { cookies, headers: { 'x-sales-channel': 'default' } },
      ),
    );
    const service = h.container.resolve('returnsErasureService') as ReturnErasureService;
    await expect(service.eraseForAccount(member.id)).resolves.toBe(1);

    const entries = await entriesOf([member.id], { action: 'return_case.erase_personal_data' });
    expect(entries).toHaveLength(1);
    expectCaseEntriesClean(entries, [organizationId, member.id, member.email]);
    expect(entries[0]!.stateAfter).toEqual({ caseCount: 1, attachmentCount: 1, fields: ['contact', 'returnAddress', 'deductionReason', 'consumerName', 'confirmationEmail', 'refundAccountNumber', 'refundMethodConsentNote', 'withdrawalReceivedNote', 'withdrawalMarkReason', 'reimbursementExcludedReason', 'goodsNotExpectedReason', 'alternativeConsentNote', 'withdrawalComment'], refundAccountsKept: 0 });
  });

  it('an Organization merge — the cases and files moved, by id', async () => {
    const caseId = randomUUID();
    const outcome = await expectComposedOrganizationParticipant(h, {
      moduleId: 'returns',
      key: 'returns',
      action: 'return_case.merge_reassign',
      seed: ({ loserId }) =>
        seedRows(h, [
          [
            `insert into "return_cases" ("id","kind","sales_channel_id","status_code","currency","submitted_at","order_id","customer_account_id","organization_id","rma_number","resolution_note","created_at","updated_at")
             values (?, 'return', ?, 'submitted', 'PLN', now(), ?, ?, ?, ?, ?, now(), now())`,
            [caseId, randomUUID(), randomUUID(), randomUUID(), loserId, `RMA-S470-${caseId.slice(0, 8)}`, S.mergeNote],
          ],
          [
            `insert into "return_case_attachments" ("id","return_case_id","organization_id","filename","storage_locator","created_at") values (?, ?, ?, ?, ?, now())`,
            [randomUUID(), caseId, loserId, S.mergeFileName, `returns/${loserId}/s470-merge.pdf`],
          ],
        ]),
      snapshot: ({ survivorId, loserId }) =>
        mergeSql(
          h,
          `select 'case' as "t", "id", "organization_id" from "return_cases" where "organization_id" in (?, ?)
           union all select 'attachment', "id", "organization_id" from "return_case_attachments" where "organization_id" in (?, ?)
           order by 1, 2`,
          [survivorId, loserId, survivorId, loserId],
        ),
      failOn: { table: 'return_cases', on: 'UPDATE', when: (loserId) => `OLD."organization_id" = '${loserId}'` },
    });
    expect(outcome.moved).toBe(2);

    const rows = await h.em().fork().find(AuditLogEntry, { action: 'return_case.merge_reassign', objectId: outcome.survivorId });
    const entries = rows.filter((row) => (row.stateAfter as { mergeId?: string } | null)?.mergeId === outcome.mergeId);
    for (const entry of entries) seen.add(entry.action);
    expect(entries.length).toBeGreaterThan(0);
    expectCaseEntriesClean(entries);
    expect(entries[0]!.stateAfter).toMatchObject({ mergeId: outcome.mergeId, loserId: outcome.loserId, moved: 2 });
  });

  it('the workflow configuration — global values only, never a clause’s words or a label', async () => {
    const startedAt = new Date();
    const configSentinels = ['S470-CLAUSE-LABEL', 'S470-CLAUSE-TEXT', 's470-clause-link', 'S470-STATUS-LABEL', 'S470-REASON-LABEL', ...caseSentinels.filter((s) => s !== RETURN_COST)];

    // return_case_clause.* — inactive, so no filing of this file is asked to accept it.
    const clauseId = dataOf<{ id: string }>(
      await ok(
        admin('POST', '/api/v1/admin/returns/clauses', {
          label: { en: 'S470-CLAUSE-LABEL' },
          text: { en: 'S470-CLAUSE-TEXT' },
          linkUrl: { en: 'https://shop.example/s470-clause-link' },
          isActive: false,
        }),
      ),
    ).id;
    await ok(admin('PATCH', `/api/v1/admin/returns/clauses/${clauseId}`, { text: { en: 'S470-CLAUSE-TEXT-NEW' } }));
    await ok(admin('DELETE', `/api/v1/admin/returns/clauses/${clauseId}`));

    // return_status.* and the transitions, written back as they are.
    const code = `s470_${randomUUID().slice(0, 8)}`;
    await ok(admin('POST', '/api/v1/admin/returns/statuses', { code, name: { en: 'S470-STATUS-LABEL' }, defaultName: 'Inspecting 470', weight: 47 }));
    await ok(admin('PATCH', `/api/v1/admin/returns/statuses/${code}`, { name: { en: 'S470-STATUS-LABEL-NEW' }, weight: 48 }));
    const graph = dataOf<{ transitions: Array<{ fromStatusCode: string; toStatusCode: string }> }>(
      await ok(admin('GET', '/api/v1/admin/returns/statuses')),
    );
    await ok(
      admin('PUT', '/api/v1/admin/returns/transitions', {
        transitions: graph.transitions.map(({ fromStatusCode, toStatusCode }) => ({ fromStatusCode, toStatusCode })),
      }),
    );
    await ok(admin('DELETE', `/api/v1/admin/returns/statuses/${code}`));

    // return_reason.*
    const reasonId = dataOf<{ id: string }>(
      await ok(admin('POST', '/api/v1/admin/returns/reasons', { label: { en: 'S470-REASON-LABEL' }, appliesTo: 'both', isActive: false })),
    ).id;
    await ok(admin('PATCH', `/api/v1/admin/returns/reasons/${reasonId}`, { label: { en: 'S470-REASON-LABEL-NEW' } }));
    await ok(admin('DELETE', `/api/v1/admin/returns/reasons/${reasonId}`));

    // return_delivery_method.* — the method's cost is the configuration's own value (§5).
    const methodId = dataOf<{ id: string }>(
      await ok(admin('POST', '/api/v1/admin/returns/delivery-methods', { deliveryMethodId: randomUUID(), returnCost: RETURN_COST, currency: 'PLN' })),
    ).id;
    await ok(admin('PATCH', `/api/v1/admin/returns/delivery-methods/${methodId}`, { isActive: false }));
    await ok(admin('DELETE', `/api/v1/admin/returns/delivery-methods/${methodId}`));

    const entries = [
      ...(await entriesOf([clauseId, code, reasonId, methodId])),
      ...(await entriesOf(['graph'], { action: 'return_status.replace_transitions', actedAt: { $gte: startedAt } })),
    ];
    expect(new Set(entries.map((e) => e.action))).toEqual(new Set(EXPECTED_ACTIONS.filter((a) => /^return_(case_clause|status|reason|delivery_method)\./.test(a))));
    expectNoAuditValues(entries, configSentinels);
    expectClassifiedKeys(entries, RETURNS_CONFIGURATION_AUDIT_KEYS);
    // The configuration's own values, where it records them.
    const created = entries.find((e) => e.action === 'return_delivery_method.create');
    expect(created!.stateAfter).toMatchObject({ returnCost: RETURN_COST.toFixed(2), currency: 'PLN' });
    expect(entries.find((e) => e.action === 'return_status.create')!.stateAfter).toMatchObject({ code, defaultName: 'Inspecting 470' });
  });

  it('every audited action was exercised, and every key it recorded is classified', () => {
    expect([...seen].sort()).toEqual([...EXPECTED_ACTIONS].sort());
    expect([...RETURN_CASE_AUDIT_KEYS, ...RETURNS_CONFIGURATION_AUDIT_KEYS].every((key) => RETURNS_AUDIT_KEYS.has(key))).toBe(true);
  });
});

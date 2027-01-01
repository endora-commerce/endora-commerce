import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import {
  AdminRole,
  AdminUser,
  Order,
  Organization,
  PaymentMethod,
  Refund,
  ReturnCase,
  TranslationBundle,
} from '../../helpers/package-entities.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { ADMIN_COOKIE, resetReturnGraph, withDeductionReasons } from './helpers.js';
import {
  fileCase,
  makeMember,
  makeOrganization,
  orderPlacedBy,
  releaseMembers,
  submitCase,
  type ReturnsFixtureMember,
} from './organization-fixtures.js';

const I18N_MODULE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/modules/_i18n');

/**
 * Issue #905, PR 2 (design §2 and D1) — a consumer withdrawal settles as a
 * refund by default; a credit, a replacement or a repair needs the consumer's
 * consent on record, which an operator records with an evidence note through
 * an audited Command and may revoke until the case is settled.
 */
describe('returns — consumer withdrawal: classification and recorded consent (#905)', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  let business: ReturnsFixtureMember;
  const READER_COOKIE = `stub-905-returns-reader-${randomUUID()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const em = h.em();

    // A personal (B2C) Organization, as checkout gives every consumer one.
    const personalId = randomUUID();
    const personal = em.create(Organization, {
      id: personalId,
      name: `905 Consumer ${personalId.slice(0, 8)}`,
      taxId: null, // a personal organization has no tax ID (specs/177-tax-id-scope/)
      status: 'active',
      vatStatus: 'vat_payer',
      isPersonal: true,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    } as never);
    await em.persist(personal).flush();
    await bindOrganizationsToFixtureChannelsSql(em, [personalId]);
    (personal as { path: string }).path = `/${personalId}/`;
    await em.flush();
    consumer = await makeMember(em, personalId, 'administrator', { label: 'Consumer905' });
    business = await makeMember(em, await makeOrganization(em, '905 Company'), 'administrator', { label: 'Company905' });

    // An operator who may read returns and nothing more.
    const role = em.create(AdminRole, {
      id: randomUUID(),
      code: `returns_reader_905_${randomUUID().slice(0, 8)}`,
      name: 'Returns reader (#905)',
      permissions: ['returns:read'],
    } as never);
    await em.persist(role).flush();
    const reader = em.create(AdminUser, {
      id: randomUUID(),
      email: `returns-reader-905-${randomUUID().slice(0, 8)}@example.com`,
      passwordHash: 'x',
      firstName: 'Returns',
      lastName: 'Reader',
      adminRoleId: (role as { id: string }).id,
      status: 'active',
    } as never);
    await em.persist(reader).flush();
    ADMIN_COOKIES[READER_COOKIE] = { adminUserId: (reader as { id: string }).id };
    // The refusal sentences are asserted in both languages, so the bundle the
    // envelope reads them from has to be installed (the settle-refund precedent).
    await h.adminI18n.i18nService.installBundlesForModule('_i18n', I18N_MODULE_PATH, 'i18n');
  });

  afterAll(async () => {
    await h.em().nativeDelete(TranslationBundle, { moduleId: '_i18n' });
    await resetReturnGraph(h.em());
    delete ADMIN_COOKIES[READER_COOKIE];
    releaseMembers();
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, cookies = ADMIN_COOKIE) =>
    h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

  async function caseOf(member: ReturnsFixtureMember, kind: 'return' | 'complaint' = 'return') {
    const order = await orderPlacedBy(h.em(), member);
    const res = await submitCase(h, member, order, { kind });
    expect(res.statusCode, res.body).toBe(201);
    return { id: (res.json() as { data: { id: string } }).data.id, orderId: order.orderId };
  }

  async function received(id: string): Promise<void> {
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
  }

  async function detail(id: string) {
    const res = await admin('GET', `/api/v1/admin/returns/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Record<string, unknown> & { items: Array<{ id: string }> } }).data;
  }

  async function prefill(id: string) {
    const res = await admin('GET', `/api/v1/admin/returns/${id}/settlement`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Record<string, unknown> }).data;
  }

  async function settle(id: string, resolutionType: string, extra: Record<string, unknown> = {}) {
    const rc = await detail(id);
    const lines = [{ returnCaseItemId: rc.items[0]!.id, approvedRefundAmount: 10 }];
    // Issue #2787 (PR 3) — a reduced return line says what it withheld.
    const money = resolutionType === 'refund' || resolutionType === 'credit';
    return admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
      resolutionType,
      lines: money ? await withDeductionReasons(h, id, lines) : lines,
      createCorrectiveInvoice: false,
      ...extra,
    });
  }

  const recordConsent = (id: string, body: Record<string, unknown> = {}) =>
    admin('POST', `/api/v1/admin/returns/${id}/alternative-consent`, {
      resolution: 'credit',
      consentGivenAt: new Date().toISOString(),
      note: "Customer's e-mail of today, ticket #905",
      ...body,
    });

  // An admin's language is the stored `preferredLanguage`, not the header (D-132).
  async function setAdminLanguage(language: 'en' | 'pl' | null): Promise<void> {
    const res = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      cookies: ADMIN_COOKIE,
      payload: { preferredLanguage: language },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  const adminIn = async (language: 'en' | 'pl', method: 'POST' | 'DELETE', url: string, payload?: object) => {
    await setAdminLanguage(language);
    try {
      return await h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
    } finally {
      await setAdminLanguage(null);
    }
  };

  const auditOf = (id: string, action: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'return_case', objectId: id, action }, { orderBy: { actedAt: 'asc' } });

  describe('classification at filing (design §2)', () => {
    it('classifies a return by a personal organization, in the period, as a consumer withdrawal', async () => {
      const { id } = await caseOf(consumer);
      expect((await detail(id)).consumerWithdrawal).toBe(true);
      const row = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
      // The trader received the statement when the case was filed (design D2).
      expect((row as unknown as { withdrawalReceivedAt: Date | null }).withdrawalReceivedAt?.toISOString()).toBe(
        row.submittedAt.toISOString(),
      );
    });

    it('never classifies a complaint, or a company organization’s return', async () => {
      expect((await detail((await caseOf(consumer, 'complaint')).id)).consumerWithdrawal).toBe(false);
      expect((await detail((await caseOf(business)).id)).consumerWithdrawal).toBe(false);
    });

    it('classifies a personal organization’s return filed after the function closed as a commercial return', async () => {
      const order = await orderPlacedBy(h.em(), consumer);
      await h.em().getConnection().execute(`update "orders" set "completed_at" = now() - interval '60 days' where "id" = ?`, [
        order.orderId,
      ]);
      const id = await fileCase(h, consumer, order);
      expect((await detail(id)).consumerWithdrawal).toBe(false);
    });
  });

  describe('settlement (design D1)', () => {
    it('proposes a refund to the order’s own payment method, and names what needs consent', async () => {
      const { id, orderId } = await caseOf(consumer);
      await received(id);
      const order = await h.em().fork().findOneOrFail(Order, { id: orderId }, { filters: false });
      expect(await prefill(id)).toMatchObject({
        defaultResolution: 'refund',
        consentRequiredFor: ['credit', 'replacement', 'repair'],
        defaultRefundPaymentMethodId: order.paymentMethodId,
        resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
      });
    });

    it('refuses a credit, a replacement and a repair without consent, and writes nothing', async () => {
      const { id } = await caseOf(consumer);
      await received(id);
      for (const resolution of ['credit', 'replacement', 'repair']) {
        const res = await settle(id, resolution);
        expect(res.statusCode, res.body).toBe(422);
        const error = (res.json() as { error: { code: string; details: { resolution: string } } }).error;
        expect(error.code).toBe('RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED');
        expect(error.details.resolution).toBe(resolution);
      }
      const row = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
      expect(row.statusCode).toBe('received');
      expect(await h.em().fork().count(Refund, { returnCaseId: id })).toBe(0);
    });

    it('settles as the consented resolution, and refuses any other', async () => {
      const { id } = await caseOf(consumer);
      await received(id);
      const recorded = await recordConsent(id, { resolution: 'credit' });
      expect(recorded.statusCode, recorded.body).toBe(200);
      expect((recorded.json() as { data: { alternativeResolutionConsent: unknown } }).data.alternativeResolutionConsent).toMatchObject({
        resolution: 'credit',
        note: "Customer's e-mail of today, ticket #905",
        byAdminUserId: TEST_ADMIN_ID,
        source: 'operator_recorded',
      });
      expect((await prefill(id)).consentRequiredFor).toEqual(['replacement', 'repair']);

      const replacement = await settle(id, 'replacement');
      expect(replacement.statusCode, replacement.body).toBe(422);
      expect((replacement.json() as { error: { code: string } }).error.code).toBe(
        'RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED',
      );

      const credit = await settle(id, 'credit');
      expect(credit.statusCode, credit.body).toBe(200);
    });

    it('refuses again once the consent is revoked', async () => {
      const { id } = await caseOf(consumer);
      await received(id);
      expect((await recordConsent(id)).statusCode).toBe(200);
      const revoked = await admin('DELETE', `/api/v1/admin/returns/${id}/alternative-consent`);
      expect(revoked.statusCode, revoked.body).toBe(200);
      expect((revoked.json() as { data: { alternativeResolutionConsent: unknown } }).data.alternativeResolutionConsent).toBeNull();
      expect((await settle(id, 'credit')).statusCode).toBe(422);
    });

    it('leaves a company organization’s return and a complaint free to settle as credit', async () => {
      for (const { id } of [await caseOf(business), await caseOf(consumer, 'complaint')]) {
        await received(id);
        expect((await prefill(id)).consentRequiredFor).toEqual([]);
        const res = await settle(id, 'credit');
        expect(res.statusCode, res.body).toBe(200);
      }
    });

    /** Files a received case on an order paid by `kind`; its own method is another than the seeded transfer. */
    async function paidBy(kind: 'bank_transfer' | 'pickup' | 'credit_limit'): Promise<{ id: string; methodId: string }> {
      const own = await caseOf(consumer);
      await received(own.id);
      const em = h.em().fork();
      const method = em.create(PaymentMethod, {
        id: randomUUID(),
        code: `own_${randomUUID().slice(0, 8)}`,
        name: { en: 'Own', pl: 'Własna' },
        kind,
        adapter: kind,
        status: 'active',
        statusOnPending: 'new',
        statusOnSuccess: 'processing',
        statusOnFailure: 'cancelled',
      });
      await em.persist(method).flush();
      const order = await em.findOneOrFail(Order, { id: own.orderId }, { filters: false });
      order.paymentMethodId = method.id;
      order.paymentMethodSnapshot = { code: method.code, name: 'Own', kind };
      await em.flush();
      return { id: own.id, methodId: method.id };
    }
    const TRANSFER = SEED_PAYMENT_METHOD_ID;
    const ACCOUNT = 'PL61109010140000071219812874';

    it('refuses a refund by another method without the consent, and writes nothing', async () => {
      const { id, methodId } = await paidBy('pickup');
      expect((await prefill(id)).refundMethodsWithoutConsent).toEqual([methodId]);
      const res = await settle(id, 'refund', { refundPaymentMethodId: TRANSFER });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('RETURN_REFUND_METHOD_CONSENT_REQUIRED');
      expect(await h.em().fork().count(Refund, { returnCaseId: id })).toBe(0);
      expect((await detail(id)).statusCode).toBe('received');
      // Its own method, cash handed back in person, needs none.
      expect((await settle(id, 'refund', { refundPaymentMethodId: methodId })).statusCode).toBe(200);
      const [row] = await auditOf(id, 'return.settled');
      expect(row?.stateAfter).toMatchObject({ consumerWithdrawal: true, refundMethodDiffers: false });
    });

    it('settles by another method once an operator recorded the consent, and flags it in the audit row', async () => {
      const { id } = await paidBy('pickup');
      const recorded = await admin('PUT', `/api/v1/admin/returns/${id}/refund-account`, {
        accountNumber: ACCOUNT,
        consent: { givenAt: new Date().toISOString(), note: 'E-mail from the customer' },
      });
      expect(recorded.statusCode, recorded.body).toBe(200);
      expect((await prefill(id)).refundMethodsWithoutConsent).toBeUndefined();
      const res = await settle(id, 'refund', { refundPaymentMethodId: TRANSFER });
      expect(res.statusCode, res.body).toBe(200);
      const [row] = await auditOf(id, 'return.settled');
      expect(row?.stateAfter).toMatchObject({ consumerWithdrawal: true, refundMethodDiffers: true });
    });

    it('takes one bank transfer for another, and an account number without a consent for none', async () => {
      const transfer = await paidBy('bank_transfer');
      expect((await prefill(transfer.id)).refundMethodsWithoutConsent).toEqual(expect.arrayContaining([transfer.methodId, TRANSFER]));
      expect((await settle(transfer.id, 'refund', { refundPaymentMethodId: TRANSFER })).statusCode).toBe(200);

      const cash = await paidBy('pickup');
      expect((await admin('PUT', `/api/v1/admin/returns/${cash.id}/refund-account`, { accountNumber: ACCOUNT })).statusCode).toBe(200);
      expect((await settle(cash.id, 'refund', { refundPaymentMethodId: TRANSFER })).statusCode).toBe(422);
    });

    describe('a credit limit as the refund method (#905)', () => {
      /** A credit-limit payment method that is no order's own. */
      async function creditLimitMethod(): Promise<string> {
        const em = h.em().fork();
        const method = em.create(PaymentMethod, {
          id: randomUUID(),
          code: `limit_${randomUUID().slice(0, 8)}`,
          name: { en: 'Credit limit', pl: 'Limit kredytowy' },
          kind: 'credit_limit',
          adapter: 'credit_limit',
          status: 'active',
          statusOnPending: 'new',
          statusOnSuccess: 'paid',
          statusOnFailure: 'cancelled',
        });
        await em.persist(method).flush();
        return method.id;
      }
      const consent = (id: string) =>
        admin('PUT', `/api/v1/admin/returns/${id}/refund-account`, {
          accountNumber: ACCOUNT,
          consent: { givenAt: new Date().toISOString(), note: 'E-mail from the customer' },
        });

      it('refuses it for a consumer withdrawal from an order paid by bank transfer, also with the consent, and writes nothing', async () => {
        const limit = await creditLimitMethod();
        const { id } = await paidBy('bank_transfer');
        const without = await settle(id, 'refund', { refundPaymentMethodId: limit });
        expect(without.statusCode, without.body).toBe(422);
        expect(without.json().error.code).toBe('RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE');
        expect((await consent(id)).statusCode).toBe(200);
        const res = await settle(id, 'refund', { refundPaymentMethodId: limit });
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error.code).toBe('RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE');
        expect(await h.em().fork().count(Refund, { returnCaseId: id })).toBe(0);
        expect((await detail(id)).statusCode).toBe('received');
      });

      it('takes it for a consumer withdrawal from an order paid by a credit limit', async () => {
        const limit = await creditLimitMethod();
        const { id } = await paidBy('credit_limit');
        expect((await consent(id)).statusCode).toBe(200);
        const res = await settle(id, 'refund', { refundPaymentMethodId: limit });
        expect(res.statusCode, res.body).toBe(200);
      });

      it('leaves a company’s complaint as it was: a credit limit is taken there', async () => {
        const limit = await creditLimitMethod();
        const { id } = await caseOf(business, 'complaint');
        await received(id);
        const res = await settle(id, 'refund', { refundPaymentMethodId: limit });
        expect(res.statusCode, res.body).toBe(200);
      });
    });

    it('accepts the order’s own method after it was deleted, and refuses an id that names none, on any case', async () => {
      const { id, methodId } = await paidBy('pickup');
      await h.em().fork().nativeDelete(PaymentMethod, { id: methodId });
      const unknown = await settle(id, 'refund', { refundPaymentMethodId: randomUUID() });
      expect(unknown.statusCode, unknown.body).toBe(422);
      expect(unknown.json().error.code).toBe('RETURN_REFUND_METHOD_UNKNOWN');
      expect((await settle(id, 'refund', { refundPaymentMethodId: methodId })).statusCode).toBe(200);

      const commercial = await caseOf(business);
      await received(commercial.id);
      expect((await settle(commercial.id, 'refund', { refundPaymentMethodId: randomUUID() })).json().error.code).toBe('RETURN_REFUND_METHOD_UNKNOWN');
    });

    it('finishes a settlement that was begun, also when the consent is gone', async () => {
      const { id } = await paidBy('pickup');
      await admin('PUT', `/api/v1/admin/returns/${id}/refund-account`, {
        accountNumber: ACCOUNT,
        consent: { givenAt: new Date().toISOString(), note: 'E-mail from the customer' },
      });
      const bus = h.container.resolve<CommandBus>('commandBus');
      const run = bus.run.bind(bus);
      const failing = vi.spyOn(bus, 'run').mockImplementation(async (command) => {
        if (command.action === 'return.settled') throw new Error('test: the settlement commit failed');
        return run(command);
      });
      expect((await settle(id, 'refund', { refundPaymentMethodId: TRANSFER })).statusCode).toBe(500);
      failing.mockRestore();
      await h.em().fork().nativeUpdate(ReturnCase, { id }, {
        refundMethodConsentAt: null,
        refundMethodConsentSource: null,
        refundMethodConsentNote: null,
        refundMethodConsentByAdminUserId: null,
      });
      const res = await settle(id, 'refund', { refundPaymentMethodId: TRANSFER });
      expect(res.statusCode, res.body).toBe(200);
    });
  });

  describe('the consent Commands (Principle XIII)', () => {
    it('audits recording and revoking, with the operator as the actor and no evidence text', async () => {
      const { id } = await caseOf(consumer);
      const consentGivenAt = new Date().toISOString();
      expect((await recordConsent(id, { resolution: 'repair', consentGivenAt })).statusCode).toBe(200);
      expect((await admin('DELETE', `/api/v1/admin/returns/${id}/alternative-consent`)).statusCode).toBe(200);

      const [record] = await auditOf(id, 'return_case.alternative_consent.record');
      expect(record?.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(record?.stateBefore).toEqual({ resolution: null, at: null, source: null });
      expect(record?.stateAfter).toEqual({ resolution: 'repair', at: consentGivenAt, source: 'operator_recorded' });
      expect(JSON.stringify(record)).not.toContain('ticket #905');

      const [revoke] = await auditOf(id, 'return_case.alternative_consent.revoke');
      expect(revoke?.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(revoke?.stateBefore).toEqual({ resolution: 'repair', at: consentGivenAt, source: 'operator_recorded' });
      expect(revoke?.stateAfter).toEqual({ resolution: null, at: null, source: null });
    });

    it('writes no audit row for revoking a consent that is not there', async () => {
      const { id } = await caseOf(consumer);
      const res = await admin('DELETE', `/api/v1/admin/returns/${id}/alternative-consent`);
      expect(res.statusCode, res.body).toBe(200);
      expect(await auditOf(id, 'return_case.alternative_consent.revoke')).toHaveLength(0);
    });

    it('refuses a consent dated in the future or before the case was filed', async () => {
      const { id } = await caseOf(consumer);
      const future = await recordConsent(id, { consentGivenAt: new Date(Date.now() + 3_600_000).toISOString() });
      expect(future.statusCode, future.body).toBe(422);
      expect((future.json() as { error: { details: { code: string } } }).error.details.code).toBe('consent_in_future');
      const early = await recordConsent(id, { consentGivenAt: '2020-01-01T00:00:00.000Z' });
      expect(early.statusCode, early.body).toBe(422);
      expect((early.json() as { error: { details: { code: string } } }).error.details.code).toBe('consent_before_submission');
      expect(await auditOf(id, 'return_case.alternative_consent.record')).toHaveLength(0);
    });

    it('refuses a consent on a case that is not a consumer withdrawal', async () => {
      const { id } = await caseOf(business);
      const res = await recordConsent(id);
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { details: { code: string } } }).error.details.code).toBe('not_consumer_withdrawal');
    });

    it('freezes the consent once the case is settled', async () => {
      const { id } = await caseOf(consumer);
      await received(id);
      expect((await recordConsent(id)).statusCode).toBe(200);
      expect((await settle(id, 'credit')).statusCode).toBe(200);
      for (const res of [await recordConsent(id, { resolution: 'repair' }), await admin('DELETE', `/api/v1/admin/returns/${id}/alternative-consent`)]) {
        expect(res.statusCode, res.body).toBe(409);
        expect((res.json() as { error: { details: { code: string } } }).error.details.code).toBe('consent_frozen');
      }
      expect((await detail(id)).alternativeResolutionConsent).toMatchObject({ resolution: 'credit' });
    });

    it('needs returns:write: an operator who may only read is refused', async () => {
      const { id } = await caseOf(consumer);
      const cookies = { b2b_admin_session: READER_COOKIE };
      expect((await admin('GET', `/api/v1/admin/returns/${id}`, undefined, cookies)).statusCode).toBe(200);
      expect((await recordConsent(id, {})).statusCode).toBe(200);
      for (const method of ['POST', 'DELETE'] as const) {
        const res = await admin(
          method,
          `/api/v1/admin/returns/${id}/alternative-consent`,
          method === 'POST' ? { resolution: 'credit', consentGivenAt: new Date().toISOString(), note: 'x' } : undefined,
          cookies,
        );
        expect(res.statusCode, res.body).toBe(403);
      }
      expect((await detail(id)).alternativeResolutionConsent).toMatchObject({ resolution: 'credit' });
    });

    it('refuses an unknown case with 404', async () => {
      expect((await recordConsent(randomUUID())).statusCode).toBe(404);
      expect((await admin('DELETE', `/api/v1/admin/returns/${randomUUID()}/alternative-consent`)).statusCode).toBe(404);
    });
  });

  /**
   * PO ruling on #945 (Q3): a case in a terminal status of the configured graph
   * can never be settled, so its consent can no longer be recorded or revoked.
   */
  describe('a closed case (terminal status)', () => {
    const CLOSED = {
      en: 'This case is closed, so its consent can no longer change.',
      pl: 'Ta sprawa jest zamknięta, więc zgody nie można już zmienić.',
    };

    async function expectClosed(id: string): Promise<void> {
      const before = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
      const audited = (await auditOf(id, 'return_case.alternative_consent.record')).length;
      for (const language of ['en', 'pl'] as const) {
        for (const method of ['POST', 'DELETE'] as const) {
          const res = await adminIn(
            language,
            method,
            `/api/v1/admin/returns/${id}/alternative-consent`,
            method === 'POST'
              ? { resolution: 'repair', consentGivenAt: new Date().toISOString(), note: 'after closing' }
              : undefined,
          );
          expect(res.statusCode, res.body).toBe(409);
          const error = (res.json() as { error: { code: string; message: string; details: { code: string } } }).error;
          expect(error.code).toBe('INVALID_TRANSITION');
          expect(error.details.code).toBe('case_closed');
          expect(error.message).toBe(CLOSED[language]);
        }
      }
      const after = await h.em().fork().findOneOrFail(ReturnCase, { id }, { filters: false });
      expect(after.alternativeConsentResolution).toBe(before.alternativeConsentResolution);
      expect(after.alternativeConsentNote).toBe(before.alternativeConsentNote);
      expect(await auditOf(id, 'return_case.alternative_consent.record')).toHaveLength(audited);
      expect(await auditOf(id, 'return_case.alternative_consent.revoke')).toHaveLength(0);
    }

    it('refuses both on a rejected case, and keeps the consent on record untouched', async () => {
      const { id } = await caseOf(consumer);
      expect((await recordConsent(id)).statusCode).toBe(200);
      expect((await admin('POST', `/api/v1/admin/returns/${id}/reject`, { reason: 'Not received' })).statusCode).toBe(200);
      await expectClosed(id);
    });

    it('refuses both on a cancelled case', async () => {
      const { id } = await caseOf(consumer);
      expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'cancelled' })).statusCode).toBe(200);
      await expectClosed(id);
    });

    it('refuses both in a terminal status an operator added', async () => {
      const code = `archived_${randomUUID().slice(0, 8)}`;
      const created = await admin('POST', '/api/v1/admin/returns/statuses', {
        code,
        name: { en: 'Archived', pl: 'Zarchiwizowane' },
        defaultName: 'Archived',
        isTerminal: true,
      });
      expect(created.statusCode, created.body).toBe(201);
      const { id } = await caseOf(consumer);
      // A fixture shortcut: the graph's edges are not what is under test here,
      // only that the status the case sits in is terminal.
      await h.em().getConnection().execute(`update "return_cases" set "status_code" = ? where "id" = ?`, [code, id]);
      await expectClosed(id);
    });

    it('still records and revokes on a case in received', async () => {
      const { id } = await caseOf(consumer);
      await received(id);
      expect((await recordConsent(id)).statusCode).toBe(200);
      expect((await admin('DELETE', `/api/v1/admin/returns/${id}/alternative-consent`)).statusCode).toBe(200);
    });
  });
});

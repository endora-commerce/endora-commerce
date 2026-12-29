import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentRefundInput, PaymentRefundResult, ReceivePaymentPort, SettlementPrefill } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Order, Payment, ReturnCase } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);
const ADAPTER = 'unfinished_refund_gateway';
/** Stands for the gateway's own module: nothing a settlement needs is served by it. */
const GATEWAY_MODULE = 'product_reviews';

/** What the ledger holds under the case's key, and what the provider's webhook has reported since. */
const RECORDS = {
  'no record': { state: null, reported: 0, standing: 'none' },
  pending: { state: 'pending', reported: 0, standing: 'unconfirmed' },
  'pending, reported in part': { state: 'pending', reported: 40, standing: 'partly' },
  'pending, reported in full': { state: 'pending', reported: 100, standing: 'issued' },
  'failed, not marked': { state: 'failed', reported: 0, standing: 'unconfirmed' },
  'failed, not marked, reported in part': { state: 'failed', reported: 40, standing: 'partly' },
  'failed, not marked, reported in full': { state: 'failed', reported: 100, standing: 'issued' },
  'failed, marked': { state: 'failed', nothingMoved: true, reported: 0, standing: 'not_made' },
  issued: { state: 'issued', reported: 0, standing: 'issued' },
} as const;
const GATEWAYS = ['on', 'off', 'uninstalled'] as const;
/** `invoices`, and whether the stored decision issues a correction. */
const INVOICES = [
  ['on', true],
  ['off', true],
  ['off', false],
  ['never installed', true],
  ['never installed', false],
] as const;

type Row = (typeof RECORDS)[keyof typeof RECORDS];
type Outcome = 'resolved' | 'unconfirmed' | 'gateway off' | 'invoices off';

/** The table in pull request #3283: what the case page offers, and what each action does. */
function expected(row: Row, gateway: (typeof GATEWAYS)[number], invoices: string, corrected: boolean) {
  const { standing } = row;
  const documented = invoices === 'on' || !corrected;
  const open = standing === 'unconfirmed' || standing === 'partly' || standing === 'not_made';
  const finish = (): Outcome => {
    if (standing === 'issued') return documented ? 'resolved' : 'invoices off';
    if (standing === 'none' || standing === 'not_made') {
      if (!documented) return 'invoices off';
      return gateway === 'off' ? 'gateway off' : 'resolved';
    }
    return gateway === 'off' ? 'gateway off' : 'unconfirmed';
  };
  return {
    money: standing === 'issued' ? 'moved' : standing === 'none' || standing === 'not_made' ? 'not_recorded' : 'unknown',
    notMade: !open ? null : standing === 'partly' ? 'partly_reported' : invoices === 'off' && corrected ? 'invoices_off' : 'allowed',
    finish: finish(),
    made: !open ? null : documented ? ('resolved' as const) : ('invoices off' as const),
  };
}

describe('returns — every state an unfinished gateway refund can be in (#2903, #3342)', () => {
  let h: BackendServerHandle;
  const calls: PaymentRefundInput[] = [];
  let answer: () => Promise<PaymentRefundResult>;

  beforeAll(async () => {
    h = await setupBackendServer();
    registryCache.__setEnabledForTesting(ALL_IDS);
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    registryCache.__setEnabledForTesting(ALL_IDS);
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const system = <T>(run: () => Promise<T>) => withSystemScope('test: an unfinished refund', run);
  const sql = (statement: string, params: unknown[]) => h.em().getConnection().execute<Array<Record<string, unknown>>>(statement, params);
  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin/returns${url}`, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  function register(): void {
    gatewayRefundRegistryOf(h.container).register(
      {
        adapterKey: ADAPTER,
        refund: async (input) => {
          calls.push(input);
          return answer();
        },
      },
      GATEWAY_MODULE,
    );
  }

  /** A case whose refund settlement of 100.00 was decided and stopped, brought into one state of the table. */
  async function stopped(row: Row, gateway: (typeof GATEWAYS)[number], invoices: string, corrected: boolean): Promise<string> {
    registryCache.__setEnabledForTesting(ALL_IDS);
    register();
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const paymentId = await system(async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Gateway', kind: 'gateway', adapter: ADAPTER };
      const payment = em.create(Payment, { orderId, paymentMethodId: order.paymentMethodId, status: 'paid', amount: '200.00', currency: 'PLN' });
      await em.persist(payment).flush();
      return payment.id;
    });
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    const { id, items } = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await admin('POST', `/${id}/authorize`);
    await admin('POST', `/${id}/transition`, { to: 'received' });
    answer = async () => {
      throw new Error('test: the process died');
    };
    const died = await admin('POST', `/${id}/settlement`, {
      resolutionType: 'refund',
      lines: [{ returnCaseItemId: items[0]!.id, approvedRefundAmount: 100 }],
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
    expect(died.statusCode, died.body).toBe(500);

    if (!corrected) {
      await sql(`update return_cases set settlement_decision = jsonb_set(settlement_decision, '{createCorrection}', 'false') where id = ?`, [id]);
    }
    if (row.state === null) await sql('delete from payment_refund_records where idempotency_key = ?', [id]);
    else if (row.state !== 'pending') {
      const result = { state: row.state, ...('nothingMoved' in row ? { nothingMoved: true } : {}), ...(row.state === 'issued' ? { externalReference: 're_first' } : {}) };
      await sql('update payment_refund_records set state = ?, result = ? where idempotency_key = ?', [row.state, JSON.stringify(result), id]);
    }
    if (row.reported > 0) {
      await system(() =>
        h.container.resolve<ReceivePaymentPort>('receivePaymentPort').reflectRefund({
          paymentId,
          refundedAmount: row.reported,
          currency: 'PLN',
          fullyRefunded: false,
          externalRefundId: 're_webhook',
        }),
      );
    }

    // Not made as far as anyone knows: the repeat is a new refund. Else the gateway refuses to repeat it.
    answer = async () =>
      row.standing === 'none' || row.standing === 'not_made'
        ? { state: 'issued', externalReference: 're_repeat' }
        : { state: 'failed', failureReason: 'already refunded', nothingMoved: true };
    if (gateway === 'uninstalled') gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    registryCache.__setEnabledForTesting(
      invoices === 'never installed' ? ALL_IDS.filter((moduleId) => moduleId !== 'invoices') : ALL_IDS,
      { deactivated: [...(gateway === 'off' ? [GATEWAY_MODULE] : []), ...(invoices === 'off' ? ['invoices'] : [])] },
    );
    calls.length = 0;
    return id;
  }

  const prefillOf = async (id: string) => ((await admin('GET', `/${id}/settlement`)).json() as { data: SettlementPrefill }).data;

  /** What *Finish the settlement* sends: the decision, as the page shows it. */
  async function finish(id: string, statement: object = {}): Promise<Outcome | string> {
    const decision = (await prefillOf(id)).decision!;
    return outcomeOf(
      await admin('POST', `/${id}/settlement`, {
        resolutionType: decision.resolutionType,
        lines: decision.items.map((it) => ({ returnCaseItemId: it.returnCaseItemId, approvedRefundAmount: it.approvedRefundAmount })),
        refundPaymentMethodId: decision.refundPaymentMethodId,
        deliveryRefundAmount: decision.deliveryRefundAmount,
        surchargeRefundAmount: decision.surchargeRefundAmount,
        createCorrectiveInvoice: decision.createCorrectiveInvoice,
        ...statement,
      }),
    );
  }
  const asCredit = async (id: string, invoices: string) =>
    admin('POST', `/${id}/settlement`, {
      resolutionType: 'credit',
      lines: (await prefillOf(id)).items.map((it) => ({ returnCaseItemId: it.returnCaseItemId, approvedRefundAmount: 100 })),
      createCorrectiveInvoice: invoices === 'on',
      refundNotMade: true,
    });
  function outcomeOf(res: { statusCode: number; body: string; json(): unknown }): Outcome | string {
    if (res.statusCode === 200) return 'resolved';
    const { code, details } = (res.json() as { error: { code: string; details?: { code?: string; module?: string } } }).error;
    if (code === 'RETURN_REFUND_GATEWAY_FAILED' && details?.code === 'unconfirmed') return 'unconfirmed';
    if (code === 'MODULE_DISABLED') return details?.module === GATEWAY_MODULE ? 'gateway off' : `${details?.module} off`;
    return details?.code ? `${code} ${details.code}` : `${code}: ${res.body}`;
  }
  const settledAs = async (id: string) =>
    system(async () => {
      const rc = await h.em().fork().findOneOrFail(ReturnCase, { id });
      return rc.statusCode === 'resolved' ? rc.resolutionType : null;
    });

  const states = (Object.keys(RECORDS) as Array<keyof typeof RECORDS>).flatMap((record) => GATEWAYS.map((gateway) => [record, gateway] as const));

  it.each(states)(
    'record: %s, gateway: %s — offers what the table says, and leaves no way to pay twice',
    async (record, gateway) => {
      const row = RECORDS[record];
      const moneyKnownToHaveMoved = row.standing === 'issued';
      for (const [invoices, corrected] of INVOICES) {
        const state = `${record}, gateway ${gateway}, invoices ${invoices}, ${corrected ? 'with' : 'without'} a correction`;
        const says = expected(row, gateway, invoices, corrected);

        const id = await stopped(row, gateway, invoices, corrected);
        const prefill = await prefillOf(id);
        expect(
          { money: prefill.decision?.moneyState, notMade: prefill.refundUnconfirmed?.notMade ?? null, made: prefill.refundUnconfirmed != null },
          state,
        ).toEqual({ money: says.money, notMade: says.notMade, made: says.made !== null });
        if (says.notMade === 'partly_reported') expect(prefill.refundUnconfirmed, state).toMatchObject({ amount: 100, reported: 40 });

        expect(await finish(id), `finish: ${state}`).toBe(says.finish);
        if (moneyKnownToHaveMoved) expect(calls, `the gateway is not asked again: ${state}`).toHaveLength(0);
        if (says.finish === 'resolved') expect(await settledAs(id), state).toBe('refund');

        const made = await stopped(row, gateway, invoices, corrected);
        const statement = { refundMade: { reference: 're_provider', date: '2026-01-15' } };
        if (says.made === null) {
          if (row.standing === 'none') {
            expect(await finish(made, statement), `made: ${state}`).toBe('RETURN_REFUND_STATEMENT_REFUSED none_unconfirmed');
            expect(calls, state).toHaveLength(0);
          }
        } else {
          expect(await finish(made, statement), `made: ${state}`).toBe(says.made);
          expect(calls, `no money is sent: ${state}`).toHaveLength(0);
          expect(await sql('select state from payment_refund_records where idempotency_key = ?', [made]), state).toEqual([{ state: 'issued' }]);
          if (says.made === 'invoices off') {
            registryCache.__setEnabledForTesting(ALL_IDS);
            expect(await finish(made), `made, then invoices on: ${state}`).toBe('resolved');
          }
        }

        const notMade = await stopped(row, gateway, invoices, corrected);
        const credit = outcomeOf(await asCredit(notMade, invoices));
        if (says.notMade === 'allowed') expect(credit, `not made: ${state}`).toBe('resolved');
        else {
          expect(credit, `not made: ${state}`).toMatch(
            says.notMade === null ? /^RETURN_SETTLEMENT_DECIDED/ : new RegExp(`^RETURN_REFUND_STATEMENT_REFUSED ${says.notMade}`),
          );
          expect(await settledAs(notMade), state).toBeNull();
        }

        // No dead end: something the page offers ends the case, now or once the module it names is on. The one
        // exception is a correction owed after `invoices` was uninstalled (issue #3412).
        const endsNow = says.finish === 'resolved' || says.made === 'resolved' || says.notMade === 'allowed';
        if (!endsNow && invoices !== 'never installed') {
          expect([says.finish, says.made, says.notMade], state).toContainEqual(expect.stringMatching(/^(invoices off|gateway off)$/));
        }
      }
    },
    120_000,
  );
});

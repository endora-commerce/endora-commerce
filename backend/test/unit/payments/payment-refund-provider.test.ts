import { beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { OrderReadPort, OrderRecord, PaymentMethodReadPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { PaymentRefundProvider } from '../../../../packages/modules/payments/dist/backend/services/payment-refund.js';
import type {
  RefundLedger,
  RefundLedgerClaim,
} from '../../../../packages/modules/payments/dist/backend/services/payment-refund-ledger.js';
// `dist`, not `src`: this file has no composed container to take the registry
// from, and its own import closure already loads the package's artefact — so a
// `src` specifier would build a *second*, empty `GatewayRefundRegistry` beside
// the composed one and assert against whichever it happened to hold. Naming
// `dist` for both the provider and the registry keeps them one object.
import { gatewayRefundRegistry } from '../../../../packages/modules/payments/dist/backend/services/registry-singleton.js';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

/**
 * What a return settles into when the PSP module that would refund it is
 * switched off (feature 074 FR-024; outcome ruled by D-71).
 *
 * This is the operator-visible half of the registry's `skip` policy. Skipping
 * is right — a module that is off must not charge its PSP's API — but the
 * answer the skip produced was not: `pending_manual` reads as *settled* to
 * everything above it, so `ReturnSettlementService` resolved the case, wrote
 * the `Refund` row, issued the corrective invoice and mailed the customer over
 * money that had not moved, and the admin card said "Settled."
 *
 * So a switched-off gateway is a **refusal** — the same `ModuleDisabledError`
 * envelope any other call into an absent module produces, naming the module,
 * because switching it back on is the whole remedy. `pending_manual` stays for
 * the deployment that never had a PSP integration: that one has nothing to
 * switch on and settles by hand. The two are asserted separately below,
 * because a single "no handler" answer covering both is exactly the conflation
 * D-71 unpicked.
 */

const FIXTURE_MODULE_ID = 'payment_gateway_fixture';
const FIXTURE_ADAPTER_KEY = 'payment_gateway_fixture_redirect';
const ALL_IDS = [
  ...REGISTERED_MANIFESTS.map((entry) => entry.manifest.id),
  FIXTURE_MODULE_ID,
];

/**
 * An order paid through a gateway, with `adapter` naming the PSP — over
 * `orders`' published read port since feature 075's Phase C, where this used to
 * be an `EntityManager` stub answering `findOne(Order, …)`.
 *
 * The refusing `paymentMethodRead` is the assertion's other half: every case
 * here names an adapter in the order snapshot, so the provider must resolve the
 * PSP from that and never fall through to `payment_methods`. A permissive stub
 * would let that fall-through reappear unnoticed.
 */
const orderReadFor = (adapter: string | null): OrderReadPort =>
  ({
    findById: async (id: string) =>
      ({
        id,
        paymentMethodSnapshot: { kind: 'gateway', adapter },
        paymentMethodId: null,
      }) as unknown as OrderRecord,
  }) as unknown as OrderReadPort;

const refusingPaymentMethodRead: PaymentMethodReadPort = new Proxy({} as PaymentMethodReadPort, {
  get: () => () => {
    throw new Error(
      'the order snapshot names the adapter, so this test must not reach paymentMethodReadPort',
    );
  },
});

/**
 * Issue #1630 — the per-key refund ledger the provider consults around the
 * handler call. The fake records what it was asked and answers `claim` with
 * what the case under test needs; the database-backed ledger is exercised in
 * `test/integration/payments/refund-ledger.test.ts`.
 */
interface FakeLedger extends RefundLedger {
  readonly claims: string[];
  readonly recorded: Array<{ recordId: string; state: string }>;
}

const ledgerAnswering = (answer: () => Promise<RefundLedgerClaim>): FakeLedger => {
  const claims: string[] = [];
  const recorded: Array<{ recordId: string; state: string }> = [];
  return {
    claims,
    recorded,
    claim: async (input) => {
      claims.push(input.idempotencyKey);
      return answer();
    },
    record: async (recordId, _input, result) => {
      recorded.push({ recordId, state: result.state });
    },
    known: async () => null,
    stateNotMade: async () => true,
    stateNotMadeCommand: async () => null,
    stateMade: async () => true,
    eraseStatementReasons: async () => 0,
    statePaidByHand: async () => true,
  };
};

const dispatchingLedger = (): FakeLedger =>
  ledgerAnswering(async () => ({ kind: 'dispatch', recordId: 'record-1', mayHaveMoved: false }));

const providerFor = (adapter: string | null, ledger: RefundLedger = dispatchingLedger()): PaymentRefundProvider =>
  new PaymentRefundProvider(orderReadFor(adapter), refusingPaymentMethodRead, ledger);

const input = {
  orderId: 'order-1',
  amount: 100,
  currency: 'PLN',
  idempotencyKey: 'return-case-1',
};

describe('PaymentRefundProvider — a gateway whose module is switched off', () => {
  it('refuses the refund and names the module', async () => {
    gatewayRefundRegistry.register(
      { adapterKey: FIXTURE_ADAPTER_KEY, refund: async () => ({ state: 'issued' }) },
      FIXTURE_MODULE_ID,
    );
    registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: [FIXTURE_MODULE_ID] });
    expect(effectiveState.isPresent(FIXTURE_MODULE_ID)).toBe(false);

    try {
      const thrown = await providerFor(FIXTURE_ADAPTER_KEY)
        .refund(input)
        .then(
          (result) => result as unknown,
          (err: unknown) => err,
        );

      // Not `issued`: the switched-off module must not have charged its PSP.
      // Not an outcome either: a returned value is something the caller settles
      // *on*, and every caller reads anything but `failed` as success.
      expect(thrown).toBeInstanceOf(ModuleDisabledError);
      expect((thrown as ModuleDisabledError).moduleId).toBe(FIXTURE_MODULE_ID);
      expect((thrown as ModuleDisabledError).statusCode).toBe(503);
      expect((thrown as ModuleDisabledError).code).toBe(ERROR_CODES.MODULE_DISABLED);
    } finally {
      registryCache.__setEnabledForTesting(ALL_IDS);
      gatewayRefundRegistry.unregister(FIXTURE_ADAPTER_KEY);
    }
  });

  it('keeps the older sentence when no module ever registered a handler', async () => {
    const result = await providerFor('bank_transfer_psp').refund(input);

    expect(result.state).toBe('pending_manual');
    expect(result.failureReason).toBe('Gateway refunds require a PSP refund integration.');
  });

  it('issues the refund again once the module is switched back on', async () => {
    gatewayRefundRegistry.register(
      {
        adapterKey: FIXTURE_ADAPTER_KEY,
        refund: async () => ({ state: 'issued', externalReference: 're_1' }),
      },
      FIXTURE_MODULE_ID,
    );
    registryCache.__setEnabledForTesting(ALL_IDS);

    try {
      const result = await providerFor(FIXTURE_ADAPTER_KEY).refund(input);
      expect(result).toEqual({ state: 'issued', externalReference: 're_1', moneySent: true });
    } finally {
      gatewayRefundRegistry.unregister(FIXTURE_ADAPTER_KEY);
    }
  });
});

describe('PaymentRefundProvider — the per-key refund ledger (#1630)', () => {
  const ADAPTER = 'payment_refund_ledger_unit';

  beforeEach(() => {
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  /** A handler that counts its calls and answers `result`, or throws `error`. */
  function registerHandler(answer: () => Promise<{ state: 'issued' | 'failed' | 'pending_manual'; externalReference?: string; nothingMoved?: true }>): {
    calls: () => number;
  } {
    let calls = 0;
    gatewayRefundRegistry.register(
      {
        adapterKey: ADAPTER,
        refund: async () => {
          calls += 1;
          return answer();
        },
      },
      FIXTURE_MODULE_ID,
    );
    return { calls: () => calls };
  }

  it('replays the stored result of an issued refund and does not call the handler', async () => {
    const handler = registerHandler(async () => ({ state: 'issued', externalReference: 're_new' }));
    const ledger = ledgerAnswering(async () => ({
      kind: 'replay',
      result: { state: 'issued', externalReference: 're_1' },
    }));
    try {
      const result = await providerFor(ADAPTER, ledger).refund(input);
      expect(result).toEqual({ state: 'issued', externalReference: 're_1', moneySent: true });
      expect(handler.calls(), 'a replayed refund must not reach the gateway again').toBe(0);
      expect(ledger.recorded).toEqual([]);
    } finally {
      gatewayRefundRegistry.unregister(ADAPTER);
    }
  });

  it('calls the handler for a claimed refund and records its outcome', async () => {
    const handler = registerHandler(async () => ({ state: 'issued', externalReference: 're_2' }));
    const ledger = dispatchingLedger();
    try {
      const result = await providerFor(ADAPTER, ledger).refund(input);
      expect(result).toEqual({ state: 'issued', externalReference: 're_2', moneySent: true });
      expect(handler.calls()).toBe(1);
      expect(ledger.claims).toEqual([input.idempotencyKey]);
      expect(ledger.recorded).toEqual([{ recordId: 'record-1', state: 'issued' }]);
    } finally {
      gatewayRefundRegistry.unregister(ADAPTER);
    }
  });

  it('records a refund confirmed as not made, so the next attempt is capped again', async () => {
    registerHandler(async () => ({ state: 'failed', nothingMoved: true }));
    const ledger = dispatchingLedger();
    try {
      const result = await providerFor(ADAPTER, ledger).refund(input);
      expect(result.state).toBe('failed');
      expect(ledger.recorded).toEqual([{ recordId: 'record-1', state: 'failed' }]);
    } finally {
      gatewayRefundRegistry.unregister(ADAPTER);
    }
  });

  it('records nothing when the handler throws, so the claim stays pending for a retry', async () => {
    registerHandler(async () => {
      throw new Error('gateway timeout');
    });
    const ledger = dispatchingLedger();
    try {
      await expect(providerFor(ADAPTER, ledger).refund(input)).rejects.toThrow('gateway timeout');
      expect(ledger.recorded).toEqual([]);
    } finally {
      gatewayRefundRegistry.unregister(ADAPTER);
    }
  });

  it('propagates the refusal of the claim and does not call the handler', async () => {
    const handler = registerHandler(async () => ({ state: 'issued' }));
    const refusal = Object.assign(new Error('exceeds'), { statusCode: 422, code: 'PAYMENT_REFUND_EXCEEDS_REMAINING' });
    const ledger = ledgerAnswering(async () => {
      throw refusal;
    });
    try {
      await expect(providerFor(ADAPTER, ledger).refund(input)).rejects.toBe(refusal);
      expect(handler.calls()).toBe(0);
    } finally {
      gatewayRefundRegistry.unregister(ADAPTER);
    }
  });

  it.each([
    ['answers a refund already made', { state: 'issued', externalReference: 're_1' } as const, { state: 'issued', externalReference: 're_1', moneySent: true }],
    ['keeps an unconfirmed one unconfirmed', 'unconfirmed' as const, { state: 'failed', failureReason: expect.any(String) }],
    ['books a new one for a person to pay', null, { state: 'pending_manual', failureReason: expect.any(String) }],
  ])('%s when the gateway is not installed (issue #3342)', async (_name, known, answered) => {
    const ledger = { ...dispatchingLedger(), known: async () => known };
    expect(await providerFor('uninstalled', ledger).refund(input)).toEqual(answered);
    expect(ledger.recorded).toEqual([]);
  });

  it('claims nothing while the gateway module is switched off', async () => {
    gatewayRefundRegistry.register({ adapterKey: FIXTURE_ADAPTER_KEY, refund: async () => ({ state: 'issued' }) }, FIXTURE_MODULE_ID);
    registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: [FIXTURE_MODULE_ID] });
    const ledger = dispatchingLedger();
    try {
      await expect(providerFor(FIXTURE_ADAPTER_KEY, ledger).refund(input)).rejects.toBeInstanceOf(ModuleDisabledError);
      expect(ledger.claims).toEqual([]);
    } finally {
      registryCache.__setEnabledForTesting(ALL_IDS);
      gatewayRefundRegistry.unregister(FIXTURE_ADAPTER_KEY);
    }
  });

  it('does not consult the ledger for an offline payment method', async () => {
    const ledger = dispatchingLedger();
    const offline = new PaymentRefundProvider(
      { findById: async (id: string) => ({ id, paymentMethodSnapshot: { kind: 'bank_transfer' } }) } as unknown as OrderReadPort,
      refusingPaymentMethodRead,
      ledger,
    );
    // Issue #905 — no `moneySent`: a person sends it.
    expect(await offline.refund(input)).toEqual({ state: 'issued', externalReference: input.idempotencyKey });
    expect(ledger.claims).toEqual([]);
  });
});

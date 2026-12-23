/**
 * The audit-state rule for Quote Requests (`specs/conventions/audit-state.md`,
 * D-288, issue #470): the platform audit log carries **names and structure** of
 * a Quote Request, never its values. The values a Quote Request's history shows
 * — its lines, prices, notes, group names, a cancellation's reason, the
 * addresses a PDF went to — are already the module's own: the revisions and
 * the history events, read under the quote's own reach. Nothing reads them back
 * out of the audit log.
 *
 * The Commands (`quote_request.custom_fields.carry`,
 * `quote_request.send_document`) run through the **real** `CommandBus` with a
 * recording audit port; the EntityManager is an in-memory stand-in. The writes
 * that record through the audit port directly are held to the same sentinels
 * through their state builders.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { TransactionalEmailSendInput } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { expectNoAuditValues, type AuditSentinel } from '@endora-commerce/test-kit/audit';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { makeSendDocumentCommand, type DocumentCommandDeps } from '../commands/document-template-commands.js';
import { makeSupersedeQuoteRequestCommand } from '../commands/supersede-command.js';
import { makeSetBaseQuoteChoiceCommand } from '../commands/base-quote-choice-command.js';
import { makePrepareCustomerBasketCommand } from '../commands/quote-request-admin-commands.js';
import {
  makeBuyerConvertToOrderCommand,
  makeBuyerPatchDraftCommand,
  makeBuyerRespondToRevisionCommand,
} from '../commands/quote-request-buyer-commands.js';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { groupingShape, planLineGrouping } from './line-grouping.js';
import { planSeparators } from './separator-placement.js';
import {
  QUOTE_REQUEST_AUDIT_KEYS,
  cancelAuditState,
  convertToOrderAuditState,
  lineContentAuditCounts,
  prepareBasketAuditState,
} from './quote-request-audit-state.js';
import { QuoteRequestCustomFieldCarryReceiver } from './quote-request-custom-field-carry-receiver.js';

type Sentinel = AuditSentinel;
type AuditState = Pick<RecordAuditInput, 'action' | 'stateBefore' | 'stateAfter'>;

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const ORG = randomUUID();
const CUSTOMER = randomUUID();
const OPPORTUNITY = randomUUID();
const GROUP = randomUUID();

const S = {
  customField: 'S470-CF',
  carried: 'S470-CF-CARRIED',
  reason: 'S470-REASON',
  group: 'S470-GROUP',
  groupNew: 'S470-GROUP-NEW',
  // Spec 208 (T019) — a description and a separator title.
  description: 'S470-DESC',
  title: 'S470-TITLE',
  label: 'S470-LABEL',
  email: 's470@example.test',
  emailFailed: 's470-failed@example.test',
} as const;

const SENTINELS: readonly Sentinel[] = [...Object.values(S), ORG, CUSTOMER];

function topLevelKeys(entries: readonly AuditState[]): string[] {
  return [
    ...new Set(entries.flatMap((entry) => [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})])),
  ].sort();
}

function expectOnlyAllowedKeys(entries: readonly AuditState[]): void {
  expect(topLevelKeys(entries).filter((key) => !QUOTE_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
}

type Row = Record<string, unknown>;

class FakeEm {
  readonly tables = new Map<string, Row[]>();

  table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) this.tables.set(name, (rows = []));
    return rows;
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    const row = Object.assign(new entity(), data);
    this.table(entity.name).push(row as Row);
    return row;
  }

  /** The locked status read of a path a *Superseded* quote refuses (spec 219, FR-054). */
  async execute(sql: string): Promise<Row[]> {
    const quote = this.table('QuoteRequest')[0] as unknown as { status: string; version: number } | undefined;
    return sql.includes('"status"') && quote ? [{ status: quote.status, version: quote.version }] : [];
  }

  persist(row: object): this {
    const rows = this.table(row.constructor.name);
    if (!rows.includes(row as Row)) rows.push(row as Row);
    return this;
  }

  async findOne(entity: { name: string }, where: Row): Promise<Row | null> {
    return this.table(entity.name).find((row) => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null;
  }

  async flush(): Promise<void> {}

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

function harness() {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('a Command records through recordWithin');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  return { em, entries, commandBus };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN, 'quote_requests audit-state sentinel test', fn);
}

function seedQuote(em: FakeEm): QuoteRequest {
  return em.create(QuoteRequest, {
    id: randomUUID(),
    businessId: 'QR-000470',
    organizationId: ORG,
    customerAccountId: CUSTOMER,
    currency: 'PLN',
    salesChannelId: null,
    status: 'Pending',
    version: 3,
    customFieldValues: { risk: S.customField },
  } as Partial<QuoteRequest>);
}

describe('quote_requests audit state carries names, never values (#470)', () => {
  it('quote_request.custom_fields.carry — names the carried keys, never their values', async () => {
    const h = harness();
    const quote = seedQuote(h.em);
    const receiver = new QuoteRequestCustomFieldCarryReceiver({
      commandBus: h.commandBus,
      quoteVisibility: { sees: async () => true },
      customFieldCarry: {
        plan: async ({
          sourceValues,
          targetValues,
        }: {
          sourceValues: Record<string, unknown>;
          targetValues: Record<string, unknown>;
        }) => ({
          values: { ...targetValues, channel: sourceValues.channel },
          carried: ['channel'],
          // The definition's label rides on the receipt and the history event, never on the entry (#470).
          skipped: [{ key: 'risk', reason: 'target_not_empty' as never, label: { labelDefault: S.label, labels: { pl: S.label } } }],
        }),
      } as never,
    });

    const receipt = await asAdmin(() =>
      receiver.receiveCarriedValues({
        recordId: quote.id,
        organizationId: ORG,
        source: { entityType: 'opportunity', recordId: OPPORTUNITY, reference: 'OPP-000470', values: { channel: S.carried } },
      }),
    );

    expect(receipt.outcome).toBe('applied');
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.action).toBe('quote_request.custom_fields.carry');
    expect(h.entries[0]?.stateAfter).toMatchObject({
      changedCustomFields: ['channel'],
      customFieldCarry: { carried: ['channel'], skipped: [{ key: 'risk' }], source: { reference: 'OPP-000470' } },
    });
    expect(quote.customFieldValues).toEqual({ risk: S.customField, channel: S.carried });
    // Owner ruling (#470): the source by type, id and document number; each skip by key and reason code.
    expect((h.entries[0]?.stateAfter as { customFieldCarry: unknown }).customFieldCarry).toEqual({
      source: { entityType: 'opportunity', recordId: OPPORTUNITY, reference: 'OPP-000470' },
      carried: ['channel'],
      skipped: [{ key: 'risk', reason: 'target_not_empty' }],
    });
    expect(receipt.skipped).toEqual([
      { key: 'risk', reason: 'target_not_empty', label: { labelDefault: S.label, labels: { pl: S.label } } },
    ]);
    expectOnlyAllowedKeys(h.entries);
  });

  it('quote_request.send_document — how many it went to, never the addresses', async () => {
    const h = harness();
    const quote = seedQuote(h.em);
    const sender = {
      send: vi.fn(async (input: TransactionalEmailSendInput) => {
        if (input.to === S.emailFailed) throw new Error('mailbox unavailable');
        return { status: 'sent' as const };
      }),
    };
    const deps: DocumentCommandDeps = {
      isPlatformAdmin: () => true,
      quoteVisibility: { sees: async () => true },
      salesRepScope: { canSeeOrganization: async () => true },
      listChoices: async () => ({ templates: [], effectiveDefaultId: null, builtInLanguages: ['en-US'] }),
      sender: () => sender as never,
      log: () => undefined,
    };

    await asAdmin(() =>
      h.commandBus.run(
        makeSendDocumentCommand(
          {
            quoteRequestId: quote.id,
            sendId: randomUUID(),
            salesChannelId: null,
            language: 'en-US',
            recipients: [S.email, S.emailFailed],
            message: null,
            roleLabel: null,
            variables: {},
            pdf: { templateId: null, templateName: null, fileName: 'QR-000470.pdf', bytes: Buffer.from('%PDF') },
          } as never,
          deps,
        ),
      ),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.action).toBe('quote_request.send_document');
    expect(h.entries[0]?.stateAfter).toMatchObject({ language: 'en-US', recipientCount: 1, failedRecipientCount: 1 });
    expectOnlyAllowedKeys(h.entries);
  });

  it('quote_request.cancel — whether a reason was given, never the reason', () => {
    const entries = [{ action: 'quote_request.cancel', stateBefore: null, stateAfter: cancelAuditState(S.reason) }];
    expectNoAuditValues(entries, SENTINELS);
    expect(entries[0]?.stateAfter).toEqual({ status: 'Canceled', hasReason: true });
    expect(cancelAuditState(undefined)).toEqual({ status: 'Canceled', hasReason: false });
    expectOnlyAllowedKeys(entries);
  });

  it('quote_request.prepare_customer_basket — the basket and its size, not the customer', () => {
    const cartId = randomUUID();
    const entries = [
      {
        action: 'quote_request.prepare_customer_basket',
        stateBefore: null,
        stateAfter: prepareBasketAuditState({
          cartId,
          customerAccountId: CUSTOMER,
          itemCount: 2,
          quoteLineCount: 2,
          consolidateLines: false,
        }),
      },
    ];
    expectNoAuditValues(entries, SENTINELS);
    expect(entries[0]?.stateAfter).toEqual({ cartId, itemCount: 2, quoteLineCount: 2, consolidateLines: false });
    expectOnlyAllowedKeys(entries);
  });

  // `specs/205-quote-conversion-line-consolidation/` FR-030 (Q-3) — both conversions record how
  // many quote lines they read and whether they merged them: a count and a boolean.
  it('quote_request.prepare_customer_basket — with consolidation, the quote lines read and the switch', () => {
    const cartId = randomUUID();
    const entries = [
      {
        action: 'quote_request.prepare_customer_basket',
        stateBefore: null,
        stateAfter: prepareBasketAuditState({
          cartId,
          customerAccountId: CUSTOMER,
          itemCount: 1,
          quoteLineCount: 2,
          consolidateLines: true,
        }),
      },
    ];
    expectNoAuditValues(entries, SENTINELS);
    expect(entries[0]?.stateAfter).toEqual({ cartId, itemCount: 1, quoteLineCount: 2, consolidateLines: true });
    expect(entries[0]?.stateAfter).not.toHaveProperty('customerAccountId');
    expectOnlyAllowedKeys(entries);
  });

  it('quote_request.convert_to_order — the basket, its size, the quote lines read and the switch', () => {
    const cartId = randomUUID();
    const entries = [
      {
        action: 'quote_request.convert_to_order',
        stateBefore: null,
        stateAfter: convertToOrderAuditState({ cartId, itemCount: 1, quoteLineCount: 2, consolidateLines: true }),
      },
    ];
    expectNoAuditValues(entries, SENTINELS);
    expect(entries[0]?.stateAfter).toEqual({ cartId, itemCount: 1, quoteLineCount: 2, consolidateLines: true });
    expectOnlyAllowedKeys(entries);
  });

  it('quote_request.modify / .create_on_behalf — the grouping by line counts, never a group name', () => {
    const plan = planLineGrouping({
      storedGroups: [{ id: GROUP, name: S.group, position: 0 }],
      pairedRows: [{ groupId: GROUP }],
      body: { groups: [{ key: 'g', id: GROUP, name: S.groupNew }], items: [{ groupKey: 'g' }, { groupKey: 'g' }] },
    } as never);
    const entries = [
      {
        action: 'quote_request.modify',
        stateBefore: { groups: groupingShape([{ id: GROUP, name: S.group, position: 0 } as never], [GROUP]) },
        stateAfter: { currentRevisionNumber: 2, status: 'Pending', groups: plan.after },
      },
    ];
    expectNoAuditValues(entries, SENTINELS);
    expect(entries[0]?.stateBefore).toEqual({ groups: [{ lineCount: 1 }] });
    expect(entries[0]?.stateAfter.groups).toEqual([{ lineCount: 2 }]);
    expectOnlyAllowedKeys(entries);
  });

  it('spec 208 — .modify / .create_on_behalf count separators and described lines, never a title or a description (T019)', () => {
    const grouping = planLineGrouping({
      storedGroups: [],
      pairedRows: [null, null],
      body: { groups: [{ key: 'g', name: S.group }], items: [{ groupKey: 'g' }, { groupKey: null }] },
    } as never);
    const separators = planSeparators({
      storedGroups: [],
      storedLines: [],
      storedSeparators: [],
      pairedRows: [null, null],
      grouping,
      body: {
        groups: [{ key: 'g' }],
        separators: [
          { title: S.title, groupKey: 'g', lineIndex: 0 },
          { title: `${S.title}-2`, groupKey: null, lineIndex: 1 },
        ],
      },
    });
    const lines = [{ lineDescription: S.description }, { lineDescription: null }];
    const stored = [{ id: randomUUID(), title: S.title, groupId: null, lineIndex: 0, ordinal: 0 }];
    const entries = [
      {
        action: 'quote_request.create_on_behalf',
        stateBefore: null,
        stateAfter: { status: 'Created from admin', itemCount: 2, ...lineContentAuditCounts(separators.create, lines) },
      },
      {
        action: 'quote_request.modify',
        stateBefore: lineContentAuditCounts(stored, lines),
        stateAfter: { currentRevisionNumber: 2, status: 'Pending', ...lineContentAuditCounts([], [...lines, ...lines]) },
      },
    ];
    expectNoAuditValues(entries as never, SENTINELS);
    expect(entries[0]?.stateAfter).toMatchObject({ separatorCount: 2, lineDescriptionCount: 1 });
    expect(entries[1]?.stateBefore).toEqual({ separatorCount: 1, lineDescriptionCount: 1 });
    expect(entries[1]?.stateAfter).toMatchObject({ separatorCount: 0, lineDescriptionCount: 2 });
    expectOnlyAllowedKeys(entries as never);
    expect(QUOTE_REQUEST_AUDIT_KEYS.has('separatorCount')).toBe(true);
    expect(QUOTE_REQUEST_AUDIT_KEYS.has('lineDescriptionCount')).toBe(true);
  });

  it('spec 219 — .create_on_behalf of a quote based on another records the base by id and the choice by code (T018)', () => {
    const base = randomUUID();
    const entries = [
      {
        action: 'quote_request.create_on_behalf',
        stateBefore: null,
        stateAfter: { status: 'Created from admin', itemCount: 1, baseQuoteRequestId: base, baseQuoteOnShare: 'close' },
      },
    ];
    expectNoAuditValues(entries as never, SENTINELS);
    expectOnlyAllowedKeys(entries as never);
    expect(QUOTE_REQUEST_AUDIT_KEYS.has('baseQuoteRequestId')).toBe(true);
    expect(QUOTE_REQUEST_AUDIT_KEYS.has('baseQuoteOnShare')).toBe(true);
    // An id and a code: never the base's number or status.
    expect(Object.keys(entries[0]!.stateAfter)).not.toContain('baseQuoteBusinessId');
  });

  it('spec 219 — .supersede records the status, the moment, the version and the derived quote by id; never a number (T029)', async () => {
    const h = harness();
    const quote = seedQuote(h.em);
    const derived = randomUUID();
    const append = vi.fn(async () => ({ id: 'event' }));
    await asAdmin(() =>
      h.commandBus.run(
        makeSupersedeQuoteRequestCommand(
          { quoteRequestId: quote.id, supersededByQuoteRequestId: derived, actor: { adminUserId: ADMIN, roleLabel: S.label }, now: new Date('2026-12-17T10:00:00.000Z') },
          { eventService: { append } as never },
        ),
      ),
    );
    expectNoAuditValues(h.entries, [...SENTINELS, 'QR-000470']);
    expectOnlyAllowedKeys(h.entries);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'quote_request.supersede',
      objectId: quote.id,
      stateBefore: { status: 'Pending', version: 3 },
      stateAfter: { status: 'Superseded', supersededAt: '2026-12-17T10:00:00.000Z', version: 4, supersededByQuoteRequestId: derived },
    });
    expect(quote).toMatchObject({ status: 'Superseded', awaitingCustomerRevisionAcceptance: false, version: 4 });
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({ quoteRequestId: quote.id, eventType: 'superseded', payload: { type: 'superseded', supersededByRfqId: derived } }),
      expect.anything(),
    );
  });

  it('spec 219 — .set_base_quote_choice records the code before and after and the version, nothing of either quote (T030)', async () => {
    const h = harness();
    const base = randomUUID();
    const quote = seedQuote(h.em);
    Object.assign(quote, { status: 'Created from admin', sharedWithCustomer: false, baseQuoteRequestId: base, baseQuoteOnShare: 'close' });
    // The base's Organization and status, then the row lock's version and status.
    h.em.execute = async (sql: string) =>
      sql.includes('"organization_id"') ? [{ organization_id: ORG, status: 'Pending' }] : [{ version: quote.version, status: quote.status }];
    await asAdmin(() =>
      h.commandBus.run(
        makeSetBaseQuoteChoiceCommand(
          { quoteRequestId: quote.id, onShare: 'keep_open', expectedVersion: 3, adminUserId: ADMIN },
          { salesRepAssignment: { canSeeOrganization: async () => true }, quoteVisibility: { sees: async () => true }, isPlatformAdmin: () => true },
        ),
      ),
    );
    expectNoAuditValues(h.entries, [...SENTINELS, 'QR-000470']);
    expectOnlyAllowedKeys(h.entries);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'quote_request.set_base_quote_choice',
      objectId: quote.id,
      stateBefore: { baseQuoteOnShare: 'close', version: 3 },
      stateAfter: { baseQuoteOnShare: 'keep_open', version: 4 },
    });
  });
});

/**
 * Issue #2474 — the buyer's draft edit, their answer to an offer and their conversion, and the
 * operator's *Prepare customer basket*, as Commands through the real `CommandBus`: names, codes
 * and counts only — never the header note, the reason or the customer.
 */
describe('quote_requests buyer and basket Commands carry names, never values (#2474)', () => {
  const NOTE = 'S2474-NOTE';

  /** The in-memory EntityManager, plus what the row lock and the draft guard read. */
  class CommandEm extends FakeEm {
    async execute(sql: string): Promise<Row[]> {
      const quote = this.table('QuoteRequest')[0] as unknown as QuoteRequest;
      if (sql.includes('"version"')) return [{ version: quote.version, status: quote.status }];
      return sql.includes('"status"') ? [{ status: quote.status }] : [{ awaiting: quote.awaitingCustomerRevisionAcceptance }];
    }

    async findOneOrFail(entity: { name: string }, where: Row): Promise<Row> {
      const row = await this.findOne(entity, where);
      if (!row) throw new Error(`${entity.name} not found`);
      return row;
    }

    async find(): Promise<Row[]> {
      return [];
    }

    async count(): Promise<number> {
      return 0;
    }

    remove(): this {
      return this;
    }
  }

  function commandHarness() {
    const h = harness();
    const em = new CommandEm();
    const commandBus = new CommandBus({ em } as never, {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        h.entries.push(structuredClone(input));
        return input as never;
      },
      record: async () => {
        throw new Error('a Command records through recordWithin');
      },
    } as never, { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() } as never);
    const quote = seedQuote(em);
    Object.assign(quote, { headerNote: null, awaitingCustomerRevisionAcceptance: true, currentRevisionNumber: 2 });
    return { entries: h.entries, commandBus, quote };
  }

  const seeded = { cartId: randomUUID(), itemCount: 1, quoteLineCount: 2, consolidateLines: true };

  it('quote_request.patch_draft — the revision number, never the header note', async () => {
    const h = commandHarness();
    h.quote.awaitingCustomerRevisionAcceptance = false;
    await asAdmin(() =>
      h.commandBus.run(
        makeBuyerPatchDraftCommand(
          { negotiationPolicy: { assertProposalsAllowed: async () => undefined } },
          {
            quoteRequest: { id: h.quote.id, version: h.quote.version },
            ownerCustomerAccountId: CUSTOMER,
            proposals: undefined,
            headerNote: NOTE,
            rewrite: null,
          },
        ),
      ),
    );
    expectNoAuditValues(h.entries, [...SENTINELS, NOTE]);
    expect(h.entries.map((e) => [e.action, e.stateAfter])).toEqual([['quote_request.patch_draft', { currentRevisionNumber: 3 }]]);
    expect(h.quote.headerNote).toBe(NOTE);
    expectOnlyAllowedKeys(h.entries);
  });

  it.each(['accept', 'reject'] as const)('quote_request.respond_to_revision (%s) — the decision and status, never the reason', async (decision) => {
    const h = commandHarness();
    await asAdmin(() =>
      h.commandBus.run(
        makeBuyerRespondToRevisionCommand(
          { eventService: { append: async () => ({ id: randomUUID() }) as never }, notificationService: { record: async () => 0 } },
          {
            quoteRequest: { id: h.quote.id, version: h.quote.version },
            customerAccountId: CUSTOMER,
            decision,
            reason: S.reason,
            revisionNumber: 2,
            now: new Date(),
          },
        ),
      ),
    );
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => [e.action, e.stateAfter])).toEqual([
      ['quote_request.respond_to_revision', { decision, status: decision === 'accept' ? 'Approved' : 'Canceled', revisionNumber: 2 }],
    ]);
    expectOnlyAllowedKeys(h.entries);
  });

  it('quote_request.convert_to_order and .prepare_customer_basket — the basket, never the customer', async () => {
    const h = commandHarness();
    await asAdmin(async () => {
      await h.commandBus.run(makeBuyerConvertToOrderCommand({ quoteRequestId: h.quote.id, seed: async () => seeded }));
      await h.commandBus.run(
        makePrepareCustomerBasketCommand({ quoteRequestId: h.quote.id, customerAccountId: CUSTOMER, seed: async () => seeded }),
      );
    });
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.map((e) => [e.action, e.stateAfter])).toEqual([
      ['quote_request.convert_to_order', seeded],
      ['quote_request.prepare_customer_basket', seeded],
    ]);
    expectOnlyAllowedKeys(h.entries);
  });
});

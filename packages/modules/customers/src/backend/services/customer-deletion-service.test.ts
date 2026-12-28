import { describe, expect, it } from 'vitest';
import {
  ADDRESS_AUDIT_KEEP_KEYS,
  CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS,
  ORGANIZATION_AUDIT_KEEP_KEYS,
  type AddressServicePort,
  type CartAnonymizationPort,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type EmailDeliveryAnonymizationPort,
  type OrganizationRecord,
  type PersonalOrganizationPort,
} from '@endora-commerce/contracts';
import { ModuleDisabledError, type AuditRedactionInput } from '@endora-commerce/platform/kernel';
import {
  AnonymizationSweepError,
  CustomerDeletionService,
  HISTORY_REDACTION_BATCH_SIZE,
  HISTORY_REDACTION_RULES_VERSION,
  retentionCutoff,
  type AnonymizedHistoryDeps,
} from './customer-deletion-service.js';
import type { CustomerAuthorityService } from './customer-authority-service.js';

/**
 * Issue #800 — the order of the anonymisation sweep, without a database.
 *
 * The account's `anonymizedAt` is the cascade's commit marker, so it is the
 * last write: organisation, then its addresses, then the account's carts (issue
 * #920), then the delivery records of the e-mails sent to it (issue #928), then
 * the account. A step that throws leaves the account on the work
 * list for the next tick, and a module that is off aborts the tick rather than
 * being counted as one account's failure. The behaviour over the real owners is
 * `backend/test/integration/customers/customer-deletion-service.test.ts`.
 */

type Step = 'org' | 'addresses' | 'carts' | 'emailDeliveries' | 'account';

/** Step 3 (issue #844) with no history to name: the cases below are about the other steps. */
const NO_HISTORY: AnonymizedHistoryDeps = {
  redaction: { redact: async () => ({ rowsInScope: 0, rowsChanged: 0, markerWritten: true }) },
  addressReads: { listIdsForOrganization: async () => [] },
  organizations: { findById: async () => null },
};

function harness(failAt: { step: Step; error: Error } | null = null) {
  const calls: Array<[Step, string]> = [];
  const due = ['acc-1', 'acc-2'].map(
    (id) => ({ id, organizationId: `org-${id}`, email: `${id}@example.test`, anonymizedAt: null }) as unknown as CustomerAccountRecord,
  );
  const fail = (step: Step) => {
    if (failAt?.step === step) throw failAt.error;
  };
  const probed: Date[] = [];
  const accountWrites = {
    hasDueForAnonymization: async (cutoff: Date) => {
      probed.push(cutoff);
      return true;
    },
    listDueForAnonymization: async () => due,
    // Issue #3585 — no account anonymized under older rules.
    hasDueForHistoryRedaction: async () => false,
    listDueForHistoryRedaction: async () => [],
    recordHistoryRedaction: async (id: string) => due.find((d) => d.id === id)!,
    anonymize: async (id: string) => {
      calls.push(['account', id]);
      fail('account');
      return due.find((d) => d.id === id)!;
    },
  } as unknown as CustomerAccountCommandPort;
  const personalOrganizations = {
    anonymizeIfOrphaned: async (id: string) => {
      calls.push(['org', id]);
      fail('org');
      return { id: `org-${id}` } as OrganizationRecord;
    },
    // Issue #923 — nothing left half-scrubbed by an earlier rule.
    listIncompletelyScrubbed: async () => [],
  } as unknown as PersonalOrganizationPort;
  const addresses: Pick<AddressServicePort, 'anonymizeForOrganization'> = {
    anonymizeForOrganization: async (organizationId: string) => {
      calls.push(['addresses', organizationId]);
      fail('addresses');
      return 1;
    },
  };
  // Issue #920 — `carts`' step: the reasons written about the account's carts.
  const carts: CartAnonymizationPort = {
    anonymizeForCustomerAccount: async (customerAccountId: string) => {
      calls.push(['carts', customerAccountId]);
      fail('carts');
      return 1;
    },
  };
  // Issue #928 — `email`'s step: the delivery records of the e-mails sent to the account.
  const emailDeliveries: EmailDeliveryAnonymizationPort = {
    anonymizeForRecipient: async (recipient: string) => {
      calls.push(['emailDeliveries', recipient]);
      fail('emailDeliveries');
      return 1;
    },
  };
  const service = new CustomerDeletionService(
    // The work list is the read port's since `specs/186-aggregate-ports/`.
    accountWrites as unknown as CustomerAccountReadPort,
    accountWrites,
    personalOrganizations,
    {} as CustomerAuthorityService,
    addresses,
    async () => 365,
    carts,
    emailDeliveries,
    NO_HISTORY,
  );
  return { service, calls, probed };
}

describe('CustomerDeletionService.sweep (issue #800)', () => {
  it('U-1 — runs organisation, then addresses, then carts, then e-mail deliveries, then the account, per account', async () => {
    const { service, calls } = harness();
    expect(await service.sweep(0, new Date())).toBe(2);
    expect(calls).toEqual([
      ['org', 'acc-1'],
      ['addresses', 'org-acc-1'],
      ['carts', 'acc-1'],
      ['emailDeliveries', 'acc-1@example.test'],
      ['account', 'acc-1'],
      ['org', 'acc-2'],
      ['addresses', 'org-acc-2'],
      ['carts', 'acc-2'],
      ['emailDeliveries', 'acc-2@example.test'],
      ['account', 'acc-2'],
    ]);
  });

  it.each<Step>(['org', 'addresses', 'carts', 'emailDeliveries'])(
    'U-2 — a failure at the %s step leaves the account un-anonymised and the sweep goes on',
    async (step) => {
      const { service, calls } = harness({ step, error: new Error('boom') });
      await expect(service.sweep(0, new Date())).rejects.toThrow(/acc-1.*acc-2|acc-2.*acc-1/);
      expect(calls.filter(([s]) => s === 'account')).toEqual([]);
      // Both accounts were attempted: the first failure did not end the tick.
      expect(calls.filter(([s]) => s === 'org').map(([, id]) => id)).toEqual(['acc-1', 'acc-2']);
    },
  );

  it('U-3 — a disabled module aborts the tick instead of being collected', async () => {
    const disabled = new ModuleDisabledError('addresses');
    const { service, calls } = harness({ step: 'addresses', error: disabled });
    await expect(service.sweep(0, new Date())).rejects.toBe(disabled);
    expect(calls).toEqual([
      ['org', 'acc-1'],
      ['addresses', 'org-acc-1'],
    ]);
  });
});

/**
 * Issue #923 — the work list is every subject not fully scrubbed under the
 * current rule, not only the accounts never scrubbed: the due accounts, then
 * the anonymised members of each personal organisation `organizations` reports
 * as incompletely scrubbed, each once. Every subject goes through the same
 * cascade, so the finish is the convergent re-run #800 already made safe.
 */
describe('CustomerDeletionService.sweep — subjects an earlier rule left unfinished (issue #923)', () => {
  type Member = { id: string; anonymized: boolean };

  function residualHarness(options: {
    due: string[];
    incomplete: string[];
    members: Record<string, Member[]>;
    failOrgFor?: string;
    disabledAt?: 'listIncompletelyScrubbed' | 'listByOrganization';
  }) {
    const processed: string[] = [];
    const emailed: string[] = [];
    const disabled = new ModuleDisabledError('organizations');
    // The account's own marker once anonymised, as `customer_accounts` writes it.
    const record = (id: string, organizationId: string, anonymizedAt: Date | null) =>
      ({
        id,
        organizationId,
        anonymizedAt,
        email: anonymizedAt ? `deleted+${id}@anonymized.invalid` : `${id}@example.test`,
      }) as unknown as CustomerAccountRecord;
    const accountWrites = {
      listDueForAnonymization: async () => options.due.map((id) => record(id, `org-${id}`, null)),
      // Issue #3585 — no account anonymized under older rules.
      listDueForHistoryRedaction: async () => [],
      recordHistoryRedaction: async (id: string) => record(id, `org-${id}`, new Date()),
      anonymize: async (id: string) => record(id, `org-${id}`, new Date()),
    } as unknown as CustomerAccountCommandPort;
    const accounts = {
      listByOrganization: async (organizationId: string) => {
        if (options.disabledAt === 'listByOrganization') throw disabled;
        return (options.members[organizationId] ?? []).map((m) =>
          record(m.id, organizationId, m.anonymized ? new Date('2026-04-05T06:07:08.000Z') : null),
        );
      },
    } as unknown as CustomerAccountReadPort;
    const personalOrganizations = {
      anonymizeIfOrphaned: async (id: string) => {
        processed.push(id);
        if (options.failOrgFor === id) throw new Error('boom');
        return { id: `org-${id}` } as OrganizationRecord;
      },
      listIncompletelyScrubbed: async () => {
        if (options.disabledAt === 'listIncompletelyScrubbed') throw disabled;
        return options.incomplete;
      },
    } as unknown as PersonalOrganizationPort;
    const service = new CustomerDeletionService(
      // The work list is the read port's since `specs/186-aggregate-ports/`.
      { ...accountWrites, ...accounts } as unknown as CustomerAccountReadPort,
      accountWrites,
      personalOrganizations,
      {} as CustomerAuthorityService,
      { anonymizeForOrganization: async () => 0 },
      async () => 365,
      // Issue #920 — `carts`' step; these harnesses seed no cart.
      { anonymizeForCustomerAccount: async () => 0 },
      // Issue #928 — `email`'s step.
      {
        anonymizeForRecipient: async (recipient: string) => {
          emailed.push(recipient);
          return 0;
        },
      },
      NO_HISTORY,
    );
    return { service, processed, emailed, disabled };
  }

  it('#923 U-1 — runs the due accounts, then the anonymised members of incompletely scrubbed organisations, each once', async () => {
    const { service, processed } = residualHarness({
      due: ['acc-1', 'acc-2'],
      incomplete: ['org-x', 'org-y'],
      members: {
        // acc-2 is both due (an interrupted cascade) and a member of a listed organisation.
        'org-x': [
          { id: 'acc-2', anonymized: true },
          { id: 'acc-3', anonymized: true },
        ],
        'org-y': [{ id: 'acc-4', anonymized: true }],
      },
    });
    expect(await service.sweep(0, new Date())).toBe(4);
    expect(processed).toEqual(['acc-1', 'acc-2', 'acc-3', 'acc-4']);
  });

  it('#928 U-1 — the e-mail step is handed the address of a subject not yet anonymised, and never the marker of one that is', async () => {
    const { service, emailed } = residualHarness({
      due: ['acc-1'],
      incomplete: ['org-x'],
      members: { 'org-x': [{ id: 'acc-3', anonymized: true }] },
    });
    expect(await service.sweep(0, new Date())).toBe(2);
    // acc-3's address is already `deleted+acc-3@anonymized.invalid`: no delivery
    // was ever sent there, and the one it had is gone with the account's scrub.
    expect(emailed).toEqual(['acc-1@example.test']);
  });

  it('#923 U-2 — a member not yet anonymised is not added, and an organisation with no member is skipped', async () => {
    const { service, processed } = residualHarness({
      due: ['acc-1'],
      incomplete: ['org-live', 'org-empty'],
      members: { 'org-live': [{ id: 'acc-live', anonymized: false }] },
    });
    expect(await service.sweep(0, new Date())).toBe(1);
    expect(processed).toEqual(['acc-1']);
  });

  it('#923 U-3 — a residual subject that fails is named in the error and does not stop the others', async () => {
    const { service, processed } = residualHarness({
      due: ['acc-1'],
      incomplete: ['org-x'],
      members: {
        'org-x': [
          { id: 'acc-3', anonymized: true },
          { id: 'acc-4', anonymized: true },
        ],
      },
      failOrgFor: 'acc-3',
    });
    const error = await service.sweep(0, new Date()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toContain('acc-3');
    expect((error as AggregateError).message).not.toContain('acc-4');
    // Issue #2161 — each failure keeps its account id, for the tick's admission-refusal line.
    expect(error).toBeInstanceOf(AnonymizationSweepError);
    expect((error as AnonymizationSweepError).failures.map((failure) => failure.customerAccountId)).toEqual(['acc-3']);
    expect((error as AnonymizationSweepError).failures[0]!.error).toBe((error as AggregateError).errors[0]);
    expect(processed).toEqual(['acc-1', 'acc-3', 'acc-4']);
  });

  it.each(['listIncompletelyScrubbed', 'listByOrganization'] as const)(
    '#923 U-4 — a disabled module answering %s fails the tick closed, before any subject is processed',
    async (disabledAt) => {
      const { service, processed, disabled } = residualHarness({
        due: ['acc-1'],
        incomplete: ['org-x'],
        members: { 'org-x': [{ id: 'acc-3', anonymized: true }] },
        disabledAt,
      });
      await expect(service.sweep(0, new Date())).rejects.toBe(disabled);
      expect(processed).toEqual([]);
    },
  );
});

describe('CustomerDeletionService.hasDue (issue #857)', () => {
  it('U-4 — asks the owner of the table about the same cutoff the sweep lists by', async () => {
    const { service, calls, probed } = harness();
    const now = new Date('2026-11-07T12:00:00.000Z');
    expect(await service.hasDue(30, now)).toBe(true);
    expect(probed).toEqual([retentionCutoff(30, now)]);
    // A question, not a pass.
    expect(calls).toEqual([]);
  });

  /**
   * Issue #923 — the sweep's work list also holds the members of personal
   * organisations an earlier rule left incompletely scrubbed, so the question
   * asks `organizations` too: an account-side "no" must not skip a tick that
   * has organisation-side residue to finish. A question that cannot be
   * answered counts as yes; a module that is off is re-thrown, as the sweep
   * itself would.
   */
  function probeHarness(options: { accountsDue: boolean; orgs: boolean | Error }) {
    const asked: string[] = [];
    const accountWrites = {
      hasDueForAnonymization: async () => {
        asked.push('accounts');
        return options.accountsDue;
      },
      // Issue #3585 — no account anonymized under older rules.
      hasDueForHistoryRedaction: async () => {
        asked.push('history');
        return false;
      },
    } as unknown as CustomerAccountCommandPort;
    const personalOrganizations = {
      hasIncompletelyScrubbed: async () => {
        asked.push('organizations');
        if (options.orgs instanceof Error) throw options.orgs;
        return options.orgs;
      },
    } as unknown as PersonalOrganizationPort;
    const service = new CustomerDeletionService(
      // The work list is the read port's since `specs/186-aggregate-ports/`.
      accountWrites as unknown as CustomerAccountReadPort,
      accountWrites,
      personalOrganizations,
      {} as CustomerAuthorityService,
      { anonymizeForOrganization: async () => 0 },
      async () => 365,
      // Issue #920 — `carts`' step; these harnesses seed no cart.
      { anonymizeForCustomerAccount: async () => 0 },
      // Issue #928 — `email`'s step; a question runs no step.
      { anonymizeForRecipient: async () => 0 },
      NO_HISTORY,
    );
    return { service, asked };
  }

  it('#923 U-5 — answers yes when no account is due but an organisation is incompletely scrubbed', async () => {
    const { service, asked } = probeHarness({ accountsDue: false, orgs: true });
    expect(await service.hasDue(30, new Date())).toBe(true);
    expect(asked).toEqual(['accounts', 'history', 'organizations']);
  });

  it('#923 U-6 — answers no only when both sides have nothing', async () => {
    const { service } = probeHarness({ accountsDue: false, orgs: false });
    expect(await service.hasDue(30, new Date())).toBe(false);
  });

  it('#923 U-7 — an account due is enough; organisations are not asked', async () => {
    const { service, asked } = probeHarness({ accountsDue: true, orgs: false });
    expect(await service.hasDue(30, new Date())).toBe(true);
    expect(asked).toEqual(['accounts']);
  });

  it('#923 U-8 — an organisation-side question that fails counts as yes (fails open)', async () => {
    const { service } = probeHarness({ accountsDue: false, orgs: new Error('connection reset') });
    expect(await service.hasDue(30, new Date())).toBe(true);
  });

  it('#923 U-9 — organizations switched off is re-thrown, not taken for an answer', async () => {
    const disabled = new ModuleDisabledError('organizations');
    const { service } = probeHarness({ accountsDue: false, orgs: disabled });
    await expect(service.hasDue(30, new Date())).rejects.toBe(disabled);
  });
});

/**
 * Issue #844 — step 3 of the cascade: the subject's audit history is erased
 * through the platform's `auditRedactionService`, after its organisation and
 * addresses are scrubbed and **before** the account step, so `anonymizedAt`
 * stays the one fact that says the subject is finished. A throw at step 3
 * leaves the account due, and the next tick finishes it.
 */
describe("CustomerDeletionService.sweep — the subject's audit history (issue #844)", () => {
  const ACCOUNT = '00000000-0000-4000-8000-000000844001';
  const PERSONAL_ORG = '00000000-0000-4000-8000-000000844002';
  const ADDRESS_LIVE = '00000000-0000-4000-8000-000000844003';
  const ADDRESS_DELETED = '00000000-0000-4000-8000-000000844004';

  function historyHarness(options: {
    personal: boolean;
    addressIds?: string[];
    redactFails?: Error;
  }) {
    const calls: string[] = [];
    const redactions: AuditRedactionInput[] = [];
    const addressQueries: Array<[string, { includeDeleted?: boolean } | undefined]> = [];
    const record = {
      id: ACCOUNT,
      organizationId: PERSONAL_ORG,
      email: 'subject@example.test',
      anonymizedAt: null,
    } as unknown as CustomerAccountRecord;
    const accountWrites = {
      listDueForAnonymization: async () => [record],
      listDueForHistoryRedaction: async () => [],
      // Issue #3585 — the rules version, written once the redaction succeeded.
      recordHistoryRedaction: async (_id: string, version: number) => {
        calls.push(`version:${version}`);
        return record;
      },
      anonymize: async () => {
        calls.push('account');
        return record;
      },
    } as unknown as CustomerAccountCommandPort;
    const personalOrganizations = {
      anonymizeIfOrphaned: async () => {
        calls.push('org');
        return options.personal ? ({ id: PERSONAL_ORG } as OrganizationRecord) : null;
      },
      listIncompletelyScrubbed: async () => [],
    } as unknown as PersonalOrganizationPort;
    const history: AnonymizedHistoryDeps = {
      redaction: {
        redact: async (input) => {
          calls.push('redact');
          redactions.push(input);
          if (options.redactFails) throw options.redactFails;
          return { rowsInScope: 1, rowsChanged: 1, markerWritten: true };
        },
      },
      addressReads: {
        listIdsForOrganization: async (organizationId, query) => {
          addressQueries.push([organizationId, query]);
          return options.addressIds ?? [];
        },
      },
      organizations: { findById: async () => null },
    };
    const service = new CustomerDeletionService(
      // The work list is the read port's since `specs/186-aggregate-ports/`.
      accountWrites as unknown as CustomerAccountReadPort,
      accountWrites,
      personalOrganizations,
      {} as CustomerAuthorityService,
      {
        anonymizeForOrganization: async () => {
          calls.push('addresses');
          return 0;
        },
      },
      async () => 365,
      {
        anonymizeForCustomerAccount: async () => {
          calls.push('carts');
          return 0;
        },
      },
      {
        anonymizeForRecipient: async () => {
          calls.push('emailDeliveries');
          return 0;
        },
      },
      history,
    );
    return { service, calls, redactions, addressQueries };
  }

  it('U-844-1 — redacts after every other scrub, and before the account; the rules version follows the redaction (#3585)', async () => {
    const { service, calls } = historyHarness({ personal: true });
    expect(await service.sweep(0, new Date())).toBe(1);
    expect(calls).toEqual([
      'org',
      'addresses',
      'carts',
      'emailDeliveries',
      'redact',
      `version:${HISTORY_REDACTION_RULES_VERSION}`,
      'account',
    ]);
  });

  it('U-844-2 — a personal subject names its account, organisation and every address (deleted ones too)', async () => {
    const { service, redactions, addressQueries } = historyHarness({
      personal: true,
      addressIds: [ADDRESS_LIVE, ADDRESS_DELETED],
    });
    await service.sweep(0, new Date());
    expect(addressQueries).toEqual([[PERSONAL_ORG, { includeDeleted: true }]]);
    expect(redactions).toEqual([
      {
        reason: 'anonymization',
        subject: { objectType: 'customer_account', objectId: ACCOUNT },
        // Owner ruling on #844: the IP and user agent of the rows it wrote itself.
        subjectActorAccountId: ACCOUNT,
        // Issue #3585: and of every row it caused, by the one rule, wherever it sits.
        subjectPersonalOrganizationId: PERSONAL_ORG,
        networkDetailsOutsideTargets: 'subject-caused',
        targets: [
          { objectType: 'customer_account', objectIds: [ACCOUNT], keepKeys: CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS },
          { objectType: 'organization', objectIds: [PERSONAL_ORG], keepKeys: ORGANIZATION_AUDIT_KEEP_KEYS },
          { objectType: 'address', objectIds: [ADDRESS_LIVE, ADDRESS_DELETED], keepKeys: ADDRESS_AUDIT_KEEP_KEYS },
        ],
      },
    ]);
  });

  it('U-844-2 — a company member names only its own account, and an empty target is left out', async () => {
    const { service, redactions, addressQueries } = historyHarness({ personal: false });
    await service.sweep(0, new Date());
    // The company organisation and its book are not the subject's: never asked for.
    expect(addressQueries).toEqual([]);
    expect(redactions.map((r) => r.targets)).toEqual([
      [{ objectType: 'customer_account', objectIds: [ACCOUNT], keepKeys: CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS }],
    ]);
    // A company is nobody's personal organization; the rows the member caused are still found.
    expect(redactions.map((r) => [r.subjectPersonalOrganizationId, r.networkDetailsOutsideTargets])).toEqual([
      [null, 'subject-caused'],
    ]);
  });

  it('U-844-3 — a failed redaction leaves the account un-anonymised, named in the error, for the next tick', async () => {
    const { service, calls } = historyHarness({ personal: true, redactFails: new Error('boom') });
    const error = await service.sweep(0, new Date()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toContain(ACCOUNT);
    // Issue #3585 — and its rules version is not written.
    expect(calls).toEqual(['org', 'addresses', 'carts', 'emailDeliveries', 'redact']);
  });
});

/**
 * Issue #3585 — an account anonymized under older redaction rules has its
 * history redacted again by the current ones. `customer_accounts` keeps the
 * rules version that last redacted an account's history; the sweep takes up
 * the anonymized accounts below {@link HISTORY_REDACTION_RULES_VERSION} in
 * bounded batches, and runs the history step and the version write only.
 */
describe('CustomerDeletionService.sweep — history redacted under older rules (issue #3585)', () => {
  const ORG = (id: string) => `00000000-0000-4000-8000-0000035850${id.slice(-2)}`;

  function reRedactionHarness(options: {
    stale: string[];
    due?: string[];
    company?: string[];
    liveMemberIn?: string[];
    redactFailsFor?: string;
  }) {
    const calls: string[] = [];
    const redactions: AuditRedactionInput[] = [];
    const listed: Array<[number, number]> = [];
    const record = (id: string, anonymizedAt: Date | null) =>
      ({
        id,
        organizationId: ORG(id),
        anonymizedAt,
        email: anonymizedAt ? `deleted+${id}@anonymized.invalid` : `${id}@example.test`,
      }) as unknown as CustomerAccountRecord;
    const accountWrites = {
      listDueForAnonymization: async () => (options.due ?? []).map((id) => record(id, null)),
      listDueForHistoryRedaction: async (version: number, limit: number) => {
        listed.push([version, limit]);
        return options.stale.map((id) => record(id, new Date('2025-02-03T04:05:06.000Z')));
      },
      listByOrganization: async (organizationId: string, query?: { activeOnly?: boolean }) => {
        calls.push(`members:${organizationId}:${query?.activeOnly === true ? 'active' : 'all'}`);
        const id = (options.liveMemberIn ?? []).find((acc) => ORG(acc) === organizationId);
        return id ? [record(`${id}-colleague`, null)] : [];
      },
      recordHistoryRedaction: async (id: string, version: number) => {
        calls.push(`version:${id}:${version}`);
        return record(id, new Date());
      },
      anonymize: async (id: string) => {
        calls.push(`account:${id}`);
        return record(id, new Date());
      },
    } as unknown as CustomerAccountCommandPort;
    const personalOrganizations = {
      anonymizeIfOrphaned: async (id: string) => {
        calls.push(`org:${id}`);
        return { id: ORG(id) } as OrganizationRecord;
      },
      listIncompletelyScrubbed: async () => [],
    } as unknown as PersonalOrganizationPort;
    const history: AnonymizedHistoryDeps = {
      redaction: {
        redact: async (input) => {
          calls.push(`redact:${input.subject.objectId}`);
          redactions.push(input);
          if (options.redactFailsFor === input.subject.objectId) throw new Error('redaction failed');
          return { rowsInScope: 0, rowsChanged: 0, markerWritten: false };
        },
      },
      addressReads: {
        listIdsForOrganization: async (organizationId) => {
          calls.push(`addresses-read:${organizationId}`);
          return [];
        },
      },
      // The read-only lookup: an organization anonymized long ago is still answered.
      organizations: {
        findById: async (id: string) => {
          calls.push(`org-read:${id}`);
          const company = (options.company ?? []).some((acc) => ORG(acc) === id);
          return { id, isPersonal: !company, deletedAt: new Date('2025-02-03T04:05:06.000Z') } as unknown as OrganizationRecord;
        },
      },
    };
    const service = new CustomerDeletionService(
      accountWrites as unknown as CustomerAccountReadPort,
      accountWrites,
      personalOrganizations,
      {} as CustomerAuthorityService,
      {
        anonymizeForOrganization: async (organizationId: string) => {
          calls.push(`addresses:${organizationId}`);
          return 0;
        },
      },
      async () => 365,
      {
        anonymizeForCustomerAccount: async (id: string) => {
          calls.push(`carts:${id}`);
          return 0;
        },
      },
      {
        anonymizeForRecipient: async (recipient: string) => {
          calls.push(`emailDeliveries:${recipient}`);
          return 0;
        },
      },
      history,
    );
    return { service, calls, redactions, listed };
  }

  const ACC_A = '00000000-0000-4000-8000-0000035851a1';
  const ACC_B = '00000000-0000-4000-8000-0000035851b2';
  const ACC_C = '00000000-0000-4000-8000-0000035851c3';

  it('U-3585-1 — asks for one bounded batch below the current rules version', async () => {
    const { service, listed } = reRedactionHarness({ stale: [] });
    expect(await service.sweep(0, new Date())).toBe(0);
    expect(HISTORY_REDACTION_RULES_VERSION).toBe(1);
    expect(listed).toEqual([[HISTORY_REDACTION_RULES_VERSION, HISTORY_REDACTION_BATCH_SIZE]]);
  });

  it('U-3585-2 — runs the history step and the version write only: no account write, no event, no e-mail, no cart, no organization scrub', async () => {
    const { service, calls, redactions } = reRedactionHarness({ stale: [ACC_A] });
    expect(await service.sweep(0, new Date())).toBe(1);
    expect(calls).toEqual([
      `org-read:${ORG(ACC_A)}`,
      `members:${ORG(ACC_A)}:active`,
      `addresses-read:${ORG(ACC_A)}`,
      `redact:${ACC_A}`,
      `version:${ACC_A}:${HISTORY_REDACTION_RULES_VERSION}`,
    ]);
    // The same input a fresh anonymization passes, so the current rules apply in full.
    expect(redactions).toEqual([
      {
        reason: 'anonymization',
        subject: { objectType: 'customer_account', objectId: ACC_A },
        subjectActorAccountId: ACC_A,
        subjectPersonalOrganizationId: ORG(ACC_A),
        networkDetailsOutsideTargets: 'subject-caused',
        targets: [
          { objectType: 'customer_account', objectIds: [ACC_A], keepKeys: CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS },
          { objectType: 'organization', objectIds: [ORG(ACC_A)], keepKeys: ORGANIZATION_AUDIT_KEEP_KEYS },
        ],
      },
    ]);
  });

  it('U-3585-3 — a company member, or a personal organization with a live member, names only the account', async () => {
    const { service, redactions } = reRedactionHarness({ stale: [ACC_A, ACC_B], company: [ACC_A], liveMemberIn: [ACC_B] });
    expect(await service.sweep(0, new Date())).toBe(2);
    expect(redactions.map((r) => [r.subject.objectId, r.subjectPersonalOrganizationId, r.targets.map((t) => t.objectType)])).toEqual([
      [ACC_A, null, ['customer_account']],
      [ACC_B, null, ['customer_account']],
    ]);
  });

  it('U-3585-4 — a failed redaction keeps that account’s version, does not stop the batch, and is named once at the end', async () => {
    const { service, calls } = reRedactionHarness({ stale: [ACC_A, ACC_B, ACC_C], redactFailsFor: ACC_B });
    const error = await service.sweep(0, new Date()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnonymizationSweepError);
    expect((error as AnonymizationSweepError).failures.map((f) => f.customerAccountId)).toEqual([ACC_B]);
    expect((error as AggregateError).message).toContain(ACC_B);
    expect((error as AggregateError).message).not.toContain(ACC_A);
    expect(calls.filter((c) => c.startsWith('version:'))).toEqual([
      `version:${ACC_A}:${HISTORY_REDACTION_RULES_VERSION}`,
      `version:${ACC_C}:${HISTORY_REDACTION_RULES_VERSION}`,
    ]);
  });

  it('U-3585-5 — an account the cascade already runs this tick is not redacted a second time', async () => {
    const { service, calls } = reRedactionHarness({ stale: [ACC_A], due: [ACC_A] });
    expect(await service.sweep(0, new Date())).toBe(1);
    expect(calls.filter((c) => c.startsWith('redact:'))).toEqual([`redact:${ACC_A}`]);
    expect(calls.filter((c) => c.startsWith('version:'))).toEqual([`version:${ACC_A}:${HISTORY_REDACTION_RULES_VERSION}`]);
    expect(calls).toContain(`account:${ACC_A}`);
  });
});

describe('CustomerDeletionService.hasDue — history redacted under older rules (issue #3585)', () => {
  function probe(options: { accountsDue: boolean; history: boolean; orgs: boolean }) {
    const asked: Array<[string, unknown]> = [];
    const accounts = {
      hasDueForAnonymization: async () => {
        asked.push(['accounts', null]);
        return options.accountsDue;
      },
      hasDueForHistoryRedaction: async (version: number) => {
        asked.push(['history', version]);
        return options.history;
      },
    } as unknown as CustomerAccountReadPort;
    const personalOrganizations = {
      hasIncompletelyScrubbed: async () => {
        asked.push(['organizations', null]);
        return options.orgs;
      },
    } as unknown as PersonalOrganizationPort;
    const service = new CustomerDeletionService(
      accounts,
      {} as CustomerAccountCommandPort,
      personalOrganizations,
      {} as CustomerAuthorityService,
      { anonymizeForOrganization: async () => 0 },
      async () => 365,
      { anonymizeForCustomerAccount: async () => 0 },
      { anonymizeForRecipient: async () => 0 },
      NO_HISTORY,
    );
    return { service, asked };
  }

  it('U-3585-6 — answers yes while a re-redaction backlog exists, asking with the current rules version', async () => {
    const { service, asked } = probe({ accountsDue: false, history: true, orgs: false });
    expect(await service.hasDue(30, new Date())).toBe(true);
    expect(asked).toEqual([
      ['accounts', null],
      ['history', HISTORY_REDACTION_RULES_VERSION],
    ]);
  });

  it('U-3585-7 — answers no when there is nothing on any side, so the idle tick enters no scope', async () => {
    const { service } = probe({ accountsDue: false, history: false, orgs: false });
    expect(await service.hasDue(30, new Date())).toBe(false);
  });
});

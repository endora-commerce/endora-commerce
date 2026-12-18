/**
 * Issue #2474 — the enrolment writes of {@link MfaEnrolmentService} run as
 * Commands. Each one records exactly one audit entry, through the Command Bus's
 * `recordWithin` on the write's own transaction, about the account
 * (`customer_account` / `admin_user`) — never a second entry about
 * `mfa_enrolment`, and never through a hand-written `record`.
 *
 * The entries name no secret (`specs/conventions/audit-state.md` §2, §6): not
 * the TOTP secret, its sealed form, a confirmation code, a recovery code or its
 * hash, nor the account label (the e-mail address) the secret is issued for.
 * Every state they record keeps to `MFA_ENROLMENT_AUDIT_KEYS`.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit
 * port; the EntityManager is an in-memory stand-in, because what is under test
 * is what the Command hands the bus, not SQL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Secret, TOTP } from 'otpauth';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import type { MfaSubjectRef } from '@endora-commerce/contracts';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import { MfaRecoveryCode } from '../entities/mfa-recovery-code.entity.js';
import { MFA_ENROLMENT_AUDIT_KEYS } from './mfa-enrolment-audit-state.js';
import { MfaEnrolmentService } from './mfa-enrolment-service.js';
import { hashRecoveryCode } from './recovery-codes.js';
import { SecretCipher } from './secret-cipher.js';

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const CUSTOMER = randomUUID();
const OTHER_CUSTOMER = randomUUID();
const LABEL = 's470@example.test';
const KEY = randomBytes(32).toString('base64');

type Row = Record<string, unknown>;

/** Enough of MikroORM's surface for the enrolment Commands, over two tables. */
class FakeEm {
  readonly tables = new Map<unknown, Row[]>([
    [MfaEnrolment, []],
    [MfaRecoveryCode, []],
  ]);

  #table(entity: unknown): Row[] {
    const table = this.tables.get(entity);
    if (!table) throw new Error('unexpected entity');
    return table;
  }

  #matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => row[key] === wanted);
  }

  rows<T>(entity: new () => T): T[] {
    return this.#table(entity) as T[];
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }

  persist(row: object): this {
    const table = this.#table(row.constructor);
    if (!table.includes(row as Row)) table.push(row as Row);
    return this;
  }

  remove(row: object): this {
    const table = this.#table(row.constructor);
    const index = table.indexOf(row as Row);
    if (index >= 0) table.splice(index, 1);
    return this;
  }

  async findOne(entity: unknown, where: Row): Promise<Row | null> {
    return this.#table(entity).find((row) => this.#matches(row, where)) ?? null;
  }

  async find(entity: unknown, where: Row): Promise<Row[]> {
    return this.#table(entity).filter((row) => this.#matches(row, where));
  }

  async count(entity: unknown, where: Row): Promise<number> {
    return (await this.find(entity, where)).length;
  }

  async nativeDelete(entity: unknown, where: Row): Promise<number> {
    const table = this.#table(entity);
    const doomed = table.filter((row) => this.#matches(row, where));
    for (const row of doomed) table.splice(table.indexOf(row), 1);
    if (entity === MfaEnrolment) {
      const ids = new Set(doomed.map((row) => row['id']));
      const codes = this.#table(MfaRecoveryCode);
      for (const code of codes.filter((row) => ids.has(row['enrolmentId']))) {
        codes.splice(codes.indexOf(code), 1);
      }
    }
    return doomed.length;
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
  const record = vi.fn(async () => {
    throw new Error('a Command records through recordWithin');
  });
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  const cipher = new SecretCipher(KEY);
  const service = new MfaEnrolmentService(() => em as never, cipher, commandBus);
  return { em, entries, record, service };
}

function run<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN, 'mfa enrolment Command test', fn);
}

function codeFor(secret: string, offsetMs = 0): string {
  return new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate({
    timestamp: Date.now() + offsetMs,
  });
}

const customer: MfaSubjectRef = { subjectType: 'customer', subjectId: CUSTOMER };
const admin: MfaSubjectRef = { subjectType: 'admin', subjectId: ADMIN };

/** Everything secret a run handed out or stored, as sentinels for `expectNoAuditValues`. */
function secretsOf(em: FakeEm, handedOut: readonly string[]): string[] {
  const enrolments = em.rows(MfaEnrolment);
  return [
    LABEL,
    ...handedOut,
    ...handedOut.map((code) => hashRecoveryCode(code)),
    ...enrolments.flatMap((row) => [
      row.secretCiphertext.toString('base64'),
      row.secretIv.toString('base64'),
      row.secretAuthTag.toString('base64'),
    ]),
    ...em.rows(MfaRecoveryCode).map((row) => row.codeHash),
  ];
}

describe('MfaEnrolmentService runs its writes as Commands (#2474)', () => {
  it('setup, activation, new recovery codes and disabling record one entry each, about the account', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(customer, LABEL));
    const confirmation = codeFor(secret);
    const { recoveryCodes } = await run(() => h.service.activate(customer, confirmation));
    const sealed = secretsOf(h.em, [secret, confirmation, ...recoveryCodes]);
    const { recoveryCodes: fresh } = await run(() => h.service.regenerateRecoveryCodes(customer));
    const regenerated = secretsOf(h.em, fresh);
    expect(await run(() => h.service.disable(customer))).toBe(true);

    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId])).toEqual([
      ['mfa.setup', 'customer_account', CUSTOMER],
      ['mfa.enabled', 'customer_account', CUSTOMER],
      ['mfa.recovery_codes_regenerated', 'customer_account', CUSTOMER],
      ['mfa.disabled', 'customer_account', CUSTOMER],
    ]);
    expect(h.record).not.toHaveBeenCalled();
    expectNoAuditValues(h.entries, [...sealed, ...regenerated]);
    expect(h.em.rows(MfaEnrolment)).toHaveLength(0);
    expect(h.em.rows(MfaRecoveryCode)).toHaveLength(0);
  });

  it('an administrator’s own enrolment is recorded about the admin user', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(admin, LABEL));
    await run(() => h.service.activate(admin, codeFor(secret)));
    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId])).toEqual([
      ['mfa.setup', 'admin_user', ADMIN],
      ['mfa.enabled', 'admin_user', ADMIN],
    ]);
  });

  it('a refused write records nothing and changes nothing', async () => {
    const h = harness();
    await run(() => h.service.setup(customer, LABEL));
    h.entries.length = 0;

    await expect(run(() => h.service.activate(customer, '000000'))).rejects.toMatchObject({
      statusCode: 401,
      code: 'MFA_INVALID_CODE',
    });
    await expect(run(() => h.service.regenerateRecoveryCodes(customer))).rejects.toMatchObject({
      statusCode: 400,
      code: 'MFA_NO_ACTIVE_ENROLMENT',
    });
    expect(h.entries).toEqual([]);
    expect(h.em.rows(MfaEnrolment).map((row) => row.status)).toEqual(['pending']);
    expect(h.em.rows(MfaRecoveryCode)).toHaveLength(0);
  });

  it('a second setup over an active enrolment is refused without an entry', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(customer, LABEL));
    await run(() => h.service.activate(customer, codeFor(secret)));
    h.entries.length = 0;
    await expect(run(() => h.service.setup(customer, LABEL))).rejects.toMatchObject({
      statusCode: 409,
      code: 'MFA_ALREADY_ENROLLED',
    });
    expect(h.entries).toEqual([]);
  });

  it('a reset records mfa.reset about the customer account, whether or not it removed anything', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(customer, LABEL));
    await run(() => h.service.activate(customer, codeFor(secret)));
    const sealed = secretsOf(h.em, [secret]);
    h.entries.length = 0;

    expect(await run(() => h.service.reset(customer))).toBe(true);
    expect(await run(() => h.service.reset(customer))).toBe(false);
    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId, entry.stateAfter])).toEqual([
      ['mfa.reset', 'customer_account', CUSTOMER, { affected: true }],
      ['mfa.reset', 'customer_account', CUSTOMER, { affected: false }],
    ]);
    expectNoAuditValues(h.entries, sealed);
  });

  it('a bulk reset records one mfa.reset per account it reset and one mfa.reset_bulk', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(customer, LABEL));
    await run(() => h.service.activate(customer, codeFor(secret)));
    h.entries.length = 0;

    const reset = await run(() =>
      h.service.resetCustomers([CUSTOMER, OTHER_CUSTOMER], { requested: 3, objectId: 'selection' }),
    );
    expect(reset).toEqual([CUSTOMER]);
    expect(h.entries.map((entry) => [entry.action, entry.objectType, entry.objectId, entry.stateAfter])).toEqual([
      ['mfa.reset', 'customer_account', CUSTOMER, { affected: true }],
      ['mfa.reset_bulk', 'customer_account', 'selection', { requested: 3, affected: 1, skipped: 2 }],
    ]);
  });

  it('records no key outside MFA_ENROLMENT_AUDIT_KEYS', async () => {
    const h = harness();
    const { secret } = await run(() => h.service.setup(customer, LABEL));
    await run(() => h.service.activate(customer, codeFor(secret)));
    await run(() => h.service.regenerateRecoveryCodes(customer));
    await run(() => h.service.disable(customer));
    await run(() => h.service.disable(customer));
    await run(() => h.service.reset(customer));
    await run(() => h.service.resetCustomers([CUSTOMER], { requested: 1, objectId: 'selection' }));

    expect(h.entries.length).toBeGreaterThanOrEqual(7);
    for (const entry of h.entries) {
      for (const key of [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})]) {
        expect(MFA_ENROLMENT_AUDIT_KEYS, `${entry.action}: ${key}`).toContain(key);
      }
    }
  });
});

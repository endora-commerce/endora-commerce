import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type CustomerAccountCommandPort, type CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
// The block has no published Command factory; a parent runs the module's own
// with the composed port's deps (as `organization-reads-within.test.ts` does).
import {
  makeBlockCustomerAccountCommand,
  type CustomerAccountLifecycleCommandDeps,
} from '../../../../packages/modules/customer_accounts/dist/backend/commands/customer-account-lifecycle.commands.js';
import { makeConvertToCompanyCommand } from '../../../../packages/modules/organizations/src/backend/commands/convert-to-company.command.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #1966 — the depletion guard of a block and a deletion
 * (`409 ORG_OWNER_DEPLETION`, `specs/186-aggregate-ports/` research R-17.2)
 * exempts a personal Organization's sole administrator. Whether the
 * Organization is personal is now read on the Command's transaction under a
 * share lock (`for share`), once the account is known to be an administrator.
 *
 * So a conversion to a company that holds the Organization's row is waited
 * for, and the guard then counts the company's administrators: the sole one is
 * refused. Read unlocked on another connection, as it was, the guard saw the
 * committed personal row and let the block through, leaving a company with no
 * administrator. A member's block reads nothing of the Organization and does
 * not wait.
 *
 * The other order (owner ruling on #1966): a conversion is refused while the
 * Organization has no active, unblocked Administrator. A block that started
 * first holds the Organization's row `for share`, so the conversion's
 * `for update` waits for the block to commit, then counts no unblocked
 * Administrator and is refused `no_active_administrator`.
 */
describe('the depletion guard waits for a concurrent conversion to a company (#1966)', () => {
  let h: BackendServerHandle;
  let port: CustomerAccountCommandPort;
  let bus: CommandBus;
  let reads: CustomerAccountReadPort;

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const committed = () => h.em().fork();

  async function personalOrganizationWith(kinds: ReadonlyArray<'administrator' | 'member'>): Promise<{ organizationId: string; accounts: string[] }> {
    const em = committed();
    const organizationId = randomUUID();
    await sql(
      em,
      `insert into "organizations"
         ("id","name","tax_id","is_personal","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Conversion lock', null, true, 'active', 'vat_exempt', '{}'::jsonb, ?, now(), now())`,
      [organizationId, `/${organizationId}/`],
    );
    const accounts: string[] = [];
    for (const kind of kinds) {
      const id = randomUUID();
      await sql(
        em,
        `insert into "customer_accounts"
           ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
         values (?, ?, ?, 'x', 'Ada', 'Lock',
                 (select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?), now(), now())`,
        [id, organizationId, `${id.slice(0, 8)}@conversion-lock.example`, organizationId, kind],
      );
      accounts.push(id);
    }
    return { organizationId, accounts };
  }

  /**
   * An open transaction that has converted the Organization to a company and
   * holds its row (`for update`) until `commit()` is called.
   */
  async function holdConversion(organizationId: string): Promise<{ commit: () => Promise<void> }> {
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const holder = committed().transactional(async (tem) => {
      await sql(tem, `select 1 from "organizations" where "id" = ? for update`, [organizationId]);
      await sql(tem, `update "organizations" set "is_personal" = false, "tax_id" = ? where "id" = ?`, [
        `CL${organizationId.replace(/-/g, '').slice(0, 12).toUpperCase()}`,
        organizationId,
      ]);
      taken();
      await released;
    });
    holder.catch(() => undefined);
    await lockTaken;
    return {
      commit: async () => {
        release();
        await holder;
      },
    };
  }

  function tracked<T>(promise: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
    let done = false;
    const p = promise.finally(() => {
      done = true;
    });
    p.catch(() => undefined);
    return { promise: p, settled: () => done };
  }

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: depletion against a conversion', fn);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    bus = h.container.resolve<CommandBus>('commandBus');
    reads = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it.each([
    ['block', (id: string) => port.block(id, {})],
    ['soft delete', (id: string) => port.softDelete(id)],
  ] as const)('a %s of the sole administrator waits for the conversion, then is refused 409 ORG_OWNER_DEPLETION', async (_name, write) => {
    const { organizationId, accounts } = await personalOrganizationWith(['administrator']);
    const conversion = await holdConversion(organizationId);

    const attempt = tracked(asWorker(() => write(accounts[0]!)));
    let settledWhileHeld: boolean;
    try {
      await pause(500);
      settledWhileHeld = attempt.settled();
    } finally {
      await conversion.commit();
    }
    // Read unlocked on another connection, the guard would have seen the
    // committed personal row and written by now.
    expect(settledWhileHeld).toBe(false);

    await expect(attempt.promise).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
    const [row] = await sql<{ blocked_at: Date | null; deleted_at: Date | null }>(
      committed(),
      `select "blocked_at", "deleted_at" from "customer_accounts" where "id" = ?`,
      [accounts[0]],
    );
    expect(row).toEqual({ blocked_at: null, deleted_at: null });
  });

  it('a member’s block reads nothing of the Organization and settles while its row is held', async () => {
    const { organizationId, accounts } = await personalOrganizationWith(['administrator', 'member']);
    const conversion = await holdConversion(organizationId);
    try {
      const blocked = await asWorker(() => port.block(accounts[1]!, {}));
      expect(blocked.blockedAt).toBeInstanceOf(Date);
    } finally {
      await conversion.commit();
    }
  });

  it('a conversion waits for a block of the sole administrator under way, then is refused no_active_administrator', async () => {
    const { organizationId, accounts } = await personalOrganizationWith(['administrator']);
    const deps = (port as unknown as { deps: CustomerAccountLifecycleCommandDeps }).deps;

    // The block runs as a child of a parent that holds its transaction open
    // after it, so the Organization's share lock is held.
    let blocked!: () => void;
    const blockWritten = new Promise<void>((resolve) => (blocked = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const block = asWorker(() =>
      bus.run<unknown>({
        action: 'test.depletion_conversion_lock.parent',
        objectType: 'organization',
        objectId: randomUUID(),
        run: async ({ run }) => {
          await run!(makeBlockCustomerAccountCommand(deps, { customerAccountId: accounts[0]!, reason: null }) as Command<unknown>);
          blocked();
          await released;
          return { result: null, skipAudit: true };
        },
      }),
    );
    block.catch(() => undefined);
    await blockWritten;

    const conversion = tracked(
      asWorker(() =>
        bus.run(
          makeConvertToCompanyCommand(
            { accounts: reads },
            {
              organizationId,
              input: {
                name: 'Conversion lock company',
                taxId: `CR${organizationId.replace(/-/g, '').slice(0, 12).toUpperCase()}`,
                registeredAddress: { street: 'ul. Firmowa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
                vatStatus: 'vat_payer',
              },
            },
          ),
        ),
      ),
    );
    let settledWhileHeld: boolean;
    try {
      await pause(500);
      settledWhileHeld = conversion.settled();
    } finally {
      release();
      await block;
    }
    expect(settledWhileHeld).toBe(false);

    await expect(conversion.promise).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ORGANIZATION_CONVERSION_REFUSED,
      details: { code: 'no_active_administrator' },
    });
    const [org] = await sql<{ is_personal: boolean }>(committed(), `select "is_personal" from "organizations" where "id" = ?`, [
      organizationId,
    ]);
    expect(org!.is_personal).toBe(true);
  });
});

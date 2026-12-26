/**
 * A demo reset and the files of the demo organisation's return-case
 * attachments (issue #2700).
 *
 * The reset deletes the attachment rows itself, in raw SQL, before the cases
 * their restricting foreign key protects (#2715). It reads the files first and
 * returns them, for the dispatcher to remove after the commit
 * (`demo-reset-after-use.test.ts` runs that whole path). It also deletes the demo organisation's unclaimed uploads — rows with
 * no case and an expiry — which the cases' predicate never reached.
 *
 * Over a real database, inside a transaction this file rolls back: the
 * composition is the public one, built with `organizations` the only module
 * present, so the withdrawal of what using the demo left behind runs and every
 * composition step whose modules are absent is a reported skip.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoComposition } from '@endora-commerce/demo-composition';
import type { DemoCompositionResult } from '@endora-commerce/platform/demo';

import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/** The demo organisation's tax id — `organizations`' own demo row is keyed on it. */
const DEMO_ORG_TAX_ID = 'PL5210000099';
/** The organisation standing in for a real customer on the same instance: a tax id of its own. */
const realOrgTaxId = (): string => `PL${randomBytes(5).toString('hex').toUpperCase()}`;

const RETURNS = 'return cases of the demo organisation';
const IN_A_DAY = new Date(Date.now() + 24 * 60 * 60 * 1000);

interface NotNullColumn {
  readonly column_name: string;
  readonly data_type: string;
  readonly character_maximum_length: number | null;
}

describe('a demo reset and the return-case attachment files (issue #2700)', () => {
  let db: TestDb;
  let em: EntityManager;
  let channelId: string;

  beforeAll(async () => {
    db = await setupTestDb();
    channelId = db.systemDefaultChannelId;
  });
  beforeEach(async () => {
    em = await db.beginTx();
  });
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  /** A value for a `NOT NULL` column with no default that nobody gave one. */
  function filler(column: NotNullColumn): unknown {
    switch (column.data_type) {
      case 'uuid':
        return randomUUID();
      case 'character varying':
      case 'text':
      case 'character': {
        const value = `u${randomBytes(8).toString('hex')}`;
        return column.character_maximum_length === null
          ? value
          : value.slice(0, column.character_maximum_length);
      }
      case 'integer':
      case 'smallint':
      case 'bigint':
        return 1;
      case 'numeric':
        return '0';
      case 'boolean':
        return false;
      case 'jsonb':
      case 'json':
        return '{}';
      case 'timestamp with time zone':
      case 'timestamp without time zone':
      case 'date':
        return new Date();
      default:
        throw new Error(`no filler for ${column.column_name} (${column.data_type})`);
    }
  }

  /** Inserts one row, filling every other `NOT NULL` column without a default. */
  async function add(table: string, given: Record<string, unknown>): Promise<string> {
    const required = await em.execute<NotNullColumn[]>(
      `select column_name, data_type, character_maximum_length
         from information_schema.columns
        where table_schema = current_schema() and table_name = ?
          and is_nullable = 'NO' and column_default is null`,
      [table],
    );
    expect(required.length, `no table '${table}'`).toBeGreaterThan(0);
    const row: Record<string, unknown> = { id: randomUUID() };
    for (const column of required) {
      if (!(column.column_name in row)) row[column.column_name] = filler(column);
    }
    Object.assign(row, given);
    const names = Object.keys(row);
    await em.execute(
      `insert into "${table}" (${names.map((name) => `"${name}"`).join(', ')})
       values (${names.map(() => '?').join(', ')})`,
      names.map((name) => row[name]),
    );
    return row['id'] as string;
  }

  /** An organisation, one of its accounts, and one complaint with no platform order. */
  async function customer(
    taxId: string,
  ): Promise<{ organizationId: string; customerAccountId: string; caseId: string }> {
    // Another file on the run database may have left an organisation under this
    // tax id; inside this transaction, the one written here is the only one.
    await em.execute(
      `update organizations set tax_id = ? where tax_id = ?`,
      [`X${randomBytes(6).toString('hex').toUpperCase()}`, taxId],
    );
    const organizationId = await add('organizations', { tax_id: taxId, parent_id: null });
    // An organisation is given its member role by the database itself.
    const roles = await em.execute<{ id: string }[]>(
      `select id from organization_roles where organization_id = ? and kind = 'member'`,
      [organizationId],
    );
    expect(roles).toHaveLength(1);
    const customerAccountId = await add('customer_accounts', {
      organization_id: organizationId,
      organization_role_id: roles[0]!.id,
      email: `u${randomBytes(6).toString('hex')}@reset.example`,
    });
    const caseId = await add('return_cases', {
      kind: 'complaint',
      order_id: null,
      purchase_date: new Date(),
      organization_id: organizationId,
      customer_account_id: customerAccountId,
      sales_channel_id: channelId,
    });
    return { organizationId, customerAccountId, caseId };
  }

  async function attachment(columns: Record<string, unknown>): Promise<string> {
    return add('return_case_attachments', columns);
  }

  async function stillThere(ids: readonly string[]): Promise<string[]> {
    const rows = await em.execute<{ id: string }[]>(
      `select id from return_case_attachments where id in (${ids.map(() => '?').join(', ')})`,
      [...ids],
    );
    return rows.map((row) => row.id).sort();
  }

  async function reset(): Promise<DemoCompositionResult> {
    const composition = createDemoComposition({
      em,
      isPresent: (moduleId) => moduleId === 'organizations',
    });
    return composition.withdraw();
  }

  it('returns every stored file its rows named, and reports them per backend and key prefix', async () => {
    const demo = await customer(DEMO_ORG_TAX_ID);
    const own = `returns/${demo.organizationId}/`;
    const stored = (backend: string, prefix: string) => ({
      storage_backend: backend,
      storage_locator: `${prefix}${randomUUID()}`,
    });
    const ofTheCase = { return_case_id: demo.caseId, organization_id: demo.organizationId };
    const mine = [stored('local', own), stored('local', own), stored('local', own)];
    const guests = stored('s3', 'returns/guest/');
    // Two files of the demo buyer's case, and a guest's file on it.
    await attachment({ ...ofTheCase, ...mine[0] });
    await attachment({ ...ofTheCase, ...mine[1] });
    await attachment({
      ...ofTheCase,
      organization_id: null,
      uploaded_by_guest: true,
      ...guests,
    });
    // An unclaimed upload of the demo organisation.
    await attachment({
      return_case_id: null,
      expires_at: IN_A_DAY,
      organization_id: demo.organizationId,
      customer_account_id: demo.customerAccountId,
      ...mine[2],
    });
    // A legacy row linked to a media-library asset: no file of this module's.
    await attachment({
      ...ofTheCase,
      asset_id: randomUUID(),
      storage_backend: null,
      storage_locator: null,
    });

    const { applied, storedFiles } = await reset();

    expect(storedFiles).toHaveLength(1);
    expect(storedFiles![0]).toMatchObject({ moduleId: 'returns', port: 'returnStoredFilePort' });
    expect(storedFiles![0]!.files.map((file) => `${file.backend} ${file.locator}`).sort()).toEqual(
      [...mine, guests].map((file) => `${file.storage_backend} ${file.storage_locator}`).sort(),
    );
    expect(applied.find((step) => step.startsWith(RETURNS))).toBe(
      `${RETURNS}; 4 attachment files to remove from storage: ` +
        `local returns/${demo.organizationId}/ 3 (1 unclaimed upload), s3 returns/guest/ 1`,
    );
  });

  it("deletes the demo organisation's unclaimed uploads, and nobody else's", async () => {
    const demo = await customer(DEMO_ORG_TAX_ID);
    const real = await customer(realOrgTaxId());
    const demoUpload = await attachment({
      return_case_id: null,
      expires_at: IN_A_DAY,
      organization_id: demo.organizationId,
      customer_account_id: demo.customerAccountId,
      storage_backend: 'local',
      storage_locator: `returns/${demo.organizationId}/${randomUUID()}`,
    });
    const realUpload = await attachment({
      return_case_id: null,
      expires_at: IN_A_DAY,
      organization_id: real.organizationId,
      customer_account_id: real.customerAccountId,
      storage_backend: 'local',
      storage_locator: `returns/${real.organizationId}/${randomUUID()}`,
    });
    const guestUpload = await attachment({
      return_case_id: null,
      expires_at: IN_A_DAY,
      organization_id: null,
      guest_session_id: randomUUID(),
      uploaded_by_guest: true,
      storage_backend: 'local',
      storage_locator: `returns/guest/${randomUUID()}`,
    });
    const realFile = await attachment({
      return_case_id: real.caseId,
      organization_id: real.organizationId,
      storage_backend: 'local',
      storage_locator: `returns/${real.organizationId}/${randomUUID()}`,
    });

    await reset();

    expect(await stillThere([demoUpload, realUpload, guestUpload, realFile])).toEqual(
      [realUpload, guestUpload, realFile].sort(),
    );
  });

  it('reports the section by its name alone when the demo left no file in storage', async () => {
    const demo = await customer(DEMO_ORG_TAX_ID);
    await attachment({
      return_case_id: demo.caseId,
      organization_id: demo.organizationId,
      asset_id: randomUUID(),
      storage_locator: null,
      storage_backend: null,
    });

    const { applied, storedFiles } = await reset();
    expect(applied).toContain(RETURNS);
    expect(storedFiles).toBeUndefined();
  });
});

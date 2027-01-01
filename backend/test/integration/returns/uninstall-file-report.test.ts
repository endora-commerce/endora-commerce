import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ModuleUninstallHook } from '@endora-commerce/contracts';
import * as returnsManifest from '@endora-commerce/mod-returns';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2701 — a hard uninstall of `returns` drops `return_case_attachments`,
 * and the files those rows point at stay in object storage. The module's
 * `uninstallHook` deletes none of them: on a hard uninstall it reports how many
 * remain, per storage backend, under which key prefix, with a sample of keys.
 * A soft uninstall keeps the rows, so it reports nothing.
 *
 * The hook is called directly, as the carrier fixture's hard-uninstall half is
 * (`_lifecycle/carrier-seed-install-hook.integration.test.ts`): the
 * orchestrator's uninstall also reverts migrations and removes settings, and
 * neither is this hook's subject. The orchestrator runs the hook before the
 * migrations' `down()`, so the rows are still there when it reads them.
 *
 * The rows carry a storage backend code of this file's own, so the report line
 * this file asserts on counts its rows and nobody else's. An attached row names
 * a case id with no `return_cases` row: that reference is checked at commit
 * (`deferrable initially deferred`), and every case here is rolled back.
 */

const hook = (returnsManifest as Record<string, unknown>)['uninstallHook'] as ModuleUninstallHook | undefined;

interface CapturedLog {
  readonly info: string[];
  readonly warn: string[];
  readonly error: string[];
}

function capture(): { log: { info(m: string): void; warn(m: string): void; error(m: string): void }; seen: CapturedLog } {
  const seen: CapturedLog = { info: [], warn: [], error: [] };
  return {
    seen,
    log: {
      info: (m) => seen.info.push(m),
      warn: (m) => seen.warn.push(m),
      error: (m) => seen.error.push(m),
    },
  };
}

describe('returns uninstallHook — the stored files a hard uninstall leaves behind', () => {
  let db: TestDb;
  /** A backend code no other file writes, so the report line for it is this file's alone. */
  const backend = `t${randomUUID().slice(0, 8)}`;
  const organizationId = randomUUID();

  beforeAll(async () => {
    db = await setupTestDb();
  }, 60_000);

  beforeEach(async () => {
    await db.beginTx();
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  afterAll(async () => {
    await db.close();
  });

  async function insertAttachment(row: {
    returnCaseId: string | null;
    organizationId: string | null;
    locator: string | null;
    assetId?: string;
    guestSessionId?: string;
  }): Promise<string> {
    const id = randomUUID();
    await db.em().execute(
      `insert into "return_case_attachments"
         ("id", "return_case_id", "asset_id", "organization_id", "customer_account_id", "guest_session_id",
          "storage_backend", "storage_locator", "expires_at", "created_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, now())`,
      [
        id,
        row.returnCaseId,
        row.assetId ?? null,
        row.organizationId,
        row.guestSessionId ? null : randomUUID(),
        row.guestSessionId ?? null,
        row.locator === null ? null : backend,
        row.locator,
        row.returnCaseId === null ? new Date(Date.now() + 86_400_000) : null,
      ],
    );
    return id;
  }

  async function seedFiles(): Promise<{ locators: string[]; ids: string[] }> {
    const attachedId = randomUUID();
    const guestId = randomUUID();
    const unclaimedId = randomUUID();
    const locators = [
      `returns/${organizationId}/${attachedId}`,
      `returns/guest/${guestId}`,
      `returns/${organizationId}/${unclaimedId}`,
    ];
    const ids = [
      await insertAttachment({ returnCaseId: randomUUID(), organizationId, locator: locators[0]! }),
      await insertAttachment({
        returnCaseId: randomUUID(),
        organizationId: null,
        locator: locators[1]!,
        guestSessionId: randomUUID(),
      }),
      // An unclaimed upload: no case yet, an expiry set.
      await insertAttachment({ returnCaseId: null, organizationId, locator: locators[2]! }),
      // A legacy row links a media-library asset and has no file of its own here.
      await insertAttachment({ returnCaseId: randomUUID(), organizationId, locator: null, assetId: randomUUID() }),
    ];
    return { locators, ids };
  }

  async function rowsLeft(ids: readonly string[]): Promise<number> {
    const rows = await db
      .em()
      .execute<{ n: number }[]>(
        `select count(*)::int as n from "return_case_attachments" where "id" in (${ids.map(() => '?').join(', ')})`,
        [...ids],
      );
    // count(*) always answers one row; a missing row is a broken query, not zero.
    expect(rows).toHaveLength(1);
    return rows[0]!.n;
  }

  it('is declared by the returns manifest', () => {
    expect(typeof hook).toBe('function');
  });

  it('on a hard uninstall reports the files left per backend, with the key prefix, the counts and a sample, and deletes nothing', async () => {
    const { locators, ids } = await seedFiles();
    const { log, seen } = capture();

    await hook!({
      em: db.em(),
      redis: undefined,
      log,
      module: { id: 'returns', version: returnsManifest.manifest.version },
      hard: true,
    });

    const line = seen.warn.find((m) => m.includes(`'${backend}'`));
    expect(line, seen.warn.join('\n')).toBeDefined();
    expect(line).toContain(`key prefix 'returns/'`);
    expect(line).toContain('3 file(s)');
    expect(line).toContain('1 unclaimed upload(s)');
    expect(line).toContain('returns/<organizationId>/<attachmentId>');
    expect(line).toContain('returns/guest/<attachmentId>');
    // A sample, not the whole list: at most three keys, every one a key this file wrote.
    const sample = locators.filter((locator) => line!.includes(locator));
    expect(sample.length).toBeGreaterThan(0);
    expect(sample.length).toBeLessThanOrEqual(3);
    expect(seen.error).toEqual([]);

    // Report only: every row, and so every file it points at, is still there.
    expect(await rowsLeft(ids)).toBe(ids.length);
  });

  it('on a soft uninstall reports nothing and keeps every row', async () => {
    const { ids } = await seedFiles();
    const { log, seen } = capture();

    await hook!({
      em: db.em(),
      redis: undefined,
      log,
      module: { id: 'returns', version: returnsManifest.manifest.version },
      hard: false,
    });

    expect(seen).toEqual({ info: [], warn: [], error: [] });
    expect(await rowsLeft(ids)).toBe(ids.length);
  });
});

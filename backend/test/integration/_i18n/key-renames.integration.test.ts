import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { insertOverride } from '../../helpers/i18n-override-composition.js';

/**
 * Spec 206 WP-9, T091 (FR-071) — a module renames keys and ships
 * `i18n/renames.json`; on reconcile the operator's overrides follow, each move
 * one audited `i18n.translation_override.renamed` Command run by the system.
 *
 * The fixture module ships two versions of its bundles. v2 renames:
 *
 *   | v1 key      | renames.json → | v2 has the target | expected                                         |
 *   | old.title   | order.title    | yes               | moved, audited                                    |
 *   | old.count   | order.lines    | yes (a group)     | moved as a group, audited                         |
 *   | old.gone    | order.gone     | no                | left at the old key, `orphaned`                   |
 *   | old.taken   | taken.target   | yes, overridden   | left at the old key, `orphaned`; target untouched |
 *
 * The reconcile path is `adminI18nReconciler.install`, the composed module's
 * one-module reconcile. It is not what `module:install` runs: the install
 * lifecycle participant refreshes the bundles only, and the renames follow at
 * the next boot composition or `i18n:reload` (spec 206 FR-071, amended — issue
 * #2483), which `key-renames-reconcile.integration.test.ts` and
 * `cli-reload.integration.test.ts` drive.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../../fixtures/_i18n_renames');
const V1 = join(FIXTURES, 'rename_module');
const V2 = join(FIXTURES, 'rename_module_v2');
const MODULE_ID = `i18n_rename_${Date.now()}`;

interface Reconciler {
  install(args: { moduleId: string; modulePath: string; bundlesDir: string }): Promise<{ installed: string[] }>;
  remove(moduleId: string): Promise<{ removed: number }>;
}

describe('key renames follow the overrides on adminI18nReconciler.install (spec 206 WP-9)', () => {
  let h: BackendServerHandle;

  async function rows(): Promise<Record<string, { id: string; status: string; revision: number; forms: Record<string, string> }>> {
    const found = (await h.em().execute(
      `select "id", "key", "status", "revision", "forms" from "translation_overrides" where "namespace" = ?`,
      [MODULE_ID],
    )) as Array<{ id: string; key: string; status: string; revision: number; forms: Record<string, string> }>;
    return Object.fromEntries(found.map(({ key, ...row }) => [key, row]));
  }

  async function auditOf(objectId: string) {
    return (await h.em().execute(
      `select "action", "actor_admin_user_id", "state_before", "state_after" from "audit_log_entries" ` +
        `where "object_id" = ? order by "acted_at"`,
      [objectId],
    )) as Array<{ action: string; actor_admin_user_id: string | null; state_before: Record<string, any>; state_after: Record<string, any> }>;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await new I18nService({ em: h.em }).installBundlesForModule(MODULE_ID, V1, 'i18n', h.em());
    const em = h.em();
    await insertOverride(em, { namespace: MODULE_ID, key: 'old.title', language: 'pl', forms: { other: 'Zlecenie' } });
    await insertOverride(em, {
      namespace: MODULE_ID,
      key: 'old.count',
      language: 'pl',
      shape: 'plural',
      forms: { one: '{count} rzecz', few: '{count} rzeczy', many: '{count} rzeczy', other: '{count} rzeczy' },
    });
    await insertOverride(em, { namespace: MODULE_ID, key: 'old.gone', language: 'pl', forms: { other: 'Zniknie' } });
    await insertOverride(em, { namespace: MODULE_ID, key: 'old.taken', language: 'pl', forms: { other: 'Stare' } });
    await insertOverride(em, { namespace: MODULE_ID, key: 'taken.target', language: 'pl', forms: { other: 'Nowe' } });
  });

  afterAll(async () => {
    if (h) {
      await h.em().execute(`delete from "translation_overrides" where "namespace" = ?`, [MODULE_ID]);
      await h.em().execute(`delete from "translation_bundles" where "module_id" = ?`, [MODULE_ID]);
      await teardownBackendServer(h);
    }
  });

  it('moves each override whose renamed key exists, and leaves the others orphaned', async () => {
    const before = await rows();
    const reconciler = h.container.resolve('adminI18nReconciler') as Reconciler;
    await reconciler.install({ moduleId: MODULE_ID, modulePath: V2, bundlesDir: 'i18n' });

    const after = await rows();
    expect(Object.keys(after).sort()).toEqual(['old.gone', 'old.taken', 'order.lines', 'order.title', 'taken.target']);
    // A move keeps the row and its text; its revision moves on.
    expect(after['order.title']!.id).toBe(before['old.title']!.id);
    expect(after['order.title']!.forms).toEqual({ other: 'Zlecenie' });
    expect(after['order.title']!.revision).toBe(before['old.title']!.revision + 1);
    expect(after['order.title']!.status).not.toBe('orphaned');
    expect(after['order.lines']!.id).toBe(before['old.count']!.id);
    expect(after['order.lines']!.status).not.toBe('orphaned');

    expect(after['old.gone']!.status).toBe('orphaned');
    expect(after['old.taken']!.status).toBe('orphaned');
    expect(after['taken.target']).toMatchObject({ id: before['taken.target']!.id, forms: { other: 'Nowe' }, revision: 1 });
  });

  it('audits each move as i18n.translation_override.renamed by the system, with the key before and after', async () => {
    const after = await rows();
    const audit = (await auditOf(after['order.title']!.id)).filter((entry) => entry.action === 'i18n.translation_override.renamed');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_admin_user_id).toBeNull();
    expect(audit[0]!.state_before).toMatchObject({ namespace: MODULE_ID, key: 'old.title', forms: { other: 'Zlecenie' } });
    expect(audit[0]!.state_after).toMatchObject({ namespace: MODULE_ID, key: 'order.title', forms: { other: 'Zlecenie' } });
    expect(audit[0]!.state_after['changedFields']).toEqual(expect.arrayContaining(['key']));
    expect((await auditOf(after['old.gone']!.id)).some((entry) => entry.action === 'i18n.translation_override.renamed')).toBe(false);
  });

  it('does nothing more when the same bundles are reconciled again', async () => {
    const before = await rows();
    const reconciler = h.container.resolve('adminI18nReconciler') as Reconciler;
    await reconciler.install({ moduleId: MODULE_ID, modulePath: V2, bundlesDir: 'i18n' });
    expect(await rows()).toEqual(before);
  });
});

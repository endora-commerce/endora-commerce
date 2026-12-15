import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModuleLifecycleRegistryEntry } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { lifecycleParticipant } from '@endora-commerce/mod-i18n';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { insertOverride } from '../../helpers/i18n-override-composition.js';

/**
 * Issue #2483 (spec 206 FR-041, FR-071) — `lifecycleParticipant.onModuleInstalled`
 * (the path `module:install` runs) must leave overrides and running backends
 * in the same state as `i18n:reload`:
 *   1. `renames.json` applied with audited `i18n.translation_override.renamed` Commands;
 *   2. override statuses re-derived (`base_changed`, `incompatible`, `orphaned`);
 *   3. snapshot reset published on `b2b:_i18n:translations-changed`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const RENAME_FIXTURES = resolve(here, '../../fixtures/_i18n_renames');
const RENAME_V1 = join(RENAME_FIXTURES, 'rename_module');
const RENAME_V2 = join(RENAME_FIXTURES, 'rename_module_v2');
const WORDING_FIXTURES = resolve(here, '../../fixtures/_i18n_overrides');
const WORDING_V1 = join(WORDING_FIXTURES, 'wording_module');
const WORDING_V2 = join(WORDING_FIXTURES, 'wording_module_v2');

const RENAME_MODULE_ID = `i18n_install_rename_${Date.now()}`;
const WORDING_MODULE_ID = `i18n_install_wording_${Date.now()}`;

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const noopLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

describe('module:install lifecycle participant i18n reconcile (issue #2483)', () => {
  let h: BackendServerHandle;
  let sub: Redis;
  const receivedMessages: Array<Record<string, unknown>> = [];
  const resetWaiters = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  const waitForReset = (): Promise<void> => {
    if (receivedMessages.some((message) => message['reset'] === true)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          resetWaiters.delete(waiter);
          reject(new Error('Timed out waiting for the i18n snapshot reset'));
        }, 5_000),
      };
      resetWaiters.add(waiter);
    });
  };

  const moduleEntries = (moduleId: string, modulePath: string): ModuleLifecycleRegistryEntry[] => [
    {
      manifest: {
        id: moduleId,
        name: moduleId,
        version: '2.0.0',
        description: moduleId,
        i18n: { bundlesDir: 'i18n' },
      },
      modulePath,
      origin: 'package',
    },
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    sub = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    await sub.subscribe('b2b:_i18n:translations-changed');
    sub.on('message', (_channel, message) => {
      try {
        const parsed = JSON.parse(message) as Record<string, unknown>;
        receivedMessages.push(parsed);
        if (parsed['reset'] === true) {
          for (const waiter of resetWaiters) {
            clearTimeout(waiter.timer);
            waiter.resolve();
          }
          resetWaiters.clear();
        }
      } catch {
        // ignore malformed test messages
      }
    });

    const em = h.em();
    await new I18nService({ em: h.em }).installBundlesForModule(RENAME_MODULE_ID, RENAME_V1, 'i18n', em);
    await insertOverride(em, {
      namespace: RENAME_MODULE_ID,
      key: 'old.title',
      language: 'pl',
      forms: { other: 'Zlecenie' },
      baseHash: sha256('Order'),
    });
    await insertOverride(em, {
      namespace: RENAME_MODULE_ID,
      key: 'old.gone',
      language: 'pl',
      forms: { other: 'Zniknie' },
      baseHash: sha256('Removed in the next version'),
    });

    await new I18nService({ em: h.em }).installBundlesForModule(WORDING_MODULE_ID, WORDING_V1, 'i18n', em);
    await insertOverride(em, {
      namespace: WORDING_MODULE_ID,
      key: 'order.shipped',
      language: 'pl',
      forms: { other: 'Wysłaliśmy zamówienie {number}' },
      baseHash: sha256('Zamówienie {number} zostało wysłane'),
    });
    await insertOverride(em, {
      namespace: WORDING_MODULE_ID,
      key: 'order.greeting',
      language: 'pl',
      forms: { other: 'Cześć, {name}' },
      baseHash: sha256('Dzień dobry, {name}'),
    });
  });

  afterAll(async () => {
    sub?.disconnect();
    if (h) {
      await h.em().execute(`delete from "translation_overrides" where "namespace" in (?, ?)`, [
        RENAME_MODULE_ID,
        WORDING_MODULE_ID,
      ]);
      await h.em().execute(`delete from "translation_bundles" where "module_id" in (?, ?)`, [
        RENAME_MODULE_ID,
        WORDING_MODULE_ID,
      ]);
      await teardownBackendServer(h);
    }
  });

  it('applies renames (with audit), marks removed keys orphaned, and publishes a snapshot reset', async () => {
    receivedMessages.length = 0;
    const beforeRows = (await h.em().execute(
      `select "id", "key", "revision" from "translation_overrides" where "namespace" = ?`,
      [RENAME_MODULE_ID],
    )) as Array<{ id: string; key: string; revision: number }>;
    const oldTitleId = beforeRows.find((r) => r.key === 'old.title')!.id;

    const redis = h.container.resolve('redis') as Redis;
    const commandBus = h.container.resolve('commandBus') as Pick<CommandBus, 'run'>;
    const salesChannelResolutionPort = h.salesChannels.resolver;

    await lifecycleParticipant.onModuleInstalled({
      moduleId: RENAME_MODULE_ID,
      manifest: {
        id: RENAME_MODULE_ID,
        name: 'Rename fixture',
        version: '2.0.0',
        description: 'Rename fixture',
        i18n: { bundlesDir: 'i18n' },
      } as never,
      modulePath: RENAME_V2,
      em: h.em(),
      log: noopLog,
      redis,
      commandBus,
      salesChannelResolutionPort,
      moduleEntries: moduleEntries(RENAME_MODULE_ID, RENAME_V2),
    } as never);

    await waitForReset();

    const afterRows = (await h.em().execute(
      `select "id", "key", "status", "revision", "forms" from "translation_overrides" where "namespace" = ?`,
      [RENAME_MODULE_ID],
    )) as Array<{ id: string; key: string; status: string; revision: number; forms: Record<string, string> }>;
    const byKey = Object.fromEntries(afterRows.map((r) => [r.key, r]));

    expect(Object.keys(byKey).sort()).toEqual(['old.gone', 'order.title']);
    expect(byKey['order.title']!.id).toBe(oldTitleId);
    expect(byKey['order.title']!.revision).toBe(2);
    expect(byKey['old.gone']!.status).toBe('orphaned');

    const audit = (await h.em().execute(
      `select "action", "actor_admin_user_id", "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'i18n.translation_override.renamed'`,
      [oldTitleId],
    )) as Array<{ action: string; actor_admin_user_id: string | null }>;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_admin_user_id).toBeNull();

    expect(receivedMessages.some((msg) => msg['reset'] === true)).toBe(true);
  });

  it('re-derives override statuses (base_changed and incompatible) after bundle upgrade', async () => {
    const redis = h.container.resolve('redis') as Redis;
    receivedMessages.length = 0;
    const commandBus = h.container.resolve('commandBus') as Pick<CommandBus, 'run'>;
    const salesChannelResolutionPort = h.salesChannels.resolver;

    await lifecycleParticipant.onModuleInstalled({
      moduleId: WORDING_MODULE_ID,
      manifest: {
        id: WORDING_MODULE_ID,
        name: 'Wording fixture',
        version: '2.0.0',
        description: 'Wording fixture',
        i18n: { bundlesDir: 'i18n' },
      } as never,
      modulePath: WORDING_V2,
      em: h.em(),
      log: noopLog,
      redis,
      commandBus,
      salesChannelResolutionPort,
      moduleEntries: moduleEntries(WORDING_MODULE_ID, WORDING_MODULE_V2),
    } as never);

    await waitForReset();

    const rows = (await h.em().execute(
      `select "key", "status" from "translation_overrides" where "namespace" = ?`,
      [WORDING_MODULE_ID],
    )) as Array<{ key: string; status: string }>;
    const statusByKey = Object.fromEntries(rows.map((r) => [r.key, r.status]));

    expect(statusByKey['order.shipped']).toBe('base_changed');
    expect(statusByKey['order.greeting']).toBe('incompatible');
  });
});

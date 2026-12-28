import type { EntityManager } from '@mikro-orm/postgresql';
import {
  TRANSLATIONS_CHANGED_EVENT,
  type AdminI18nTranslatePort,
  type PermissionReadPort,
  type TranslateOptions,
  type TranslationsChangedEventPayload,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { registerModule } from '../index.js';
import { ADMIN_ACTIONS_CACHE_TTL_MS, AdminActionsService } from './admin-actions-service.js';

/**
 * Spec 206, FR-055 — the palette is a cache derived from translated text, so
 * an operator's override must reach it without a restart.
 *
 * `_i18n` announces `i18n.translations.changed` in every process after an
 * override commits or a reconcile moves wording. The palette caches instance
 * wording only (it is an admin surface, research R16), so it drops its
 * snapshots on an `instance` change and ignores a `channel` one. An English
 * change drops every language: every other language falls back to English
 * key by key.
 */

interface ActionRow {
  module_id: string;
  action_id: string;
  label_key: string;
  description_key: string | null;
  keywords_key: string | null;
  icon: string;
  target_route: string;
  required_permissions: string[] | null;
  keywords: string[];
  weight: number;
  version: number;
}

const ROW: ActionRow = {
  module_id: 'catalog',
  action_id: 'open-products',
  label_key: 'actions.openProducts.label',
  description_key: null,
  keywords_key: null,
  icon: 'Package',
  target_route: '/products',
  required_permissions: null,
  keywords: [],
  weight: 100,
  version: 1,
};

const permissions: PermissionReadPort = {
  listPermissions: async () => ['*'],
  resolveRole: async () => {
    throw new Error('admin_actions reads permissions, never a role');
  },
  resolveRoles: async () => {
    throw new Error('admin_actions reads permissions, never a role');
  },
};

function emReturning(rows: ActionRow[]): () => EntityManager {
  return () => ({ execute: async (): Promise<ActionRow[]> => rows }) as unknown as EntityManager;
}

/** A resolver whose wording a test changes, recording the options of every lookup. */
function mutableTranslator(): {
  port: AdminI18nTranslatePort;
  words: Record<string, string>;
  options: Array<TranslateOptions | undefined>;
} {
  const words: Record<string, string> = {};
  const options: Array<TranslateOptions | undefined> = [];
  const port: AdminI18nTranslatePort = {
    translatePlural: async () => {
      throw new Error('translatePlural is not used here');
    },
    translateRich: async () => {
      throw new Error('translateRich is not used here');
    },
    translate: async (moduleId, key, language, _params, opts) => {
      options.push(opts);
      return words[`${language}:${moduleId}.${key}`] ?? words[`en:${moduleId}.${key}`] ?? `${moduleId}.${key}`;
    },
  };
  return { port, words, options };
}

const services: AdminActionsService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
});

function serviceOver(port: AdminI18nTranslatePort): AdminActionsService {
  const service = new AdminActionsService({ em: emReturning([ROW]), i18nService: port, permissionService: permissions });
  services.push(service);
  return service;
}

async function labelFor(service: AdminActionsService, language: string): Promise<string | undefined> {
  const result = await service.listVisibleForOperator({ language, adminUserId: 'admin-1' });
  return result.actions[0]?.label;
}

const change = (over: Partial<TranslationsChangedEventPayload>): TranslationsChangedEventPayload => ({
  surface: 'platform',
  language: 'de',
  scope: 'instance',
  ...over,
});

describe('admin_actions — the palette follows translation overrides (spec 206, FR-055)', () => {
  it('serves an instance override of a label after the change is announced', async () => {
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    const service = serviceOver(i18n.port);
    expect(await labelFor(service, 'de')).toBe('Produkte');

    i18n.words['de:catalog.actions.openProducts.label'] = 'Artikel';
    // Still the snapshot until the announcement.
    expect(await labelFor(service, 'de')).toBe('Produkte');

    service.onTranslationsChanged(change({ language: 'de', scope: 'instance' }));
    expect(await labelFor(service, 'de')).toBe('Artikel');
  });

  it('keeps its snapshot on a channel-scope change: the palette reads instance wording only', async () => {
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    const service = serviceOver(i18n.port);
    await labelFor(service, 'de');
    const before = service.stats.dbHits;

    service.onTranslationsChanged(change({ language: 'de', scope: 'channel' }));
    await labelFor(service, 'de');
    expect(service.stats.dbHits).toBe(before);
  });

  it('keeps its snapshot on a storefront change: no palette text comes from the storefront catalogue', async () => {
    const service = serviceOver(mutableTranslator().port);
    await labelFor(service, 'de');
    const before = service.stats.dbHits;

    service.onTranslationsChanged(change({ surface: 'storefront', language: 'de' }));
    await labelFor(service, 'de');
    expect(service.stats.dbHits).toBe(before);
  });

  it('drops only the changed language for a non-English change', async () => {
    const service = serviceOver(mutableTranslator().port);
    await labelFor(service, 'de');
    await labelFor(service, 'pl');
    const before = service.stats.dbHits;

    service.onTranslationsChanged(change({ language: 'pl' }));
    await labelFor(service, 'de');
    expect(service.stats.dbHits).toBe(before);
    await labelFor(service, 'pl');
    expect(service.stats.dbHits).toBe(before + 1);
  });

  it('drops every language for an English change, because every language falls back to English', async () => {
    const i18n = mutableTranslator();
    i18n.words['en:catalog.actions.openProducts.label'] = 'Products';
    const service = serviceOver(i18n.port);
    expect(await labelFor(service, 'de')).toBe('Products');

    i18n.words['en:catalog.actions.openProducts.label'] = 'Catalogue';
    service.onTranslationsChanged(change({ language: 'en' }));
    expect(await labelFor(service, 'de')).toBe('Catalogue');
  });

  it('asks for instance wording explicitly: a cached palette must never hold a channel text', async () => {
    const i18n = mutableTranslator();
    const service = serviceOver(i18n.port);
    await service.listVisibleForOperator({ language: 'en', adminUserId: 'admin-1' });
    expect(i18n.options.length).toBeGreaterThan(0);
    expect(i18n.options.every((opts) => opts?.channel === null)).toBe(true);
  });

  it('is subscribed to the announcement by the module composition', async () => {
    // A context that records what the module subscribes to; the handler is
    // then driven with the service the composition built.
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    const service = serviceOver(i18n.port);
    const handlers = new Map<string, (payload: unknown) => void | Promise<void>>();
    const ctx = {
      di: { register: () => {}, providePort: () => {} },
      asFunction: () => ({ singleton: () => ({}) }),
      routes: () => {},
      subscribe: (event: string, handler: (payload: unknown) => void | Promise<void>) => handlers.set(event, handler),
      cradle: () => ({ adminActions: { handle: { service } } }),
    } as unknown as ModuleContext;
    registerModule(ctx);
    expect(await labelFor(service, 'de')).toBe('Produkte');

    i18n.words['de:catalog.actions.openProducts.label'] = 'Artikel';
    const handler = handlers.get(TRANSLATIONS_CHANGED_EVENT);
    expect(handler).toBeDefined();
    await handler!(change({ language: 'de' }));
    expect(await labelFor(service, 'de')).toBe('Artikel');
  });
});

describe('admin_actions — the palette cache cannot outlive a change (spec 206 WP-6 review)', () => {
  it("drops every language on a change of scope 'all'", async () => {
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    const service = serviceOver(i18n.port);
    await labelFor(service, 'de');
    i18n.words['de:catalog.actions.openProducts.label'] = 'Artikel';

    service.onTranslationsChanged({ scope: 'all' });
    expect(await labelFor(service, 'de')).toBe('Artikel');
  });

  it('does not keep a palette built while a change arrived', async () => {
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    let service!: AdminActionsService;
    let fired = false;
    const racing: AdminI18nTranslatePort = {
      ...i18n.port,
      translate: async (moduleId, key, language, params, opts) => {
        const answer = await i18n.port.translate(moduleId, key, language, params, opts);
        if (!fired) {
          // The override commits while this build is between its read and its store.
          fired = true;
          i18n.words['de:catalog.actions.openProducts.label'] = 'Artikel';
          service.onTranslationsChanged(change({ language: 'de' }));
        }
        return answer;
      },
    };
    service = serviceOver(racing);
    expect(await labelFor(service, 'de')).toBe('Produkte');
    expect(await labelFor(service, 'de')).toBe('Artikel');
  });

  it('rebuilds a palette older than its time to live', async () => {
    const i18n = mutableTranslator();
    i18n.words['de:catalog.actions.openProducts.label'] = 'Produkte';
    let now = 0;
    const service = new AdminActionsService({
      em: emReturning([ROW]),
      i18nService: i18n.port,
      permissionService: permissions,
      now: () => now,
    });
    services.push(service);
    await labelFor(service, 'de');
    i18n.words['de:catalog.actions.openProducts.label'] = 'Artikel';

    now = ADMIN_ACTIONS_CACHE_TTL_MS - 1;
    expect(await labelFor(service, 'de')).toBe('Produkte');
    now = ADMIN_ACTIONS_CACHE_TTL_MS + 1;
    expect(await labelFor(service, 'de')).toBe('Artikel');
  });
});

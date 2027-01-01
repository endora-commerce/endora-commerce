import { readFileSync } from 'node:fs';

import type { EntityManager } from '@mikro-orm/postgresql';
import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BulkOperationService, type BulkNotificationInput } from './bulk-operation.service.js';
import type { CatalogBulkUpdateService } from './catalog-bulk-update.service.js';

/**
 * Issue #2580 — a finished bulk operation tells its requester twice, and both
 * used to be English only.
 *
 * - The bell entry is read later, in the reader's own language, so it carries
 *   the address of each sentence in this module's bundle (`titleMessage`,
 *   `bodyMessage`) beside the English sentence the shell falls back to.
 * - The e-mail has one reader whose language the backend knows: the requester's
 *   saved admin language, through `messageLanguageOf` (English when none is
 *   saved, or when it is not an enabled translation language).
 *
 * The error detail is third-party text and passes through untranslated.
 */

const OP = '00000000-0000-4000-8000-0000000000bb';
const REQUESTER = '00000000-0000-4000-8000-0000000000aa';

type Params = Record<string, string | number>;
type Translate = (key: string, language: string, params?: Params) => Promise<string>;

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(
    readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8'),
  ) as Record<string, string>;

const fill = (template: string, params?: Params): string =>
  template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params?.[name] != null ? String(params[name]) : match,
  );

/** A German override set, as an operator would write it on the Translations screen. */
const GERMAN: Record<string, string> = {
  'bulkOperations.notification.edit.completed.title': 'Massenbearbeitung abgeschlossen — {succeeded}/{total} aktualisiert',
  'bulkOperations.notification.edit.completed.body':
    'Verarbeitete Produkte: {total}. Erfolgreich: {succeeded}, übersprungen: {skipped}, fehlgeschlagen: {failed}.',
  'bulkOperations.notification.edit.failed.title': 'Massenbearbeitung fehlgeschlagen',
  'bulkOperations.notification.edit.failed.body': 'Die Massenbearbeitung (Produkte: {total}) ist fehlgeschlagen: {error}.',
  'bulkOperations.notification.reindex.failed.title': 'Neuindizierung fehlgeschlagen',
  'bulkOperations.notification.reindex.failed.body': 'Die Neuindizierung ist fehlgeschlagen: {error}.',
  'bulkOperations.notification.email.footer': 'Details finden Sie auf der Seite Massenaktionen.',
};

/** `_i18n`'s resolver bound to `catalog`: the German set for `de`, the English bundle otherwise. */
function resolver(): { translate: Translate; asked: string[] } {
  const asked: string[] = [];
  const en = bundle('en');
  const translate: Translate = async (key, language, params) => {
    asked.push(language);
    const template = (language === 'de' ? GERMAN[key] : undefined) ?? en[key];
    return template === undefined ? `catalog.${key}` : fill(template, params);
  };
  return { translate, asked };
}

function harness(
  options: {
    type?: string;
    preferredLanguage?: string | null;
    translate?: Translate;
    throws?: Error;
  } = {},
) {
  const op: Record<string, unknown> = {
    id: OP,
    type: options.type ?? 'product_bulk_update',
    status: 'pending',
    requestedByAdminUserId: REQUESTER,
    total: 4,
    payload: { productIds: ['p-1', 'p-2', 'p-3', 'p-4'], fields: { archived: true } },
    logs: [],
  };
  const em = {
    nativeUpdate: vi.fn(async () => 1),
    findOne: vi.fn(async () => op),
    persist: vi.fn(() => ({ flush: async () => undefined })),
  };
  const bulkUpdate = vi.fn(async () => {
    if (options.throws) throw options.throws;
    return { summary: { total: 4, succeeded: 2, skipped: 1, failed: 1 }, results: [] };
  });
  const bells: BulkNotificationInput[] = [];
  const mails: EmailMailerSendInput[] = [];
  const deps = {
    permissionChecker: {
      isActiveAdministrator: async () => true,
      hasPermission: async () => true,
    },
    reindexRunner: async () => {
      throw new Error('meilisearch: index_not_accessible');
    },
    notificationService: {
      record: async (input: BulkNotificationInput) => {
        bells.push(input);
        return 'recorded' as const;
      },
    },
    mailer: {
      send: async (input: EmailMailerSendInput) => {
        mails.push(input);
        return { status: 'sent' as const };
      },
    },
    adminUsers: {
      findById: async () => ({
        id: REQUESTER,
        email: 'requester@example.test',
        preferredLanguage: options.preferredLanguage ?? null,
      }),
      findByIds: async () => [],
    },
    ...(options.translate ? { translate: options.translate } : {}),
  };
  const service = new BulkOperationService(
    () => em as unknown as EntityManager,
    { bulkUpdate } as unknown as CatalogBulkUpdateService,
    deps as unknown as ConstructorParameters<typeof BulkOperationService>[2],
  );
  return { service, bells, mails };
}

let unregister: (() => void) | null = null;

/** `de` enabled on the Languages screen, as `_i18n` registers it with the kernel. */
function enableGerman(): void {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
}

afterEach(() => {
  unregister?.();
  unregister = null;
});

describe('catalog bulk-operation notice — the bell carries keys (issue #2580)', () => {
  it('addresses the completed bulk edit in the catalog bundle, the English sentence beside it', async () => {
    const h = harness();
    await h.service.processById(OP);

    expect(h.bells).toHaveLength(1);
    const bell = h.bells[0]! as BulkNotificationInput & Record<string, unknown>;
    expect(bell.title).toBe('Bulk edit finished — 2/4 updated');
    expect(bell.body).toBe('4 products processed: 2 succeeded, 1 skipped, 1 failed.');
    expect(bell['titleMessage']).toEqual({
      scope: 'catalog',
      key: 'bulkOperations.notification.edit.completed.title',
      params: { succeeded: 2, total: 4, skipped: 1, failed: 1 },
    });
    expect(bell['bodyMessage']).toEqual({
      scope: 'catalog',
      key: 'bulkOperations.notification.edit.completed.body',
      params: { succeeded: 2, total: 4, skipped: 1, failed: 1 },
    });
  });

  it('passes a failed reindex’s error detail through as a param, never as a key', async () => {
    const h = harness({ type: 'search_reindex' });
    await h.service.processById(OP);

    const bell = h.bells[0]! as BulkNotificationInput & Record<string, unknown>;
    expect(bell.title).toBe('Search reindex failed');
    expect(bell.body).toBe('The search reindex could not be completed: meilisearch: index_not_accessible.');
    expect(bell['bodyMessage']).toEqual({
      scope: 'catalog',
      key: 'bulkOperations.notification.reindex.failed.body',
      params: { total: 4, error: 'meilisearch: index_not_accessible' },
    });
  });

  it('ships every notice key in both bundles, the English equal to the sentence the bell falls back to', async () => {
    const en = bundle('en');
    const pl = bundle('pl');
    const h = harness();
    await h.service.processById(OP);
    const bell = h.bells[0]! as BulkNotificationInput & Record<string, unknown>;
    const title = bell['titleMessage'] as { key: string; params: Params } | undefined;
    const body = bell['bodyMessage'] as { key: string; params: Params } | undefined;
    expect(title && fill(en[title.key] ?? '', title.params)).toBe(bell.title);
    expect(body && fill(en[body.key] ?? '', body.params)).toBe(bell.body);

    for (const kind of ['edit', 'reindex']) {
      for (const status of ['completed', 'failed']) {
        for (const part of ['title', 'body']) {
          const key = `bulkOperations.notification.${kind}.${status}.${part}`;
          expect(en[key], key).toBeTypeOf('string');
          expect(pl[key], key).toBeTypeOf('string');
        }
      }
    }
    for (const key of ['bulkOperations.notification.email.footer', 'bulkOperations.notification.unknownError']) {
      expect(en[key], key).toBeTypeOf('string');
      expect(pl[key], key).toBeTypeOf('string');
    }
  });
});

describe('catalog bulk-operation e-mail — the requester’s admin language (issue #2580)', () => {
  it('writes the e-mail in the requester’s saved admin language', async () => {
    enableGerman();
    const r = resolver();
    const h = harness({ preferredLanguage: 'de', translate: r.translate });
    await h.service.processById(OP);

    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.subject).toBe('Massenbearbeitung abgeschlossen — 2/4 aktualisiert');
    expect(h.mails[0]!.text).toBe(
      'Verarbeitete Produkte: 4. Erfolgreich: 2, übersprungen: 1, fehlgeschlagen: 1.\n\n' +
        'Details finden Sie auf der Seite Massenaktionen.',
    );
    expect(new Set(r.asked)).toEqual(new Set(['de']));
  });

  it('keeps the error detail as written inside the translated sentence', async () => {
    enableGerman();
    const r = resolver();
    const h = harness({ preferredLanguage: 'de-DE', translate: r.translate, throws: new Error('database unavailable') });
    await h.service.processById(OP);

    expect(h.mails[0]!.subject).toBe('Massenbearbeitung fehlgeschlagen');
    expect(h.mails[0]!.text).toBe(
      'Die Massenbearbeitung (Produkte: 4) ist fehlgeschlagen: database unavailable.\n\n' +
        'Details finden Sie auf der Seite Massenaktionen.',
    );
  });

  it('writes English for a requester with no saved language', async () => {
    const r = resolver();
    const h = harness({ preferredLanguage: null, translate: r.translate });
    await h.service.processById(OP);

    expect(new Set(r.asked)).toEqual(new Set(['en']));
    expect(h.mails[0]!.subject).toBe('Bulk edit finished — 2/4 updated');
    expect(h.mails[0]!.text).toBe(
      '4 products processed: 2 succeeded, 1 skipped, 1 failed.\n\n' +
        'View the bulk actions page in the admin panel for details.',
    );
  });

  it('writes English for a saved language that is not enabled', async () => {
    const r = resolver();
    const h = harness({ preferredLanguage: 'de', translate: r.translate });
    await h.service.processById(OP);

    expect(new Set(r.asked)).toEqual(new Set(['en']));
    expect(h.mails[0]!.subject).toBe('Bulk edit finished — 2/4 updated');
  });

  it('falls back to the English sentence for a key the bundle cannot answer', async () => {
    enableGerman();
    const h = harness({
      preferredLanguage: 'de',
      translate: async (key) => `catalog.${key}`,
    });
    await h.service.processById(OP);

    expect(h.mails[0]!.subject).toBe('Bulk edit finished — 2/4 updated');
    expect(h.mails[0]!.text).toBe(
      '4 products processed: 2 succeeded, 1 skipped, 1 failed.\n\n' +
        'View the bulk actions page in the admin panel for details.',
    );
  });

  it('falls back to English when the bundle cannot be reached', async () => {
    enableGerman();
    const h = harness({
      preferredLanguage: 'de',
      translate: async () => {
        throw new Error('the translation table is unavailable');
      },
    });
    await h.service.processById(OP);

    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.subject).toBe('Bulk edit finished — 2/4 updated');
  });
});

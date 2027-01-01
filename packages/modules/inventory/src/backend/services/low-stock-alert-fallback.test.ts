import { readFileSync } from 'node:fs';

import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogProductReadPort,
  EmailMailerPort,
  EmailMailerSendInput,
  TemplateEmailSendInput,
} from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { LowStockAlertService, type InventoryTemplateEmailPort } from './low-stock-alert-service.js';

/**
 * Issue #2581 — the low-stock alert's plain-text fallback, sent when its
 * transactional e-mail template is not available, was English whatever the
 * language of the template path.
 *
 * The alert has one language, resolved once (owner ruling Q6 of the i18n
 * batch): the system-default channel's default language. The template send is
 * handed that tag, and the fallback is written from this module's bundle in
 * `messageLanguageOf` of it — English when its primary language is not an
 * enabled translation language.
 */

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

const GERMAN: Record<string, string> = {
  'lowStockAlert.email.subject': 'Niedriger Bestand: {name}',
  'lowStockAlert.email.text':
    'Der Gesamtbestand von „{name}“ (SKU {sku}) hat den Mindestbestand erreicht.\n\n  Aktueller Gesamtbestand: {cumulative}\n  Mindestbestand: {threshold}\n',
};

function resolver(): { translate: Translate; asked: string[] } {
  const asked: string[] = [];
  const en = bundle('en');
  const translate: Translate = async (key, language, params) => {
    asked.push(language);
    const template = (language === 'de' ? GERMAN[key] : undefined) ?? en[key];
    return template === undefined ? `inventory.${key}` : fill(template, params);
  };
  return { translate, asked };
}

const PRODUCT = {
  id: 'prod-1',
  sku: 'SCR-10',
  name: 'Screws M4',
  manageStock: true,
  lowStockThreshold: 5,
  lowStockThresholdMode: 'cumulative',
};

/** A service whose threshold crossing fires once: cumulative on-hand goes 10 → 3 against 5. */
function harness(options: {
  defaultLanguage?: string | null;
  translate?: Translate;
  template?: 'absent' | 'declines';
}) {
  // No product counts stock per variant (issue #3558).
  const em = {
    execute: async (sql: string) => 
      sql.includes('on_hand')
        ? [{ product_id: PRODUCT.id, warehouse_id: 'wh-1', code: 'main', name: 'Main', on_hand: '3', explicit_threshold: null, default_threshold: null }]
        : [],
  };
  const mails: EmailMailerSendInput[] = [];
  const templateSends: TemplateEmailSendInput[] = [];
  const mailer: EmailMailerPort = {
    send: async (input) => {
      mails.push(input);
      return { status: 'sent' };
    },
  };
  const catalogProducts = { findById: async () => PRODUCT } as unknown as CatalogProductReadPort;
  const settings = { get: async () => 'stock@example.test' } as unknown as SettingsReadPort;
  const templateEmail: InventoryTemplateEmailPort | undefined =
    options.template === 'declines'
      ? {
          trySend: async (input) => {
            templateSends.push(input);
            return false;
          },
        }
      : undefined;
  const language = {
    resolveAlertLanguage: async () => options.defaultLanguage ?? null,
    ...(options.translate ? { translate: options.translate } : {}),
  };
  const Service = LowStockAlertService as unknown as new (...args: unknown[]) => LowStockAlertService;
  const service = new Service(
    () => em as unknown as EntityManager,
    mailer,
    catalogProducts,
    settings,
    async () => 'channel-default',
    templateEmail,
    language,
  );
  const cross = (): Promise<void> =>
    service.handleAdjusted({ productId: PRODUCT.id, warehouseId: 'wh-1', variantId: null, before: 10, after: 3 });
  return { cross, mails, templateSends };
}

let unregister: (() => void) | null = null;

function enableGerman(): void {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
}

afterEach(() => {
  unregister?.();
  unregister = null;
});

describe('low-stock alert — the fallback text follows the default channel’s language (issue #2581)', () => {
  it('writes the fallback in the system-default channel’s language when there is no template', async () => {
    enableGerman();
    const r = resolver();
    const h = harness({ defaultLanguage: 'de-DE', translate: r.translate, template: 'absent' });
    await h.cross();

    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.subject).toBe('Niedriger Bestand: Screws M4');
    expect(h.mails[0]!.text).toBe(
      'Der Gesamtbestand von „Screws M4“ (SKU SCR-10) hat den Mindestbestand erreicht.\n\n' +
        '  Aktueller Gesamtbestand: 3\n  Mindestbestand: 5\n',
    );
    expect(new Set(r.asked)).toEqual(new Set(['de']));
  });

  it('hands the template send the same language the fallback is written in', async () => {
    enableGerman();
    const r = resolver();
    const h = harness({ defaultLanguage: 'de-DE', translate: r.translate, template: 'declines' });
    await h.cross();

    expect(h.templateSends).toHaveLength(1);
    expect(h.templateSends[0]!.language).toBe('de-DE');
    expect(h.mails[0]!.subject).toBe('Niedriger Bestand: Screws M4');
  });

  it('writes English when the channel’s language is not an enabled translation language', async () => {
    const r = resolver();
    const h = harness({ defaultLanguage: 'de-DE', translate: r.translate, template: 'absent' });
    await h.cross();

    expect(new Set(r.asked)).toEqual(new Set(['en']));
    expect(h.mails[0]!.subject).toBe('Low stock: Screws M4');
    expect(h.mails[0]!.text).toBe(
      'Cumulative on-hand for "Screws M4" (SKU SCR-10) has crossed the low-stock threshold.\n\n' +
        '  Current cumulative on-hand: 3\n  Threshold: 5\n',
    );
  });

  it('writes Polish from the shipped bundle for a Polish default channel', async () => {
    const pl = bundle('pl');
    const translate: Translate = async (key, language, params) =>
      fill((language === 'pl' ? pl[key] : bundle('en')[key]) ?? `inventory.${key}`, params);
    const h = harness({ defaultLanguage: 'pl-PL', translate, template: 'absent' });
    await h.cross();

    expect(h.mails[0]!.subject).toBe(fill(pl['lowStockAlert.email.subject'] ?? '', { name: 'Screws M4' }));
    expect(h.mails[0]!.subject).not.toBe('Low stock: Screws M4');
  });

  it('falls back to English for a key the bundle cannot answer, or a bundle it cannot reach', async () => {
    enableGerman();
    const missing = harness({
      defaultLanguage: 'de-DE',
      translate: async (key) => `inventory.${key}`,
      template: 'absent',
    });
    await missing.cross();
    expect(missing.mails[0]!.subject).toBe('Low stock: Screws M4');

    const unreachable = harness({
      defaultLanguage: 'de-DE',
      translate: async () => {
        throw new Error('the translation table is unavailable');
      },
      template: 'absent',
    });
    await unreachable.cross();
    expect(unreachable.mails).toHaveLength(1);
    expect(unreachable.mails[0]!.subject).toBe('Low stock: Screws M4');
  });

  it('ships both sentences in both bundles, the English equal to the built-in fallback', () => {
    const en = bundle('en');
    const pl = bundle('pl');
    expect(en['lowStockAlert.email.subject']).toBe('Low stock: {name}');
    expect(en['lowStockAlert.email.text']).toBe(
      'Cumulative on-hand for "{name}" (SKU {sku}) has crossed the low-stock threshold.\n\n' +
        '  Current cumulative on-hand: {cumulative}\n  Threshold: {threshold}\n',
    );
    // Issue #4013 — the lines about warehouses.
    expect(en['lowStockAlert.email.warehousesText']).toBe(
      'The stock of "{name}" (SKU {sku}) has reached the low-stock threshold in these warehouses:\n\n{list}\n\nIn all warehouses together: {cumulative}\n',
    );
    expect(en['lowStockAlert.email.warehouseLine']).toBe('{warehouse}: {onHand}, threshold {threshold}');
    expect(en['lowStockDigest.email.warehousesLine']).toBe('{name} (SKU {sku}), per warehouse:');
    expect(pl['lowStockAlert.email.subject']).toBeTypeOf('string');
    expect(pl['lowStockAlert.email.text']).toBeTypeOf('string');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { notificationLanguage, orderStatusLabel } from './status-push-copy.js';

/**
 * Issue #2457 — an order status push follows every enabled language, not only
 * the two the platform ships bundles in. A channel whose default language is
 * enabled pushes in that language, so `_i18n`'s overrides and fallback apply;
 * a language that is not enabled reads English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

describe('status push copy — enabled languages', () => {
  it('pushes in an enabled language by its primary subtag', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(notificationLanguage('de-DE')).toBe('de');
    expect(notificationLanguage('de-AT')).toBe('de');
  });

  it('pushes in English when the language is not enabled', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(notificationLanguage('de-DE')).toBe('en');
  });
});

describe('status push copy — the status label follows the operator-text order', () => {
  const definition = {
    code: 'shipment_sent',
    name: { 'en-US': 'Shipped', 'de-DE': 'Versendet' },
    defaultName: 'Wysłane',
    isTerminal: false,
  };

  it('reads a name stored under a regional tag for the primary language', () => {
    expect(orderStatusLabel('shipment_sent', definition, 'de')).toBe('Versendet');
  });

  it("reads the status's default name before English", () => {
    expect(orderStatusLabel('shipment_sent', definition, 'fr')).toBe('Wysłane');
  });

  it('reads English when there is no default name, then the code', () => {
    expect(orderStatusLabel('shipment_sent', { ...definition, defaultName: '' }, 'fr')).toBe('Shipped');
    expect(orderStatusLabel('shipment_sent', { ...definition, name: {}, defaultName: ' ' }, 'fr')).toBe(
      'shipment_sent',
    );
  });
});

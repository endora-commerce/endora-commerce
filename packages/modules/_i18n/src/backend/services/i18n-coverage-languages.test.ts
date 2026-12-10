import type { EntityManager } from '@mikro-orm/postgresql';
import { I18nCoverageQuerySchema } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { I18nService } from './i18n-service.js';

/**
 * Spec 206 WP-3, T038 — the coverage diagnostic reports every enabled
 * translation language, not only English and Polish (`contracts/http-api.md`:
 * "`languageCodes` accepts translation languages").
 */

function service(enabled: string[]): I18nService {
  const rows = [
    { moduleId: 'orders', languageCode: 'en', entries: { 'detail.title': 'Order', 'detail.status': 'Status' } },
    { moduleId: 'orders', languageCode: 'pl', entries: { 'detail.title': 'Zamówienie' } },
  ];
  const em = { find: async () => rows } as unknown as EntityManager;
  return new I18nService({
    em: () => em,
    translationLanguages: {
      list: () => enabled.map((code) => ({ code, nativeLabel: code })),
    },
  });
}

describe('I18nService.getCoverageSnapshot — translation languages', () => {
  it('reports an enabled language no module ships, with every English key missing', async () => {
    const snapshot = await service(['en', 'pl', 'de']).getCoverageSnapshot();
    const orders = snapshot.modules.find((module) => module.moduleId === 'orders')!;
    expect(orders.languages.map((language) => language.languageCode)).toEqual(['en', 'pl', 'de']);
    const de = orders.languages.find((language) => language.languageCode === 'de')!;
    expect(de.missingKeys).toEqual(['detail.status', 'detail.title']);
    expect(orders.languages.find((language) => language.languageCode === 'pl')!.missingKeys).toEqual(['detail.status']);
  });

  it('filters to a translation language', async () => {
    const snapshot = await service(['en', 'pl', 'de']).getCoverageSnapshot({ languageCodes: ['de'] });
    expect(snapshot.modules[0]!.languages.map((language) => language.languageCode)).toEqual(['de']);
  });

  it('accepts a translation language in the query', () => {
    expect(I18nCoverageQuerySchema.parse({ language: 'de' }).language).toBe('de');
  });
});

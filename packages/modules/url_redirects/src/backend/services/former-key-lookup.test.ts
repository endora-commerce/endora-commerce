import { describe, expect, it } from 'vitest';
import { addressClassKey, type CompiledEntityAddresses, type UrlAddressSource } from '@endora-commerce/contracts';
import { createFormerKeyLookup } from './former-key-lookup.js';
import { formerKeyId } from './rule.service.js';
import type { SimulateChannel } from './tester-simulate.js';

/** Issue #3219: where an owner sends the visitor of a former key it keeps, as the tester follows it. */

const CHANNEL = '21300000-0000-4000-8000-0000000001c1';
const PRODUCT = '21300000-0000-4000-8000-0000000009e1';
const channel: SimulateChannel = { id: CHANNEL, languages: ['en', 'pl-PL'], defaultLanguage: 'en', prefixDefaultLanguage: false };
const item = (logicalPath: string, languageCode = 'pl-PL') => ({ languageCode, logicalPath });

function source(extra: Partial<UrlAddressSource> = {}, entity: CompiledEntityAddresses | null = { visibility: 'public', paths: new Map([['pl-PL', '/p/nowy']]) }): UrlAddressSource {
  return {
    entityType: 'product',
    classifyPaths: async (_channel: string, items: ReadonlyArray<{ languageCode: string; logicalPath: string }>) =>
      new Map(items.filter((i) => i.logicalPath === '/p/old').map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'former' as const])),
    formerKeyTargets: async (_channel: string, items: ReadonlyArray<{ languageCode: string; logicalPath: string }>) =>
      new Map(items.map((i) => [addressClassKey(i.languageCode, i.logicalPath), PRODUCT])),
    compileAddresses: async (_channel: string, ids: readonly string[]) => new Map(entity === null ? [] : ids.map((id) => [id, entity])),
    ...extra,
  } as unknown as UrlAddressSource;
}

const ask = (s: UrlAddressSource, items = [item('/p/old'), item('/p/live')]) => createFormerKeyLookup({ sources: () => [{ source: s }], channel, chunk: 1 })(items);

describe('createFormerKeyLookup', () => {
  it('answers the browser path of the entity in the language of the address, and names no other address', async () => {
    const out = await ask(source());
    expect([...out.keys()]).toEqual([addressClassKey('pl-PL', '/p/old')]);
    expect(out.get(addressClassKey('pl-PL', '/p/old'))).toMatchObject({ entityType: 'product', redirects: true, restricted: false, location: '/pl/p/nowy', hopId: expect.any(String) });
  });

  /** A request keeps its letter case on a case-sensitive channel, and its language code as it was written. */
  it.each([
    ['as it is stored', '/p/stara-%C5%9Bruba', 'pl-PL'],
    ['in another letter case', '/p/Stara-%C5%9Aruba', 'pl-PL'],
    ['in another percent-encoding', '/p/%73tara-%c5%9bruba', 'pl-PL'],
    ['with the language in lower case', '/p/stara-%C5%9Bruba', 'pl-pl'],
  ])('names the row of the rule list, for an address %s', async (_label, path, languageCode) => {
    const all: Partial<UrlAddressSource> = {
      classifyPaths: async (_channel, items) => new Map(items.map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'former' as const])),
    };
    const listed = formerKeyId({ entityType: 'product', entityId: PRODUCT, salesChannelId: CHANNEL, languageCode: 'pl-PL', logicalPath: '/p/stara-%C5%9Bruba', createdAt: '2026-01-01' });
    const [found] = [...(await ask(source(all), [item(path, languageCode)])).values()];
    expect(found!.hopId).toBe(listed);
  });

  it('says an address does not redirect while its owner redirects none', async () => {
    const out = await ask(source({ redirectsFormerKeys: () => false }));
    expect([...out.values()]).toEqual([{ entityType: 'product', redirects: false, restricted: false }]);
  });

  it('says the same where the entity has no page in the language, or the owner names no entity', async () => {
    const none = [{ entityType: 'product', redirects: false, restricted: false }];
    expect([...(await ask(source({}, null))).values()]).toEqual(none);
    expect([...(await ask(source(), [item('/p/old', 'en')])).values()]).toEqual(none);
    const { formerKeyTargets: _absent, ...without } = source();
    expect([...(await ask(without as UrlAddressSource)).values()]).toEqual(none);
  });

  it('marks an entity only some buyers may see', async () => {
    const out = await ask(source({}, { visibility: 'restricted', paths: new Map([['pl-PL', '/p/nowy']]) }));
    expect([...out.values()]).toEqual([{ entityType: 'product', redirects: false, restricted: true }]);
  });
});

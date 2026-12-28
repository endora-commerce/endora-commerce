import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CmsPage } from '../entities/cms-page.entity.js';
import { CmsPageReadService } from './cms-page-read-port.js';

/** Spec 216 — `CmsPageReadPort.listBySlugs`: pages by their own slug, however many hold it. */

function page(id: string, slug: string, parentPageId: string | null = null): CmsPage {
  return Object.assign(new CmsPage(), { id, slug, path: slug, name: slug, status: 'draft', parentPageId, translations: { 'pl-PL': { slug: 'o-nas' } } });
}

function service(stored: readonly CmsPage[]): { port: CmsPageReadService; asked: string[][] } {
  const asked: string[][] = [];
  const em = {
    find: async (_entity: unknown, where: { slug: { $in: string[] } }) => {
      asked.push(where.slug.$in);
      return stored.filter((row) => where.slug.$in.includes(row.slug));
    },
  };
  return { port: new CmsPageReadService(() => em as unknown as EntityManager), asked };
}

describe('CmsPageReadService.listBySlugs', () => {
  const stored = [page('a', 'about-us'), page('b', 'about-us', 'parent'), page('c', 'contact')];

  it('answers every page that holds the slug, whatever its parent and status', async () => {
    const { port } = service(stored);
    expect((await port.listBySlugs(['about-us'])).map((record) => record.id)).toEqual(['a', 'b']);
  });

  it('answers none for an unknown slug, nor for the slug of a translation', async () => {
    const { port } = service(stored);
    expect(await port.listBySlugs(['nowhere', 'o-nas'])).toEqual([]);
  });

  it('asks once, for each slug once in NFC, and not at all for none', async () => {
    const { port, asked } = service(stored);
    await port.listBySlugs(['contact', 'contact', 'e\u0301']);
    expect(asked).toEqual([['contact', '\u00e9']]);
    expect(await port.listBySlugs([])).toEqual([]);
    expect(asked).toHaveLength(1);
  });
});

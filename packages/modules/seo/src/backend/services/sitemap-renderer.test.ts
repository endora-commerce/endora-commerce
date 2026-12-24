import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { SitemapEntity, SitemapEntry } from '@endora-commerce/contracts';
import { SitemapFileBuilder, SitemapRenderError, sitemapEntityBytes, sitemapLoc } from './sitemap-renderer.js';

/** `specs/217-sitemap-index/tasks.md` T005 — one `<urlset>` file. */

const ORIGIN = 'https://shop.example.com';
const entry = (languageCode: string, path: string, extra: Partial<SitemapEntry> = {}): SitemapEntry => ({
  languageCode,
  path,
  logicalPath: path.replace(/^\/en(?=\/)/, ''),
  lastModified: null,
  ...extra,
});
const entity = (id: string, entries: SitemapEntry[], xDefaultPath: string | null = null): SitemapEntity => ({
  key: id,
  entityId: id,
  entries,
  xDefaultPath,
});

function render(entities: SitemapEntity[]) {
  const warn = vi.fn();
  const builder = new SitemapFileBuilder({ origin: ORIGIN, log: { warn } });
  for (const e of entities) builder.add(e);
  return { ...builder.finish(), warn };
}
const locs = (xml: string) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);

describe('SitemapFileBuilder', () => {
  it('writes alternates and x-default only for an entity with two or more versions, kept together', () => {
    const { payload } = render([
      entity('a', [entry('pl', '/p/a'), entry('en', '/en/p/a')], '/p/a'),
      entity('b', [entry('pl', '/p/b')], '/p/b'),
      entity('c', [entry('pl', '/p/c'), entry('en', '/en/p/c')]),
    ]);
    expect(locs(payload)).toEqual(['/p/a', '/en/p/a', '/p/b', '/p/c', '/en/p/c'].map((p) => ORIGIN + p));
    const [a, aEn, b, c] = payload.split('<url>').slice(1);
    for (const block of [a, aEn]) {
      expect(block).toContain(`<xhtml:link rel="alternate" hreflang="pl" href="${ORIGIN}/p/a"/>`);
      expect(block).toContain(`<xhtml:link rel="alternate" hreflang="en" href="${ORIGIN}/en/p/a"/>`);
      expect(block).toContain(`<xhtml:link rel="alternate" hreflang="x-default" href="${ORIGIN}/p/a"/>`);
    }
    expect(b).not.toContain('xhtml:link');
    expect(c).not.toContain('x-default');
  });

  it('declares the image namespace exactly when an entry carries an image, and drops one that is not absolute', () => {
    const image = 'https://cdn.example.com/i/1.jpg?w=1&h=2';
    const withImage = render([entity('a', [entry('pl', '/p/a', { images: [image] })])]);
    expect(withImage.payload).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
    expect(withImage.payload).toContain('<image:image><image:loc>https://cdn.example.com/i/1.jpg?w=1&amp;h=2</image:loc></image:image>');

    const relative = render([entity('a', [entry('pl', '/p/a', { images: ['/assets/1.jpg', 'data:image/png;base64,x'] })])]);
    expect(relative.payload).not.toContain('image');
    expect(relative.warn).toHaveBeenCalledTimes(2);
  });

  it('writes lastmod as given, omits an unknown one, reads no clock, and never a changefreq or priority', () => {
    const now = vi.spyOn(Date, 'now');
    const { payload } = render([
      entity('a', [entry('pl', '/p/a', { lastModified: new Date('2026-12-01T08:00:00.900Z') })]),
      entity('b', [entry('pl', '/p/b')]),
    ]);
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
    expect([...payload.matchAll(/<lastmod>(.*?)<\/lastmod>/g)].map((m) => m[1])).toEqual(['2026-12-01T08:00:00Z']);
    expect(payload).not.toMatch(/changefreq|priority/);
  });

  it('percent-encodes, then escapes, without encoding twice', () => {
    expect(locs(render([entity('a', [entry('pl', '/c/żółty&nowy'), entry('en', '/c/%C5%BC')])]).payload)).toEqual([
      `${ORIGIN}/c/%C5%BC%C3%B3%C5%82ty&amp;nowy`,
      `${ORIGIN}/c/%C5%BC`,
    ]);
    expect(sitemapLoc(ORIGIN, '/')).toBe(`${ORIGIN}/`);
  });

  it('drops an address over 2 048 characters with every alternate to it, and names the entity', () => {
    const long = (length: number) => `/${'a'.repeat(length - ORIGIN.length - 1)}`;
    const at = render([entity('a', [entry('pl', long(2_048))])]);
    expect(at.urlCount).toBe(1);
    const over = render([entity('a', [entry('pl', '/p/a'), entry('en', long(2_049))], long(2_049))]);
    expect(locs(over.payload)).toEqual([`${ORIGIN}/p/a`]);
    expect(over.payload).not.toContain('xhtml:link');
    expect(over.warn).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'a' }), expect.any(String));
  });

  it.each(['/catalog?q=drill', '/search?q=drill', '/p/a#reviews'])('drops %s: a listed address is bare', (path) => {
    const { payload, warn } = render([
      entity('a', [entry('pl', '/p/a'), entry('en', '/en/p/a'), entry('de', path)], path),
    ]);
    expect(locs(payload)).toHaveLength(2);
    expect(payload).not.toContain('hreflang="de"');
    expect(payload).not.toContain('x-default');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'a' }), expect.any(String));
  });

  // `specs/221-numbered-pagination/` FR-027. Every file, whatever its source, is written here.
  it.each(['/catalog?page=2', '/c/narzedzia?page=2', '/en/c/tools?sort=name&page=3', '/blog?page=2'])(
    'never lists a numbered page of a listing: %s',
    (path) => {
      const { payload, urlCount } = render([
        entity('listing', [entry('pl', path.split('?')[0]!)], path.split('?')[0]!),
        entity('page', [entry('pl', path)], path),
      ]);
      expect(urlCount).toBe(1);
      expect(locs(payload)).toEqual([`${ORIGIN}${path.split('?')[0]!}`]);
      expect(payload).not.toContain('page=');
    },
  );

  it('reports the count, the UTF-8 size and the hash of its bytes', () => {
    const { payload, urlCount, byteSize, contentHash } = render([entity('a', [entry('pl', '/p/a'), entry('en', '/en/p/a')])]);
    expect(urlCount).toBe(2);
    expect(byteSize).toBe(Buffer.byteLength(payload, 'utf8'));
    expect(contentHash).toBe(createHash('sha256').update(payload).digest('hex'));
  });

  it('never writes more for an entity than was estimated, nor less than half of it', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    const images = ['https://cdn.example.com/a.jpg?w=1&h=2', 'https://cdn.example.com/größe.jpg'];
    const samples = [
      entity('a', [entry('pl', '/p/a')], '/p/a'),
      entity('b', [entry('pl', "/p/größe-ålesund-&-'crème'", { lastModified: at, images }), entry('en-US', '/en/p/日本語', { lastModified: at })], '/p/größe'),
      entity('c', Array.from({ length: 30 }, (_, i) => entry(`l${i}`, `/l${i}/p/${'long-key-'.repeat(20)}`, { lastModified: at })), '/p/x'),
    ];
    for (const sample of samples) {
      const written = render([sample]).byteSize - render([]).byteSize;
      expect(sitemapEntityBytes(ORIGIN, sample)).toBeGreaterThanOrEqual(written);
      expect(sitemapEntityBytes(ORIGIN, sample)).toBeLessThan(written * 2 + 200);
    }
  });

  it('refuses a file over the protocol limits', () => {
    const builder = (limits: { maxUrls?: number; maxBytes?: number }) =>
      new SitemapFileBuilder({ origin: ORIGIN, log: { warn: vi.fn() }, ...limits });
    const two = entity('a', [entry('pl', '/p/a'), entry('en', '/en/p/a')]);
    expect(() => builder({ maxUrls: 1 }).add(two)).toThrow(SitemapRenderError);
    const tooBig = builder({ maxBytes: 200 });
    expect(() => {
      tooBig.add(two);
      tooBig.finish();
    }).toThrow(SitemapRenderError);
    const full = builder({});
    for (let i = 0; i < 50_000; i += 1) full.add(entity(String(i), [entry('pl', `/p/${i}`)]));
    expect(() => full.add(entity('x', [entry('pl', '/p/x')]))).toThrow(/50000/);
  });
});

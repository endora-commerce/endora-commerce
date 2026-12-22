import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { listingPageLinks } from '@endora-commerce/contracts';
import { Pagination } from '../../components/Pagination';

/**
 * `specs/221-numbered-pagination/` T030 — the pagination control's numbered mode
 * (`contracts/listing-pages.md` §4; FR-030 – FR-033, spec.md US2).
 *
 * Server-rendered only: what a crawler reads without running script is the
 * subject, so every assertion is made on `renderToString`'s markup.
 */

interface Anchor {
  href: string;
  rel: string | null;
  label: string | null;
  text: string;
}

function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a ([^>]*)>(.*?)<\/a>/gs)].map((m) => {
    const attrs = m[1] ?? '';
    const attr = (name: string): string | null =>
      new RegExp(`(?:^| )${name}="([^"]*)"`).exec(attrs)?.[1]?.replaceAll('&amp;', '&') ?? null;
    return {
      href: attr('href') ?? '',
      rel: attr('rel'),
      label: attr('aria-label'),
      text: (m[2] ?? '').replace(/<[^>]+>/g, '').trim(),
    };
  });
}

/** The page numbers linked, in document order, read from the links' own text. */
function numberLinks(html: string): number[] {
  return anchors(html)
    .filter((a) => a.rel === null)
    .map((a) => Number(a.text));
}

/** The visible sequence: numbers, the current one as `[n]`, and `…` for a gap. */
function sequence(html: string): string[] {
  const list = /<ul[^>]*>(.*)<\/ul>/s.exec(html)?.[1] ?? '';
  return [...list.matchAll(/<li[^>]*>(.*?)<\/li>/gs)]
    .map((m) => m[1] ?? '')
    .filter((item) => !/rel="(?:prev|next)"/.test(item))
    .map((item) => {
      // The current page's spoken name ("Page 5") is screen-reader text; the visible number is what is read here.
      const text = item.replace(/<span class="sr-only">.*?<\/span>/g, '').replace(/<[^>]+>/g, '').trim();
      return /aria-current="page"/.test(item) ? `[${text}]` : text;
    });
}

const BASE = { mode: 'numbered' as const, basePath: '/c/drills', baseQuery: {}, locale: 'en-US' };

describe('Pagination — numbered mode with a known number of pages (FR-030, FR-031)', () => {
  it('page 1 of 7 011 links listingPageLinks, marks page 1 current and links next (US2-1)', () => {
    const html = renderToString(<Pagination {...BASE} page={1} totalPages={7011} hasMore />);

    expect(numberLinks(html)).toEqual(listingPageLinks(1, 7011));
    expect(numberLinks(html)).toEqual([2, 3, 11, 101, 1001, 7011]);
    expect(sequence(html)).toEqual(['[1]', '2', '3', '…', '11', '…', '101', '…', '1001', '…', '7011']);
    expect(anchors(html).find((a) => a.rel === 'prev')).toBeUndefined();
    expect(anchors(html).find((a) => a.rel === 'next')?.href).toBe('/c/drills?page=2');
  });

  it('page 500 of 7 011 links every US2-2 page, with previous 499 and next 501', () => {
    const html = renderToString(<Pagination {...BASE} page={500} totalPages={7011} hasMore />);

    expect(numberLinks(html)).toEqual([1, 400, 490, 498, 499, 501, 502, 510, 600, 1500, 7011]);
    expect(sequence(html)).toEqual([
      '1', '…', '400', '…', '490', '…', '498', '499', '[500]', '501', '502', '…', '510', '…', '600', '…', '1500', '…', '7011',
    ]);
    const prev = anchors(html).find((a) => a.rel === 'prev');
    const next = anchors(html).find((a) => a.rel === 'next');
    expect(prev?.href).toBe('/c/drills?page=499');
    expect(next?.href).toBe('/c/drills?page=501');
  });

  it('marks the current page as text with aria-current, never as a link', () => {
    const html = renderToString(<Pagination {...BASE} page={3} totalPages={5} hasMore />);

    expect(html).toMatch(/<span[^>]*aria-current="page"[^>]*>.*?<span aria-hidden="true">3<\/span><\/span>/);
    expect(anchors(html).some((a) => a.href.endsWith('page=3'))).toBe(false);
    expect((html.match(/aria-current=/g) ?? []).length).toBe(1);
  });

  it('links page 1 at the address without page (US2-4)', () => {
    const html = renderToString(<Pagination {...BASE} page={3} totalPages={5} hasMore />);
    const one = anchors(html).find((a) => a.text === '1');

    expect(one?.href).toBe('/c/drills');
    expect(anchors(html).find((a) => a.rel === 'prev' && a.href === '/c/drills?page=2')).toBeDefined();
  });

  it('keeps the other parameters, drops cursor and any page in the base query (FR-031)', () => {
    const html = renderToString(
      <Pagination
        {...BASE}
        baseQuery={{ view: 'list', limit: '48', cursor: 'b3BhcXVl', page: '2' }}
        page={2}
        totalPages={4}
        hasMore
      />,
    );
    const hrefs = anchors(html).map((a) => a.href);

    expect(hrefs).toContain('/c/drills?view=list&limit=48');
    expect(hrefs).toContain('/c/drills?view=list&limit=48&page=3');
    expect(hrefs).toContain('/c/drills?view=list&limit=48&page=4');
    expect(hrefs.every((h) => !h.includes('cursor'))).toBe(true);
    expect(hrefs.every((h) => (h.match(/page=/g) ?? []).length <= 1)).toBe(true);
  });

  it('names each number link and the previous and next links in the page language', () => {
    const en = anchors(renderToString(<Pagination {...BASE} page={2} totalPages={3} hasMore />));
    expect(en.find((a) => a.text === '3')?.label).toBe('Page 3');
    expect(en.find((a) => a.rel === 'prev')?.text).toBe('Previous page');
    expect(en.find((a) => a.rel === 'next')?.text).toBe('Next page');

    const pl = renderToString(<Pagination {...BASE} locale="pl-PL" page={2} totalPages={3} hasMore />);
    expect(anchors(pl).find((a) => a.text === '3')?.label).toBe('Strona 3');
    expect(anchors(pl).find((a) => a.rel === 'prev')?.text).toBe('Poprzednia strona');
    expect(anchors(pl).find((a) => a.rel === 'next')?.text).toBe('Następna strona');
    expect(pl).toContain('aria-label="Stronicowanie"');
  });

  it('renders every link as a plain <a href> in the server render', () => {
    const html = renderToString(<Pagination {...BASE} page={500} totalPages={7011} hasMore />);

    expect(anchors(html)).toHaveLength(11 + 2);
    expect(anchors(html).every((a) => a.href.startsWith('/c/drills'))).toBe(true);
    expect(html).not.toMatch(/<button/);
  });

  it('renders no next link on the last page and no previous link on the first', () => {
    const last = renderToString(<Pagination {...BASE} page={5} totalPages={5} hasMore={false} />);
    expect(anchors(last).find((a) => a.rel === 'next')).toBeUndefined();
    expect(anchors(last).find((a) => a.rel === 'prev')?.href).toBe('/c/drills?page=4');
  });

  it.each([
    ['one page', 1],
    ['no products', 0],
  ])('renders nothing for %s', (_name, totalPages) => {
    expect(renderToString(<Pagination {...BASE} page={1} totalPages={totalPages} hasMore={false} />)).toBe('');
  });
});

describe('Pagination — numbered mode presentation (T035 designer review)', () => {
  const html = renderToString(<Pagination {...BASE} page={50} totalPages={100} hasMore />);

  it('draws the list without bullets or indentation — the storefront ships no list reset', () => {
    expect(html).toMatch(/<ul class="[^"]*\bm-0\b[^"]*\blist-none\b[^"]*\bp-0\b/);
  });

  it('gives every link and the current page a 44 px floor in px — rem sizes shrink on the 14 px root', () => {
    const items = [...html.matchAll(/<(?:a|span) [^>]*class="([^"]*)"[^>]*>/g)]
      .map((m) => m[1] ?? '')
      .filter((c) => c.includes('btn') || c.includes('bg-accent'));

    expect(items.length).toBeGreaterThan(0);
    for (const c of items) {
      expect(c).toContain('min-h-[44px]');
      expect(c).toContain('min-w-[44px]');
      expect(c).not.toMatch(/\bmin-[hw]-11\b/);
    }
  });

  it('names the current page like the links ("Page 50"), the visible number hidden from the reader', () => {
    expect(html).toMatch(/aria-current="page"[^>]*><span class="sr-only">Page 50<\/span><span aria-hidden="true">50<\/span><\/span>/);
    const pl = renderToString(<Pagination {...BASE} locale="pl-PL" page={50} totalPages={100} hasMore />);
    expect(pl).toContain('<span class="sr-only">Strona 50</span>');
  });

  it('keeps the previous and next words in the markup but shows only the chevron on a phone', () => {
    expect(html).toMatch(/rel="prev"[^>]*>.*?<span class="max-sm:sr-only">Previous page<\/span><\/a>/s);
    expect(html).toMatch(/rel="next"[^>]*><span class="max-sm:sr-only">Next page<\/span>/);
  });
});

describe('Pagination — a count that disagrees with the page read', () => {
  it('a current page beyond the count is the last page; nothing links past it', () => {
    const html = renderToString(<Pagination {...BASE} page={7} totalPages={5} hasMore={false} />);

    expect(numberLinks(html)).toEqual(listingPageLinks(7, 5));
    expect(sequence(html)).toEqual(['1', '…', '5', '6', '[7]']);
    expect(anchors(html).find((a) => a.rel === 'next')).toBeUndefined();
  });

  it('a page read that has more extends the series by its next page', () => {
    const html = renderToString(<Pagination {...BASE} page={7} totalPages={5} hasMore />);

    expect(sequence(html)).toEqual(['1', '…', '5', '6', '[7]', '8']);
    expect(anchors(html).find((a) => a.rel === 'next')?.href).toBe('/c/drills?page=8');
  });

  it('a page read with no more makes the current page the last, whatever the count says', () => {
    const html = renderToString(<Pagination {...BASE} page={3} totalPages={10} hasMore={false} />);

    expect(sequence(html)).toEqual(['1', '2', '[3]']);
    expect(anchors(html).find((a) => a.rel === 'next')).toBeUndefined();
  });
});

describe('Pagination — numbered mode with the count unknown (FR-033)', () => {
  it('renders previous and next only', () => {
    const html = renderToString(<Pagination {...BASE} page={3} totalPages={null} hasMore />);
    const links = anchors(html);

    expect(links.map((a) => [a.rel, a.href])).toEqual([
      ['prev', '/c/drills?page=2'],
      ['next', '/c/drills?page=4'],
    ]);
    expect(html).not.toContain('aria-current');
  });

  it('links previous to the address without page from page 2', () => {
    const html = renderToString(<Pagination {...BASE} page={2} totalPages={null} hasMore={false} />);

    expect(anchors(html).map((a) => [a.rel, a.href])).toEqual([['prev', '/c/drills']]);
  });

  it('links next as a numbered page from page 1', () => {
    const html = renderToString(<Pagination {...BASE} page={1} totalPages={null} hasMore />);

    expect(anchors(html).map((a) => [a.rel, a.href])).toEqual([['next', '/c/drills?page=2']]);
  });

  it('renders nothing on page 1 with no more', () => {
    expect(renderToString(<Pagination {...BASE} page={1} totalPages={null} hasMore={false} />)).toBe('');
  });
});

describe('Pagination — without mode, exactly today’s cursor control', () => {
  const CHEVRON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="9 18 15 12 9 6"></polyline></svg>';

  it('renders the next-cursor link as before', () => {
    expect(
      renderToString(
        <Pagination basePath="/c/drills" baseQuery={{ view: 'list', limit: '48' }} nextCursor="b3BhcXVl" hasMore locale="pl-PL" />,
      ),
    ).toBe(
      '<nav class="mt-6 flex flex-wrap items-center justify-between gap-3" aria-label="Stronicowanie"><span class="text-[12px] text-muted" aria-hidden="true"></span><div class="flex gap-1.5"><a rel="next" class="btn btn--outline btn--sm" href="/c/drills?view=list&amp;limit=48&amp;cursor=b3BhcXVl">Następna strona<!-- --> ' +
        CHEVRON +
        '</a></div></nav>',
    );
  });

  it('keeps the caller’s label, and mode "cursor" is the same control', () => {
    const expected =
      '<nav class="mt-6 flex flex-wrap items-center justify-between gap-3" aria-label="Pagination"><span class="text-[12px] text-muted" aria-hidden="true"></span><div class="flex gap-1.5"><a rel="next" class="btn btn--outline btn--sm" href="/account/notifications?cursor=xyz">Show older<!-- --> ' +
      CHEVRON +
      '</a></div></nav>';
    const props = { basePath: '/account/notifications', baseQuery: {}, nextCursor: 'xyz', hasMore: true, locale: 'en-US', label: 'Show older' };

    expect(renderToString(<Pagination {...props} />)).toBe(expected);
    expect(renderToString(<Pagination mode="cursor" {...props} />)).toBe(expected);
  });

  it('renders nothing without a further page', () => {
    expect(renderToString(<Pagination basePath="/c/drills" baseQuery={{}} nextCursor={null} hasMore={false} locale="en-US" />)).toBe('');
  });
});

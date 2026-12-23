import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';

/**
 * `specs/221-numbered-pagination/` review follow-up — `LocalizedLink` is `next/link`, which
 * prefetches every link in the viewport. A numbered control holds up to fourteen of them, each a
 * whole listing page, so the number links do not prefetch; "next", the one a visitor most likely
 * follows, keeps Next's default.
 */
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean | null }) => (
    <a href={href} data-prefetch={prefetch === undefined ? 'default' : String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

const { Pagination } = await import('../../components/Pagination');

function links(html: string): { rel: string | null; prefetch: string | null }[] {
  return [...html.matchAll(/<a ([^>]*)>/g)].map((m) => ({
    rel: /(?:^| )rel="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? null,
    prefetch: /data-prefetch="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? null,
  }));
}

describe('Pagination — numbered mode prefetching', () => {
  const html = renderToString(
    <Pagination mode="numbered" basePath="/c/drills" baseQuery={{}} locale="en-US" page={500} totalPages={7011} hasMore />,
  );

  it('the number links do not prefetch', () => {
    const numbers = links(html).filter((a) => a.rel === null);
    expect(numbers.length).toBe(11);
    for (const a of numbers) expect(a.prefetch).toBe('false');
  });

  it('"next" keeps the default prefetch', () => {
    expect(links(html).find((a) => a.rel === 'next')?.prefetch).toBe('default');
  });
});

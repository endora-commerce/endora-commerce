// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lazy, type ReactElement, type ReactNode } from 'react';
import type { HydrationOptions } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { PageShell } from '../../components/PageShell';

/**
 * Issue #3225 — a page whose data is still arriving when hydration starts keeps the server's HTML.
 *
 * Next brings its own React, and that is the one with the defect, so the test hydrates with it.
 */
const nextRequire = createRequire(import.meta.url);
const { hydrateRoot } = nextRequire('next/dist/compiled/react-dom/client') as {
  hydrateRoot: (container: Element, tree: ReactNode, options: HydrationOptions) => { unmount(): void };
};
const { startTransition } = nextRequire('next/dist/compiled/react') as { startTransition: (scope: () => void) => void };

const HTML = '<div class="flex min-h-screen flex-col bg-bg"><a href="#main">Skip</a><main id="main">Page</main></div>';

/** The page's content as it looks to React while its row has not been read yet. */
const arriving = (): ReactElement => {
  const Late = lazy(() => Promise.resolve({ default: (<main key="page" id="main">Page</main>) as never }));
  // A lazy *node*, which is what the server sends, and not a lazy component.
  return Late as unknown as ReactElement;
};

let root: { unmount(): void } | undefined;
afterEach(() => root?.unmount());

async function hydrate(tree: (skip: ReactNode, page: ReactNode) => ReactElement) {
  const container = document.createElement('div');
  container.innerHTML = HTML;
  const served = container.querySelector('main');
  const errors: string[] = [];
  // In a transition, as Next does it.
  startTransition(() => {
    root = hydrateRoot(container, tree(<a href="#main">Skip</a>, arriving()), {
      onRecoverableError: (error) => void errors.push(String(error)),
    });
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { errors, kept: container.querySelector('main') === served, html: container.innerHTML };
}

describe('PageShell', () => {
  it('hydrates onto the served page while its content is still arriving', async () => {
    expect(await hydrate((skip, page) => <PageShell>{skip}{page}</PageShell>)).toEqual({ errors: [], kept: true, html: HTML });
  });

  it('is still needed: the same element written directly is rendered anew', async () => {
    // Fails once Next brings a React that has the fix. `PageShell` can go then.
    const direct = await hydrate((skip, page) => <div className="flex min-h-screen flex-col bg-bg">{skip}{page}</div>);
    expect(direct.errors.join()).toMatch(/hydrat/i);
    expect(direct.kept).toBe(false);
  });

  it('is the outermost element the layout renders', () => {
    const layout = readFileSync(join(process.cwd(), 'app/layout.tsx'), 'utf8');
    expect(layout).toContain('<PageShell>');
    expect(layout).not.toContain('min-h-screen');
  });
});

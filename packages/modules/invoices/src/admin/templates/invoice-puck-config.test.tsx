// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #2557 — the invoice template editor's canvas draws a label the template
 * leaves empty in the language of the tree being edited, and that language is
 * any enabled translation language, not only English or Polish. A German tree
 * reads the German bundle (`de-DE` included, by its primary subtag); a language
 * with no bundle, and a bundle still loading, draw English, as the PDF does.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The editor's drag-and-drop layer observes element sizes at import; jsdom has no observer.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

const getBundles = vi.fn();
vi.mock('@endora-commerce/admin-kit/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/admin-kit/i18n')>()),
  getBundles: (language: string) => getBundles(language),
}));

const EN = { invoices: { 'pdf.label.seller': 'Seller', 'pdf.label.buyer': 'Buyer' } };
const PL = { invoices: { 'pdf.label.seller': 'Sprzedawca', 'pdf.label.buyer': 'Nabywca' } };
const DE = { invoices: { 'pdf.label.seller': 'Verkäufer', 'pdf.label.buyer': 'Käufer' } };

type Modules = {
  config: typeof import('./invoice-puck-config.js');
  i18n: typeof import('@endora-commerce/admin-kit/i18n');
  environment: typeof import('@endora-commerce/page-builder-core/contributions');
};

let modules: Modules;
let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(async () => {
  // The canvas remembers a tree language's bundle for the session; each case
  // starts a new one, and imports the provider beside it so both share a context.
  vi.resetModules();
  getBundles.mockReset();
  modules = {
    config: await import('./invoice-puck-config.js'),
    i18n: await import('@endora-commerce/admin-kit/i18n'),
    environment: await import('@endora-commerce/page-builder-core/contributions'),
  };
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function drawParties(options: { tree: string; admin: 'en' | 'pl' }): Promise<HTMLElement> {
  const { TranslationProvider } = modules.i18n;
  const { BlockRenderEnvironmentProvider } = modules.environment;
  const component = modules.config.invoicePuckConfig.components['invoices.InvoiceParties'] as unknown as {
    render: (props: Record<string, unknown>) => ReactElement;
  };
  const Render = component.render;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const bundle = options.admin === 'pl' ? PL : EN;
  await act(async () => {
    root?.render(
      <TranslationProvider
        language={options.admin}
        initialBundle={bundle}
        {...(options.admin === 'en' ? {} : { initialFallbackBundle: EN })}
      >
        <BlockRenderEnvironmentProvider value={{ language: options.tree, preview: true }}>
          <Render sellerLabel="" buyerLabel="" />
        </BlockRenderEnvironmentProvider>
      </TranslationProvider>,
    );
  });
  // Let a bundle read the canvas started land.
  await act(async () => {
    await new Promise((settle) => setTimeout(settle, 0));
  });
  return container;
}

describe('invoice canvas labels follow any enabled tree language (issue #2557)', () => {
  it('a German tree on an English administrator reads the German bundle', async () => {
    getBundles.mockImplementation((language: string) =>
      Promise.resolve({ language, version: 1, bundles: language === 'de' ? DE : EN }),
    );
    const drawn = await drawParties({ tree: 'de', admin: 'en' });
    expect(getBundles).toHaveBeenCalledWith('de');
    expect(drawn.textContent).toContain('Verkäufer');
    expect(drawn.textContent).toContain('Käufer');
    expect(drawn.textContent).not.toContain('Seller');
  });

  it('a de-DE tree reads the bundle of its primary subtag', async () => {
    getBundles.mockImplementation((language: string) =>
      Promise.resolve({ language, version: 1, bundles: language === 'de' ? DE : EN }),
    );
    const drawn = await drawParties({ tree: 'de-DE', admin: 'en' });
    expect(getBundles).toHaveBeenCalledWith('de');
    expect(getBundles).not.toHaveBeenCalledWith('de-DE');
    expect(drawn.textContent).toContain('Verkäufer');
  });

  it('a language no module ships a bundle for draws English', async () => {
    // Enabled, but only the operator's overrides — none here.
    getBundles.mockImplementation((language: string) =>
      Promise.resolve({ language, version: 1, bundles: language === 'en' ? EN : {} }),
    );
    const drawn = await drawParties({ tree: 'it-IT', admin: 'en' });
    expect(drawn.textContent).toContain('Seller');
    expect(drawn.textContent).toContain('Buyer');
  });

  it('a language whose bundle cannot be read draws English, on a Polish administrator too', async () => {
    getBundles.mockImplementation(() => Promise.reject(new Error('language is not enabled')));
    const drawn = await drawParties({ tree: 'fr', admin: 'pl' });
    expect(drawn.textContent).toContain('Seller');
    expect(drawn.textContent).not.toContain('Sprzedawca');
  });

  it('a German tree draws English while its bundle is loading', async () => {
    getBundles.mockImplementation(() => new Promise(() => undefined));
    const drawn = await drawParties({ tree: 'de', admin: 'pl' });
    expect(getBundles).toHaveBeenCalledWith('de');
    expect(drawn.textContent).toContain('Seller');
    expect(drawn.textContent).not.toContain('Sprzedawca');
  });
});

import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import {
  BlockRenderEnvironmentProvider,
  DocumentSampleProvider,
} from '@endora-commerce/page-builder-core/contributions';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import quoteRequestsEn from '../../../../packages/modules/quote_requests/i18n/en.json';
import quoteRequestsPl from '../../../../packages/modules/quote_requests/i18n/pl.json';
import { sampleQuoteRequestData } from '../../../../packages/modules/quote_requests/src/backend/document/sample';

/**
 * Issue #902 — the quote template editor's canvas draws a label the template
 * leaves out the way the PDF prints it: in the language of the tree being
 * edited, not in the administrator's. A label the operator typed shows as
 * typed.
 *
 * The edited tree's language reaches a block through the render environment
 * the document-template editor provides around its canvas (issue #888). When
 * it is not the administrator's language, the canvas reads that language's
 * bundle itself.
 */

import { quoteDocumentCanvas } from '../../../../packages/modules/quote_requests/src/admin/document-blocks/canvas';

const EN = { quote_requests: quoteRequestsEn as Record<string, string> };
const PL = { quote_requests: quoteRequestsPl as Record<string, string> };

function draw(
  name: string,
  props: Record<string, unknown>,
  options: { tree: string; admin: 'en' | 'pl' },
): HTMLElement {
  const component = quoteDocumentCanvas.components![name] as unknown as {
    render: (props: Record<string, unknown>) => ReactElement;
  };
  const Render = component.render;
  return renderWithI18n(
    <BlockRenderEnvironmentProvider value={{ language: options.tree, preview: true }}>
      <DocumentSampleProvider value={sampleQuoteRequestData(options.tree === 'pl-PL' ? 'pl-PL' : 'en-US')}>
        <Render {...props} />
      </DocumentSampleProvider>
    </BlockRenderEnvironmentProvider>,
    options.admin === 'pl' ? PL : EN,
    { language: options.admin },
  ).container;
}

describe('the parties canvas draws the payer (199 T047)', () => {
  it('draws the payer before the buyer, and leaves it out when showPayer is off', async () => {
    const shown = draw('quote_requests.QuoteParties', {}, { tree: 'en-US', admin: 'en' });
    expect(within(shown).getByText('Payer')).toBeTruthy();
    expect(within(shown).getByText('Example Holding S.A.')).toBeTruthy();
    expect(within(shown).getByText('Tax ID: PL9876543210')).toBeTruthy();
    const text = shown.textContent ?? '';
    expect(text.indexOf('Example Holding S.A.')).toBeLessThan(text.indexOf('Example Industries'));
    const hidden = draw('quote_requests.QuoteParties', { showPayer: 'false' }, { tree: 'en-US', admin: 'en' });
    expect(within(hidden).queryByText('Example Holding S.A.')).toBeNull();
  });
});

describe('quote canvas labels follow the edited tree (issue #902)', () => {
  // The admin's bundle endpoint, which the canvas reads the edited tree's language from.
  let fetchSpy: ReturnType<typeof vi.fn>;
  const requested = (): string[] =>
    fetchSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('language') ?? '');
  beforeEach(() => {
    fetchSpy = vi.fn(async (url: string) => {
      const language = new URL(url).searchParams.get('language') ?? '';
      return new Response(JSON.stringify({ data: { language, bundles: language === 'pl' ? PL : EN } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a Polish tree draws empty labels in Polish for an English administrator', async () => {
    draw('quote_requests.QuoteHeader', {}, { tree: 'pl-PL', admin: 'en' });
    await waitFor(() => expect(screen.getByText('Oferta')).toBeTruthy());
    expect(screen.getByText(/^Numer oferty: /)).toBeTruthy();
    expect(screen.getByText(/^Ważna do: /)).toBeTruthy();
    expect(screen.queryByText('Quote')).toBeNull();
    // Once per session, whichever block or test asks first.
    expect(requested().every((language) => language === 'pl')).toBe(true);
  });

  it('the parties, notes and details draw the Polish tree in Polish for an English administrator', async () => {
    draw('quote_requests.QuoteParties', {}, { tree: 'pl-PL', admin: 'en' });
    await waitFor(() => expect(screen.getByText('Nabywca')).toBeTruthy());
    expect(screen.getByText('Osoba kontaktowa')).toBeTruthy();
    draw('quote_requests.QuoteNotes', { showWhenEmpty: true }, { tree: 'pl-PL', admin: 'en' });
    await waitFor(() => expect(screen.getByText('Uwagi')).toBeTruthy());
    draw('quote_requests.QuoteDetails', {}, { tree: 'pl-PL', admin: 'en' });
    await waitFor(() => expect(screen.getByText('Szczegóły')).toBeTruthy());
  });

  it('a Polish tree draws empty labels in Polish for a Polish administrator, from the loaded bundle', () => {
    draw('quote_requests.QuoteHeader', {}, { tree: 'pl-PL', admin: 'pl' });
    expect(screen.getByText('Oferta')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a label the operator typed is drawn as typed', async () => {
    draw('quote_requests.QuoteHeader', { title: 'Propozycja' }, { tree: 'pl-PL', admin: 'en' });
    await waitFor(() => expect(screen.getByText(/^Numer oferty: /)).toBeTruthy());
    expect(screen.getByText('Propozycja')).toBeTruthy();
  });
});

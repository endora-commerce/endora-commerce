import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import {
  BlockRenderEnvironmentProvider,
  DocumentSampleProvider,
} from '@endora-commerce/page-builder-core/contributions';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import quoteRequestsEn from '../../../../packages/modules/quote_requests/i18n/en.json';
import { quoteDocumentCanvas } from '../../../../packages/modules/quote_requests/src/admin/document-blocks/canvas';
import { sampleQuoteRequestData } from '../../../../packages/modules/quote_requests/src/backend/document/sample';
import { quoteDocumentTextKey } from '../../../../packages/modules/quote_requests/src/backend/document/texts';

/**
 * Issue #2582 — the quote template editor's canvas draws a label the template
 * leaves out in the edited tree's language, whichever language is enabled,
 * from the same bundle key the PDF prints it from: a German tree draws the
 * German wording, a Translations-screen override included. Until that
 * language's bundle has answered — and for good when it cannot be read — the
 * canvas draws the built-in English/Polish wording of the tree's language,
 * never the administrator's.
 *
 * Its own file: `useTranslationIn` keeps one read per language for the whole
 * session, so a read another test made would answer here.
 */

const EN = { quote_requests: quoteRequestsEn as Record<string, string> };
const GERMAN: Record<string, string> = {
  'documentBlocks.header.title': 'Angebot',
  'documentBlocks.parties.buyer': 'Käufer',
};

function stubBundles(bundles: Record<string, Record<string, Record<string, string>>>): ReturnType<typeof vi.fn> {
  const fetchSpy = vi.fn(async (url: string) => {
    const language = new URL(url).searchParams.get('language') ?? '';
    const found = bundles[language];
    return found
      ? new Response(JSON.stringify({ data: { language, bundles: found } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'down' } }), { status: 503 });
  });
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}

function draw(name: string, tree: string): HTMLElement {
  const Render = (quoteDocumentCanvas.components![name] as unknown as { render: (props: Record<string, unknown>) => ReactElement }).render;
  return renderWithI18n(
    <BlockRenderEnvironmentProvider value={{ language: tree, preview: true }}>
      <DocumentSampleProvider value={sampleQuoteRequestData('en-US')}>
        <Render />
      </DocumentSampleProvider>
    </BlockRenderEnvironmentProvider>,
    EN,
    { language: 'en' },
  ).container;
}

afterEach(() => vi.unstubAllGlobals());

describe('quote canvas labels in any enabled language (issue #2582)', () => {
  it('a German tree draws the German wording for an English administrator, the label the PDF prints', async () => {
    const fetchSpy = stubBundles({ de: { quote_requests: { ...EN.quote_requests, ...GERMAN } } });
    draw('quote_requests.QuoteHeader', 'de-DE');
    await waitFor(() => expect(screen.getByText('Angebot')).toBeTruthy());
    draw('quote_requests.QuoteParties', 'de-DE');
    await waitFor(() => expect(screen.getByText('Käufer')).toBeTruthy());
    expect(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('language'))).toEqual(['de']);

    // The PDF reads these two labels from the same keys of the same bundle (`quoteDocumentTextsIn`).
    expect([quoteDocumentTextKey('header.title'), quoteDocumentTextKey('parties.buyer')]).toEqual(Object.keys(GERMAN));
  });

  it('a Polish tree whose bundle cannot be read draws the built-in Polish labels, not English', async () => {
    const fetchSpy = stubBundles({});
    draw('quote_requests.QuoteHeader', 'pl-PL');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchSpy).toHaveBeenCalled();
    expect(screen.getByText('Oferta')).toBeTruthy();
    expect(screen.getByText(/^Numer oferty: /)).toBeTruthy();
    expect(screen.queryByText('Quote')).toBeNull();
  });
});

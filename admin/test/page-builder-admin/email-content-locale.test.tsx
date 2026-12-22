import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { useContentDefault } from '@endora-commerce/page-builder-core';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #1684 — the e-mail builder names the content language it edits to
 * the page builder below it, from the `previewLanguage` its hosts pass (the
 * transactional e-mail's or the campaign's language), so what the builder
 * seeds into the document (the rich text's read-more summary) is in that
 * language. Puck is replaced by a probe that reads the content default where
 * a field would; the pane's reads answer empty, and a bundle read answers the
 * shipped `core` bundle, as the server does (issue #2557: the content defaults
 * are read from it once it has been read).
 */

vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  function Probe(): ReactElement {
    const contentDefault = useContentDefault();
    return <output data-testid="content-default">{contentDefault('readMore.summary')}</output>;
  }
  return { ...actual, Puck: Probe };
});

vi.mock('../../../packages/page-builder-admin/src/chrome/cms-page-builder-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../packages/page-builder-admin/src/chrome/cms-page-builder-api',
  );
  return {
    ...actual,
    getPageBuilderColorPalette: vi.fn(async () => []),
    getPageBuilderDescriptor: vi.fn(async () => ({ schemaVersion: 1, components: [], categories: [] })),
  };
});

vi.mock('../../../packages/page-builder-admin/src/email/email-templates-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../packages/page-builder-admin/src/email/email-templates-api',
  );
  return { ...actual, getEmailBranding: vi.fn(async () => ({ logoUrl: '' })) };
});

const { EmailEditorPane } = await import('../../../packages/page-builder-admin/src/email/EmailEditorPane');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The bundle read goes through the kit's own client, so through `fetch`. */
function serveShippedCoreBundles(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const language = new URL(String(url), 'http://localhost').searchParams.get('language');
      const bundles = language === 'en' || language === 'pl' ? shippedCoreBundle(language) : {};
      return new Response(JSON.stringify({ data: { language, version: 1, bundles } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

const EMPTY = { root: { props: {} }, content: [] };

describe('the e-mail builder seeds content in the e-mail\'s language (#1684)', () => {
  it.each([
    ['pl-PL', 'en', 'Czytaj więcej'],
    ['en-US', 'pl', 'Read more'],
  ] as const)('a %s e-mail edited in the %s admin', async (previewLanguage, language, expected) => {
    serveShippedCoreBundles();
    render(
      <TranslationProvider
        language={language}
        initialBundle={shippedCoreBundle(language)}
        {...(language === 'en' ? {} : { initialFallbackBundle: shippedCoreBundle('en') })}
      >
        {withSession(
          <EmailEditorPane data={EMPTY} onChange={() => undefined} editorKey="pb1684" previewLanguage={previewLanguage} />,
          {
            session: adminSession({ permissions: ['*'], preferredLanguage: language }),
            presence: modulePresence({ present: ['transactional_emails'] }),
          },
        )}
      </TranslationProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('content-default').textContent).toBe(expected));
  });
});

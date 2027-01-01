import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { useContentDefault } from '@endora-commerce/page-builder-core';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #2557 — any language enabled on the Languages screen is an e-mail's
 * language, and what the e-mail builder seeds into the document (the rich
 * text's read-more summary) is read from the `core` bundle in that language,
 * overrides included. Until it is read, and when it cannot be, the built-in
 * table answers. Puck is replaced by a probe that reads the content default
 * where a field would.
 *
 * Its own file: `useTranslationIn` keeps one read per language for the whole
 * session.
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

const EMPTY = { root: { props: {} }, content: [] };

/** The bundle read goes through the kit's own client, so through `fetch`: German for `de`, refused for `fr`. */
function stubBundles(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const language = new URL(String(url), 'http://localhost').searchParams.get('language');
      if (language === 'fr') return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'down' } }), { status: 503 });
      const bundles = language === 'de' ? { core: { 'pageBuilder.contentDefaults.readMore.summary': 'Weiterlesen' } } : {};
      return new Response(JSON.stringify({ data: { language, version: 1, bundles } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

describe('the e-mail builder seeds content from the core bundle of the e-mail\'s language (#2557)', () => {
  it.each([
    ['de-DE', 'Weiterlesen'],
    ['fr-FR', 'Read more'],
  ] as const)('a %s e-mail edited in the English admin', async (previewLanguage, expected) => {
    stubBundles();
    renderWithI18n(
      withSession(
        <EmailEditorPane data={EMPTY} onChange={() => undefined} editorKey="pb2557" previewLanguage={previewLanguage} />,
        {
          session: adminSession({ permissions: ['*'], preferredLanguage: 'en' }),
          presence: modulePresence({ present: ['transactional_emails'] }),
        },
      ),
      shippedCoreBundle('en'),
      { language: 'en' },
    );
    await waitFor(() => expect(screen.getByTestId('content-default').textContent).toBe(expected));
  });
});

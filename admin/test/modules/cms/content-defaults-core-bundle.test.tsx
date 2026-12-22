import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ComponentData, ComponentConfig, Data } from '@puckeditor/core';
import type { CmsPageBuilderDescriptor } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { SECTION_PRESET_COPY } from '@endora-commerce/cms-components/editor/section-preset-copy';
import {
  editorDescriptor,
  fieldsPanel,
  mountPageBuilderEditor,
  selectOutlineItem,
  shippedBundles,
  stubEditorApi,
} from './page-builder-editor-harness';
import { buildPageBuilderEditorConfig } from '../../../../packages/modules/cms/src/admin/components/PageBuilderEditor';

/**
 * Issue #2557 — every language enabled on the Languages screen is a content
 * language, and the content the page builder seeds into a page (a section
 * preset's placeholder copy, the read-more summary, the latest posts'
 * read-more label) is in the language being edited. Its texts are the `core`
 * bundle's, read in that language, so a German page gets the German an
 * operator wrote there; English stands in for a key German lacks. Until the
 * bundle is read, or when it cannot be, the built-in en/pl table answers.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

afterEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.unstubAllGlobals();
});

// ProseMirror scrolls the caret into view after `focus()`, measuring a `Range`,
// which jsdom does not lay out; answer an empty rectangle rather than throwing.
function stubRangeRects(): void {
  const empty = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  const proto = Range.prototype as unknown as Record<string, unknown>;
  proto['getClientRects'] ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  proto['getBoundingClientRect'] ??= () => empty;
}
stubRangeRects();

const EN = shippedBundles('en') as unknown as Record<string, Record<string, string>>;

/** A German `core` bundle holding only what an operator wrote; the rest falls back to English. */
const GERMAN_CORE: Record<string, string> = {
  'pageBuilder.contentDefaults.readMore.summary': 'Weiterlesen',
  'pageBuilder.contentDefaults.sectionPresets.hero.title': 'Eine klare Überschrift für diese Seite',
  'pageBuilder.contentDefaults.sectionPresets.hero.primaryButton': 'Jetzt starten',
};

/**
 * Answers the editor's reads (`apiClient`), and the bundle read, which goes
 * through the kit's own client and so through `fetch`: German for `de`,
 * refused for `fr`.
 */
function stubEditorApiWithBundles(): void {
  stubEditorApi(vi.mocked(apiClient));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const language = new URL(String(url), 'http://localhost').searchParams.get('language');
      if (language === 'fr') return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'down' } }), { status: 503 });
      const bundles = language === 'de' ? { core: GERMAN_CORE } : {};
      return new Response(JSON.stringify({ data: { language, version: 1, bundles } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

function page(): Data {
  return {
    root: { props: {} },
    content: [
      {
        type: 'cms.RichContent',
        props: { id: 'pb2557-rich', content: { type: 'doc', content: [{ type: 'paragraph' }] }, html: '' },
      },
    ],
  } as unknown as Data;
}

function presetsPanel(): HTMLElement {
  // Puck mounts the side bar twice (desktop and mobile layouts); the first is the desktop one.
  const [panel] = screen.getAllByRole('group', { name: EN['cms']?.['presets.panel.title'] ?? 'missing', hidden: true });
  if (!panel) throw new Error('no presets panel');
  return panel;
}

async function insertHero(activeLanguage: string): Promise<string> {
  stubEditorApiWithBundles();
  const editor = await mountPageBuilderEditor(page(), { language: 'en', activeLanguage });
  const label = EN['cms']?.['presets.hero.label'] ?? 'missing';
  const button = within(presetsPanel())
    .getAllByRole('button', { hidden: true })
    .find((candidate) => candidate.querySelector('[data-preset-label]')?.textContent === label);
  if (!button) throw new Error(`no "${label}" preset`);
  // The content language's bundle is read once the editor is up.
  await act(async () => {
    await new Promise((settle) => setTimeout(settle, 50));
  });
  await act(async () => {
    fireEvent.click(button);
  });
  await waitFor(() => expect(editor.latest()?.content).toHaveLength(2));
  return JSON.stringify((editor.latest()?.content as ComponentData[])[1]);
}

describe('a section preset seeds its copy from the core bundle of the content language (#2557)', () => {
  it('a German page gets the German an operator wrote, and English where German has none', async () => {
    const tree = await insertHero('de-DE');
    expect(tree).toContain(JSON.stringify('Eine klare Überschrift für diese Seite'));
    expect(tree).toContain(JSON.stringify('Jetzt starten'));
    expect(tree).not.toContain(JSON.stringify(SECTION_PRESET_COPY.en.hero.title));
    expect(tree).toContain(JSON.stringify(SECTION_PRESET_COPY.en.hero.body));
  }, 30_000);

  it('a language whose bundle cannot be read gets the built-in copy', async () => {
    const tree = await insertHero('fr-FR');
    expect(tree).toContain(JSON.stringify(SECTION_PRESET_COPY.en.hero.title));
  }, 30_000);
});

/** The text of the first read-more summary in the editor's latest document. */
function summaryIn(data: Data | null): string | null {
  const json = JSON.stringify(data ?? {});
  const match = /"type":"readMoreSummary","content":\[\{"type":"text","text":"([^"]*)"/.exec(json);
  return match?.[1] ?? null;
}

describe('the read-more summary seeds from the core bundle of the content language (#2557)', () => {
  it('a German page gets the German summary', async () => {
    stubEditorApiWithBundles();
    const editor = await mountPageBuilderEditor(page(), { language: 'en', activeLanguage: 'de-DE' });
    await selectOutlineItem(0);
    const name = EN['core']?.['pageBuilder.fieldText.richText.readMore'] ?? 'missing';
    const button = await waitFor(
      () => {
        const found = fieldsPanel()?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
        if (!found) throw new Error(`no "${name}" button`);
        return found;
      },
      { timeout: 10_000 },
    );
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(summaryIn(editor.latest())).not.toBeNull());
    expect(summaryIn(editor.latest())).toBe('Weiterlesen');
  }, 30_000);
});

describe('a block dropped from the drawer seeds its copy through the host\'s lookup (#2557)', () => {
  const readMoreLabel = (contentDefault?: (key: string) => string): unknown => {
    const config = buildPageBuilderEditorConfig({
      descriptor: editorDescriptor() as unknown as CmsPageBuilderDescriptor,
      context: 'cms',
      t: (key) => EN['cms']?.[key] ?? key,
      translateInScope: (scope, key) => EN[scope]?.[key] ?? `${scope}.${key}`,
      contentLocale: 'de-DE',
      ...(contentDefault ? { contentDefault } : {}),
    });
    return ((config.components['blog.LatestPosts'] as ComponentConfig).defaultProps as Record<string, unknown>)['readMoreLabel'];
  };

  it('blog.LatestPosts\' read-more label comes from the lookup, and from the table without one', () => {
    expect(readMoreLabel((key) => (key === 'latestPosts.readMoreLabel' ? 'Weiterlesen' : key))).toBe('Weiterlesen');
    expect(readMoreLabel()).toBe('Read more');
  });
});

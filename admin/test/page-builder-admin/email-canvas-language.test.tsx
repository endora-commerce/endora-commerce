import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { Config } from '@puckeditor/core';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { simpleEmailBodyTree } from '@endora-commerce/email-components';
import { PageBuilderContentLocaleProvider } from '@endora-commerce/page-builder-core';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #2602 — the e-mail builder names what it draws in the language being
 * edited (the `previewLanguage` its host passes), not Polish first: an
 * embedded block's canvas preview draws that language's tree, the category
 * picker lists categories under their names in it, and the category grid
 * fills its cards with them. English, then any name, stand in for a language
 * the record was not written in.
 */

const get = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (path: string) => get(path), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

/** The config the pane hands Puck, captured by a probe standing in for it. */
let puckConfig: Config | null = null;

vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  function Probe({ config }: { config: Config }): ReactElement {
    puckConfig = config;
    return <output data-testid="puck" />;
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

const { EmailEditorPane, previewNode } = await import('../../../packages/page-builder-admin/src/email/EmailEditorPane');
const { createCategorySlugsField } = await import('../../../packages/page-builder-admin/src/chrome/CatalogPickers');

afterEach(() => {
  cleanup();
  get.mockReset();
  puckConfig = null;
});

const TOOLS = {
  id: 'c1',
  slug: 'tools',
  parentCategoryId: null,
  sortOrder: 0,
  name: { 'pl-PL': 'Narzędzia', 'en-US': 'Tools', 'de-DE': 'Werkzeuge' },
  mainImageAssetId: null,
};
const POLISH_ONLY = {
  id: 'c2',
  slug: 'garden',
  parentCategoryId: null,
  sortOrder: 1,
  name: { 'pl-PL': 'Ogród' },
  mainImageAssetId: null,
};

function answerCategories(): void {
  get.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/catalog/categories')) return { data: [TOOLS, POLISH_ONLY] };
    if (path.startsWith('/api/v1/admin/i18n/bundles')) return { data: { language: 'en', bundles: { core: {} } } };
    return { data: [] };
  });
}

function embedSrcdoc(language: string): string {
  const content = {
    'pl-PL': simpleEmailBodyTree({ text: 'Treść po polsku', idPrefix: 'pl' }),
    'en-US': simpleEmailBodyTree({ text: 'English body', idPrefix: 'en' }),
    'de-DE': simpleEmailBodyTree({ text: 'Deutscher Text', idPrefix: 'de' }),
  };
  const { container } = renderWithI18n(
    <PageBuilderContentLocaleProvider locale={language}>{previewNode(content)}</PageBuilderContentLocaleProvider>,
    shippedCoreBundle('en'),
  );
  return container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
}

describe('the e-mail canvas embeds the edited language\'s tree (#2602)', () => {
  it.each([
    ['en-US', 'English body'],
    ['de-DE', 'Deutscher Text'],
    ['pl-PL', 'Treść po polsku'],
  ])('a %s e-mail draws its own tree', (language, expected) => {
    const html = embedSrcdoc(language);
    expect(html).toContain(expected);
    for (const other of ['English body', 'Deutscher Text', 'Treść po polsku'].filter((text) => text !== expected)) {
      expect(html).not.toContain(other);
    }
  });

  it('draws the English tree for a language the block was not written in', () => {
    expect(embedSrcdoc('fr-FR')).toContain('English body');
  });
});

describe('the category picker names categories in the edited language (#2602)', () => {
  async function pickerLabels(language: string): Promise<string[]> {
    answerCategories();
    const field = createCategorySlugsField();
    if (field.type !== 'custom') throw new Error('expected a custom field');
    const Render = field.render as (props: Record<string, unknown>) => ReactElement;
    const user = userEvent.setup();
    renderWithI18n(
      <PageBuilderContentLocaleProvider locale={language}>
        <Render value={[]} onChange={vi.fn()} field={{ type: 'custom', label: 'Categories' }} name="f" id="f" />
      </PageBuilderContentLocaleProvider>,
      shippedCoreBundle('en'),
    );
    await user.click(screen.getByRole('button', { name: /categories/i }));
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    return screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent ?? '');
  }

  it('an English e-mail lists the English names, not the Polish ones', async () => {
    expect(await pickerLabels('en-US')).toEqual(['Tools', 'Ogród']);
  });

  it('a German e-mail lists the German names, and any name where there is none', async () => {
    expect(await pickerLabels('de-DE')).toEqual(['Werkzeuge', 'Ogród']);
  });
});

describe('the category grid fills its cards in the edited language (#2602)', () => {
  async function gridTitles(previewLanguage: string): Promise<string[]> {
    answerCategories();
    renderWithI18n(
      withSession(
        <EmailEditorPane
          data={{ root: { props: {} }, content: [] }}
          onChange={() => undefined}
          editorKey="pb2602"
          previewLanguage={previewLanguage}
        />,
        {
          session: adminSession({ permissions: ['*'], preferredLanguage: 'en' }),
          presence: modulePresence({ present: ['transactional_emails'] }),
        },
      ),
      shippedCoreBundle('en'),
    );
    await screen.findByTestId('puck');
    const grid = puckConfig?.components['catalog.EmailCategoryGrid'];
    if (!grid?.resolveData) throw new Error('the pane carries no category grid resolver');
    const resolved = (await grid.resolveData(
      { props: { categorySlugs: ['tools', 'garden'] } } as never,
      {} as never,
    )) as { props: { items: Array<{ title: string }> } };
    return resolved.props.items.map((item) => item.title);
  }

  it('an English e-mail gets the English names', async () => {
    expect(await gridTitles('en-US')).toEqual(['Tools', 'Ogród']);
  });

  it('a German e-mail gets the German names', async () => {
    expect(await gridTitles('de-DE')).toEqual(['Werkzeuge', 'Ogród']);
  });
});

describe('the blocks’ own fields, and *Insert template* (#3198)', () => {
  const INSERT_TEMPLATE = 'transactional_emails.EmailInsertTemplate';
  type Fields = Record<string, { label?: string; options?: Array<{ label: string; value: unknown }> }>;

  type EmbedOptions = Array<{ label: string; value: string }>;

  async function configOf(
    templateOptions?: EmbedOptions,
    blockOptions?: EmbedOptions,
  ): Promise<Config> {
    answerCategories();
    renderWithI18n(
      withSession(
        <EmailEditorPane
          data={{ root: { props: {} }, content: [] }}
          onChange={() => undefined}
          editorKey="pb3198"
          previewLanguage="en-US"
          {...(templateOptions ? { templateOptions } : {})}
          {...(blockOptions ? { blockOptions } : {})}
        />,
        {
          session: adminSession({ permissions: ['*'], preferredLanguage: 'pl' }),
          presence: modulePresence({ present: ['transactional_emails'] }),
        },
      ),
      shippedCoreBundle('pl'),
      { language: 'pl' },
    );
    await screen.findByTestId('puck');
    return puckConfig!;
  }

  it('are named in the admin’s language, whatever language is edited', async () => {
    const fields = (await configOf()).components['transactional_emails.EmailRow']?.fields as unknown as Fields;
    expect(fields.gap?.label).toBe('Odstęp między kolumnami (px)');
  });

  it('offers the host’s templates to choose from', async () => {
    const config = await configOf([{ label: 'Shop layout (layout)', value: 'layout' }]);
    const { code } = config.components[INSERT_TEMPLATE]?.fields as unknown as Fields;
    expect(code?.label).toBe('Szablon');
    expect(code?.options).toEqual([
      { label: '—', value: '' },
      { label: 'Shop layout (layout)', value: 'layout' },
    ]);
  });

  it('leaves the block out for a host that embeds no template, such as a newsletter', async () => {
    const config = await configOf();
    expect(config.components[INSERT_TEMPLATE]).toBeUndefined();
    expect(Object.values(config.categories ?? {}).flatMap((category) => category?.components ?? [])).not.toContain(INSERT_TEMPLATE);
  });

  it('offers *Insert block* to a host that names its blocks, and to no other (#3711)', async () => {
    const INSERT_BLOCK = 'transactional_emails.EmailInsertBlock';
    const { code } = (await configOf(undefined, [{ label: 'Footer (footer)', value: 'footer' }])).components[INSERT_BLOCK]
      ?.fields as unknown as Fields;
    expect(code?.options).toEqual([
      { label: '—', value: '' },
      { label: 'Footer (footer)', value: 'footer' },
    ]);
    cleanup();
    expect((await configOf()).components[INSERT_BLOCK]).toBeUndefined();
  });
});
